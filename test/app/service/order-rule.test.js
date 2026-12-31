'use strict';

const assert = require('assert');
const OrderRuleService = require('../../../app/service/order-rule');

function createService(rules, snapshot, options = {}) {
  const events = [];
  const stateUpdates = [];
  const notifications = [];
  const service = new OrderRuleService({ app: { logger: { warn() {} } } });
  service.list = async () => rules.map(rule => ({
    marketMonitorCount: 1,
    marketIntervalSeconds: 60,
    marketSnapshotAt: new Date().toISOString(),
    ...rule,
  }));
  service.acquireLock = async () => true;
  service.releaseLock = async () => {};
  service.dailyMatchCount = async () => options.dailyCount || 0;
  service.recordEvent = async (rule, candidate, status, message, fingerprint) => {
    events.push({ ruleId: rule.id, candidate, status, message, fingerprint });
  };
  service.updateState = async (id, values) => stateUpdates.push({ id, values });
  service.ctx = {
    logger: { warn() {} },
    service: {
      connectionStore: {
        async getCredentialsForRole() { return options.noOrderAccount ? null : { id: 2, mobile: '13900000000' }; },
      },
      market: {
        async read() {
          if (options.noMarketData) return null;
          return {
            ...snapshot,
            assetId: 71,
            fetchedAt: new Date(Date.now() - (options.snapshotAgeSeconds || 0) * 1000).toISOString(),
          };
        },
        project(market, targetGoodsName) {
          const listings = targetGoodsName === null
            ? market.listings
            : market.listings.filter(row => row.goodsName === targetGoodsName);
          return { ...market, targetGoodsName, listings };
        },
      },
      notification: { async notifyOrderPreview(preview) { notifications.push(preview); } },
    },
  };
  return { service, events, stateUpdates, notifications };
}

describe('service.orderRule', () => {
  it('selects the cheapest concrete listing inside inclusive bounds', async () => {
    const rule = {
      id: 1, assetId: 71, assetName: '丙午', targetGoodsName: '骏曜星藏',
      priceMode: 'unit', minPrice: 150, maxPrice: 180, intervalSeconds: 60,
      orderConnectionId: null, enabled: true, dryRun: true, dailyLimit: 5,
      cooldownSeconds: 300, lastCheckedAt: null, lastFingerprint: null, lastMatchedAt: null,
    };
    const { service, events, notifications } = createService([ rule ], {
      ok: true,
      listings: [
        { id: 10, goodsChainId: 10, goodsName: '骏曜星藏', tokenId: '1', listedPrice: 360, unitPrice: 180 },
        { id: 11, goodsChainId: 11, goodsName: '骏曜星藏', tokenId: '2', listedPrice: 300, unitPrice: 150 },
        { id: 12, goodsChainId: 12, goodsName: '骏曜星藏', tokenId: '3', listedPrice: 340, unitPrice: 170 },
      ],
    });

    const result = await service.check({ force: true });
    assert.equal(result.matchedCount, 1);
    assert.equal(events.length, 1);
    assert.equal(events[0].candidate.goodsChainId, 11);
    assert.equal(events[0].status, 'dry_run_match');
    assert.equal(notifications.length, 1);
    assert.equal(notifications[0].listingId, 11);
  });

  it('does not match outside either bound', async () => {
    const rule = {
      id: 1, assetId: 71, assetName: '丙午', targetGoodsName: null,
      priceMode: 'total', minPrice: 200, maxPrice: 300, intervalSeconds: 60,
      enabled: true, dryRun: true, dailyLimit: 5, cooldownSeconds: 0,
    };
    const { service, events } = createService([ rule ], {
      ok: true,
      listings: [
        { id: 1, goodsChainId: 1, goodsName: '骏曜星藏', listedPrice: 199.99 },
        { id: 2, goodsChainId: 2, goodsName: '骏泽云藏', listedPrice: 300.01 },
      ],
    });
    const result = await service.check({ force: true });
    assert.equal(result.matchedCount, 0);
    assert.equal(events.length, 0);
  });

  it('treats exact bound prices as a match', async () => {
    const rule = {
      id: 1, assetId: 71, assetName: '丙午', targetGoodsName: null,
      priceMode: 'total', minPrice: 200, maxPrice: 300, intervalSeconds: 60,
      enabled: true, dryRun: true, dailyLimit: 5, cooldownSeconds: 0,
    };
    const { service, events } = createService([ rule ], {
      ok: true,
      listings: [
        { id: 1, goodsChainId: 1, goodsName: '骏曜星藏', listedPrice: 200 },
        { id: 2, goodsChainId: 2, goodsName: '骏泽云藏', listedPrice: 300 },
      ],
    });
    await service.check({ force: true });
    assert.equal(events.length, 1);
    assert.equal(events[0].candidate.evaluatedPrice, 200);
  });

  it('does not notify again for the same listing during its cooldown', async () => {
    const rule = {
      id: 1, assetId: 71, assetName: '丙午', targetGoodsName: '骏曜星藏',
      priceMode: 'total', minPrice: 100, maxPrice: 200, intervalSeconds: 60,
      enabled: true, dryRun: true, dailyLimit: 5, cooldownSeconds: 300,
      lastFingerprint: '9:骏曜星藏:15000',
      lastMatchedAt: new Date(Date.now() - 10000).toISOString(),
    };
    const { service, events, stateUpdates } = createService([ rule ], {
      ok: true,
      listings: [{ id: 9, goodsChainId: 9, goodsName: '骏曜星藏', listedPrice: 150 }],
    });
    await service.check({ force: true });
    assert.equal(events.length, 0);
    assert.equal(stateUpdates[0].values.last_status, 'dry_run_cooldown');
  });

  it('waits for a price-monitor snapshot instead of contacting the target itself', async () => {
    let targetCalls = 0;
    const rule = {
      id: 1, assetId: 71, assetName: '丙午', targetGoodsName: null,
      priceMode: 'total', minPrice: 100, maxPrice: 200,
      enabled: true, dryRun: true, dailyLimit: 5, cooldownSeconds: 0,
    };
    const { service, stateUpdates } = createService([ rule ], { ok: true, listings: [] }, { noMarketData: true });
    service.ctx.service.chinadepSales = { async currentPriceSnapshot() { targetCalls += 1; } };
    const result = await service.check({ force: true });
    assert.equal(result.matchedCount, 0);
    assert.equal(targetCalls, 0);
    assert.equal(stateUpdates[0].values.last_status, 'waiting_market_data');
  });

  it('rejects stale monitor data when not explicitly forced', async () => {
    const rule = {
      id: 1, assetId: 71, assetName: '丙午', targetGoodsName: null,
      priceMode: 'total', minPrice: 100, maxPrice: 200,
      enabled: true, dryRun: true, dailyLimit: 5, cooldownSeconds: 0,
    };
    const { service, stateUpdates } = createService([ rule ], {
      ok: true,
      listings: [{ id: 9, goodsChainId: 9, goodsName: '骏曜星藏', listedPrice: 150 }],
    }, { snapshotAgeSeconds: 300 });
    await service.check();
    assert.equal(stateUpdates[0].values.last_status, 'market_snapshot_stale');
  });

  it('requires an enabled price monitor covering the order scope', async () => {
    const service = new OrderRuleService({ app: { logger: { warn() {} } } });
    service.findAsset = async () => ({ id: 71, name: '丙午' });
    service.validateVariant = async () => true;
    service.findMonitorCoverage = async () => [];
    const result = await service.create({
      assetId: 71, targetGoodsName: '骏曜星藏', priceMode: 'total',
      minPrice: 100, maxPrice: 200, enabled: true, dryRun: true,
      dailyLimit: 1, cooldownSeconds: 300, orderConnectionId: null,
    });
    assert.equal(result.httpStatus, 422);
    assert.equal(result.body.status, 'monitor_required');
  });

  it('does not silently fall back when the order-role account is missing', async () => {
    const rule = {
      id: 1, assetId: 71, assetName: '丙午', targetGoodsName: null,
      priceMode: 'total', minPrice: 100, maxPrice: 200, intervalSeconds: 60,
      enabled: true, dryRun: true, dailyLimit: 5, cooldownSeconds: 0,
    };
    const { service, events, stateUpdates } = createService([ rule ], { ok: true, listings: [] }, { noOrderAccount: true });
    const result = await service.check({ force: true });
    assert.equal(result.matchedCount, 0);
    assert.equal(events.length, 0);
    assert.equal(stateUpdates[0].values.last_status, 'order_connection_required');
  });

  it('requires human confirmation for a non-dry-run match', async () => {
    const rule = {
      id: 1, assetId: 71, assetName: '丙午', targetGoodsName: '骏曜星藏',
      priceMode: 'total', minPrice: 100, maxPrice: 200, intervalSeconds: 60,
      enabled: true, dryRun: false, dailyLimit: 5, cooldownSeconds: 0,
    };
    const { service, events } = createService([ rule ], {
      ok: true,
      listings: [{ id: 9, goodsChainId: 9, goodsName: '骏曜星藏', listedPrice: 150 }],
    });
    await service.check({ force: true });
    assert.equal(events[0].status, 'live_order_confirmation_required');
    assert.match(events[0].message, /确认页/);
  });

  it('keeps the order-rule list order stable across edits, checks and enable toggles', async () => {
    const sqls = [];
    const service = new OrderRuleService({ app: {} });
    service.queryAll = async sql => {
      sqls.push(sql);
      return [];
    };
    await service.list();
    assert(sqls[0].includes('ORDER BY r.created_at DESC, r.id DESC'));
    assert.equal(sqls[0].includes('r.updated_at DESC'), false);
    assert.equal(sqls[0].includes('r.enabled DESC'), false);
  });
});
