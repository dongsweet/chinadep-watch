'use strict';

const assert = require('assert');
const MonitorService = require('../../../app/service/monitor');
const MonitorPrices = require('../../../app/schedule/monitor-prices');
const ConnectionHealth = require('../../../app/schedule/connection-health');

describe('service.monitor', () => {
  it('schedules server-side monitoring in one worker every minute', () => {
    assert.deepStrictEqual(MonitorPrices.schedule, {
      type: 'worker',
      interval: '1m',
      immediate: true,
    });
  });

  it('keeps the standalone connection-health fallback at ten minutes', () => {
    assert.deepStrictEqual(ConnectionHealth.schedule, {
      type: 'worker',
      interval: '10m',
      immediate: true,
    });
  });

  it('checks connection health before the minute-based price scan', async () => {
    const calls = [];
    const schedule = new MonitorPrices({ app: {} });
    schedule.ctx = {
      service: {
        chinadepAssets: {
          async verifyAllConnections() { calls.push('connections'); return []; },
        },
        monitor: {
          async check() { calls.push('prices'); return { skipped: true, checkedMonitorCount: 0, failedMonitorCount: 0 }; },
        },
      },
      logger: { info() {}, error() {} },
    };

    await schedule.subscribe();
    assert.deepStrictEqual(calls, ['connections', 'prices']);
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
        chinadepSales: {
          async currentPriceSnapshot(assetId) {
            checkedAssetIds.push(assetId);
            return { ok: true, totalPrice: 90, unitPrice: 80, listingCount: 1, pages: 1 };
          },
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

  it('notifies when a monitor first crosses below its threshold', async () => {
    const notifications = [];
    const rules = [{
      id: 1, assetId: 101, assetName: '低价商品', enabled: true, alertActive: false,
      priceMode: 'total', thresholdPrice: 100, intervalSeconds: 60,
      lastCheckedAt: new Date(Date.now() - 61000).toISOString(), lastAlertAt: null,
    }];
    const service = new MonitorService({ app: {} });
    service.ctx = {
      logger: { warn() {} },
      service: {
        chinadepSales: {
          async currentPriceSnapshot() { return { ok: true, totalPrice: 90, unitPrice: 45 }; },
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
      assetName: '低价商品', priceMode: 'total', currentPrice: 90, thresholdPrice: 100,
    }]);
  });
});
