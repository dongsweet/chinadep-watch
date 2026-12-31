'use strict';

const assert = require('assert');
const MonitorService = require('../../../app/service/monitor');
const MonitorPrices = require('../../../app/schedule/monitor-prices');
const ConnectionHealth = require('../../../app/schedule/connection-health');

describe('service.monitor', () => {
  it('schedules server-side monitoring in one worker every second', () => {
    assert.deepStrictEqual(MonitorPrices.schedule, {
      type: 'worker',
      interval: '1s',
      immediate: true,
    });
  });

  it('handles the exact 5-second boundary and tolerates scheduler drift', () => {
    const monitor = {
      intervalSeconds: 5,
      lastCheckedAt: '2026-12-08T08:00:00.015Z',
    };
    const last = Date.parse(monitor.lastCheckedAt);
    assert.equal(MonitorService.isDue(monitor, last + 4749, false), false);
    assert.equal(MonitorService.isDue(monitor, last + 4750, false), true);
    assert.equal(MonitorService.isDue(monitor, last + 4989, false), true);
    assert.equal(MonitorService.isDue(monitor, last + 5000, false), true);
    assert.equal(MonitorService.isDue(monitor, last + 9999, false), true);
  });

  it('keeps the standalone connection-health fallback at ten minutes', () => {
    assert.deepStrictEqual(ConnectionHealth.schedule, {
      type: 'worker',
      interval: '10m',
      immediate: true,
    });
  });

  it('runs price and local order-rule checks without a target health request every second', async () => {
    const calls = [];
    const schedule = new MonitorPrices({ app: {} });
    schedule.ctx = {
      service: {
        marketSchedule: { async status() { return { open: true, localTime: '10:00', startTime: '08:50', endTime: '18:10' }; } },
        chinadepAssets: {
          async verifyAllConnections() { calls.push('connections'); return []; },
        },
        monitor: {
          async check() { calls.push('prices'); return { skipped: true, checkedMonitorCount: 0, failedMonitorCount: 0 }; },
        },
        orderRule: {
          async check() { calls.push('order-rules'); return { skipped: true, checkedRuleCount: 0, matchedCount: 0 }; },
        },
      },
      logger: { info() {}, error() {} },
    };

    await schedule.subscribe();
    assert.deepStrictEqual(calls, [ 'prices', 'order-rules' ]);
  });

  it('skips the standalone connection health scan outside market hours', async () => {
    let checked = false;
    const schedule = new ConnectionHealth({ app: {} });
    schedule.ctx = {
      service: {
        marketSchedule: { async status() { return { open: false, localTime: '19:00' }; } },
        chinadepAssets: { async verifyAllConnections() { checked = true; return []; } },
      },
      logger: { debug() {}, info() {}, error() {} },
    };
    await schedule.subscribe();
    assert.equal(checked, false);
  });

  it('skips all target requests from the background schedule outside market hours', async () => {
    const calls = [];
    const schedule = new MonitorPrices({ app: {} });
    schedule.ctx = {
      service: {
        marketSchedule: { async status() { return { open: false, localTime: '19:00', startTime: '08:50', endTime: '18:10' }; } },
        chinadepAssets: { async verifyAllConnections() { calls.push('connections'); return []; } },
        monitor: { async check() { calls.push('prices'); return {}; } },
        orderRule: { async check() { calls.push('order-rules'); return {}; } },
      },
      logger: { debug() {}, info() {}, error() {} },
    };
    await schedule.subscribe();
    assert.deepStrictEqual(calls, []);
  });

  it('checks only due rules unless forced', async () => {
    const checkedAssetIds = [];
    const rules = [
      {
        id: 1, assetId: 101, assetName: '到期商品', enabled: true, alertActive: false,
        priceMode: 'total', thresholdPrice: 100, intervalSeconds: 60,
        lastCheckedAt: new Date(Date.now() - 61000).toISOString(), lastAlertAt: null,
      },
      {
        id: 2, assetId: 102, assetName: '未到期商品', enabled: true, alertActive: false,
        priceMode: 'unit', thresholdPrice: 100, intervalSeconds: 60,
        lastCheckedAt: new Date(Date.now() - 1000).toISOString(), lastAlertAt: null,
      },
    ];
    const service = new MonitorService({ app: {} });
    service.ctx = {
      service: {
        market: {
          async refresh(assetId) {
            checkedAssetIds.push(assetId);
            return { ok: true, assetId, listings: [], totalPrice: 90, unitPrice: 80, listingCount: 1, pages: 1 };
          },
          project(snapshot) { return snapshot; },
        },
      },
    };
    service.list = async () => rules;
    service.updateCheck = async () => {};
    service.acquireCheckLock = async () => true;
    service.releaseCheckLock = async () => {};

    const regularResult = await service.check();
    assert.deepStrictEqual(checkedAssetIds, [101]);
    assert.equal(regularResult.checkedMonitorCount, 1);

    await service.check({ force: true });
    assert.deepStrictEqual(checkedAssetIds, [101, 101, 102]);
  });

  it('refreshes a shared asset snapshot only once for multiple due monitor scopes', async () => {
    const refreshedAssets = [];
    const rules = [
      {
        id: 1, assetId: 71, assetName: '丙午', targetGoodsName: null, enabled: true, alertActive: false,
        priceMode: 'total', thresholdPrice: 1000, intervalSeconds: 60,
        lastCheckedAt: null, lastAlertAt: null,
      },
      {
        id: 2, assetId: 71, assetName: '丙午', targetGoodsName: '骏曜星藏', enabled: true, alertActive: false,
        priceMode: 'unit', thresholdPrice: 200, intervalSeconds: 120,
        lastCheckedAt: null, lastAlertAt: null,
      },
    ];
    const service = new MonitorService({ app: {} });
    service.ctx = {
      service: {
        market: {
          async refresh(assetId) {
            refreshedAssets.push(assetId);
            return {
              ok: true,
              assetId,
              listings: [{ id: 1, goodsName: '骏曜星藏', listedPrice: 300, unitPrice: 150 }],
            };
          },
          project(snapshot, targetGoodsName) {
            const listings = targetGoodsName === null
              ? snapshot.listings
              : snapshot.listings.filter(row => row.goodsName === targetGoodsName);
            return { ...snapshot, listings, totalPrice: 300, unitPrice: 150 };
          },
        },
      },
    };
    service.list = async () => rules;
    service.updateCheck = async () => {};
    service.acquireCheckLock = async () => true;
    service.releaseCheckLock = async () => {};

    await service.check({ force: true });
    assert.deepStrictEqual(refreshedAssets, [ 71 ]);
  });

  it('returns persisted status without requesting target prices', async () => {
    const service = new MonitorService({ app: {} });
    service.list = async () => [{
      id: 1, assetId: 101, assetName: '低价商品', enabled: true, alertActive: true,
      priceMode: 'unit', currentPrice: 99, thresholdPrice: 100,
      lastAlertAt: '2026-09-01T00:00:00.000Z', lastCheckedAt: '2026-09-01T00:01:00.000Z',
    }];

    const result = await service.status();
    assert.equal(result.alerts.length, 1);
    assert.equal(result.alerts[0].priceMode, 'unit');
    assert.equal(result.lastCheckedAt, '2026-09-01T00:01:00.000Z');
  });

  it('keeps the monitor list order stable across price checks and enable toggles', async () => {
    const sqls = [];
    const service = new MonitorService({ app: {} });
    service.app.database = {
      all(sql, params, callback) {
        sqls.push(sql);
        callback(null, []);
      },
    };
    await service.list();
    assert(sqls[0].includes('ORDER BY m.created_at DESC, m.id DESC'));
    assert.equal(sqls[0].includes('m.updated_at DESC'), false);
    assert.equal(sqls[0].includes('m.enabled DESC'), false);
  });

  it('notifies when a monitor first crosses below its threshold', async () => {
    const notifications = [];
    const rules = [{
      id: 1, assetId: 101, assetName: '低价商品', targetGoodsName: null, enabled: true, alertActive: false,
      priceMode: 'total', thresholdPrice: 100, intervalSeconds: 60,
      lastCheckedAt: new Date(Date.now() - 61000).toISOString(), lastAlertAt: null,
    }];
    const service = new MonitorService({ app: {} });
    service.ctx = {
      logger: { warn() {} },
      service: {
        market: {
          async refresh() { return { ok: true, listings: [], totalPrice: 90, unitPrice: 45 }; },
          project(snapshot) { return snapshot; },
        },
        notification: {
          async notifyMonitorAlert(alert) { notifications.push(alert); return { ok: true, status: 'sent' }; },
        },
      },
    };
    service.list = async () => rules;
    service.updateCheck = async () => {};
    service.acquireCheckLock = async () => true;
    service.releaseCheckLock = async () => {};

    await service.check();
    assert.deepStrictEqual(notifications, [{
      monitorId: 1,
      assetId: 101,
      assetName: '低价商品',
      targetGoodsName: null,
      priceMode: 'total',
      currentPrice: 90,
      thresholdPrice: 100,
    }]);
  });
});
