'use strict';

const assert = require('assert');
const OrderExecutionService = require('../../../app/service/order-execution');

function createSubmitService(options = {}) {
  const service = new OrderExecutionService({ app: { logger: { warn() {} } } });
  const updates = [];
  const events = [];
  const runs = [];
  let createCalls = 0;
  service.run = async (sql, params) => {
    runs.push({ sql, params });
    if (sql.includes("SET status = 'submitting'")) return { changes: options.claimed === false ? 0 : 1 };
    return { changes: 1 };
  };
  service.activeAttempt = async () => ({
    rule: { id: 1, assetId: 71, priceMode: 'total', minPrice: 100, maxPrice: 200 },
    credentials: { id: 2, mobile: '13900000000' },
    attempt: {
      id: '00000000-0000-4000-8000-000000000001', listingId: 9,
      targetGoodsName: '骏曜星藏', tokenId: '2021', totalPrice: 150,
      unitPrice: 75, remainingCount: 2, priceMode: 'total',
    },
  });
  service.verifyExactListing = async () => options.verification || {
    ok: true,
    evaluatedPrice: 150,
    listing: { remainingAssetCount: 2 },
  };
  service.updateAttempt = async (id, values) => updates.push(values);
  service.recordEvent = async (rule, attempt, status, message) => events.push({ status, message });
  const paymentCalls = [];
  service.ctx = {
    service: {
      chinadepOrders: {
        async createOrder() {
          createCalls += 1;
          return options.orderResult || { ok: true, orderId: 901, payNo: 'PAY-1', payChannelId: 5 };
        },
        async paymentUrl(...args) {
          paymentCalls.push(args);
          return options.paymentResult || {
            ok: true,
            payChannelId: 5,
            payChannelName: '汇付支付',
            url: 'https://pay.test/checkout',
          };
        },
      },
    },
  };
  return { service, updates, events, runs, paymentCalls, getCreateCalls: () => createCalls };
}

describe('service.orderExecution', () => {
  it('turns an active alert into a one-sided quick-order price limit', async () => {
    const service = new OrderExecutionService({ app: { logger: { warn() {} } } });
    service.queryOne = async () => ({
      id: 7,
      assetId: 71,
      targetGoodsName: '骏曜星藏',
      priceMode: 'unit',
      thresholdPrice: 180,
      enabled: 1,
      alertActive: 1,
      targetAssetId: 71,
      assetName: '丙午',
    });
    const monitor = await service.findMonitorSource({
      monitorId: 7,
      assetId: 71,
      targetGoodsName: '骏曜星藏',
      priceMode: 'unit',
      maxPrice: 180,
    });
    const rule = service.monitorRule(monitor);
    assert.equal(rule.id, 0);
    assert.equal(rule.minPrice, 0);
    assert.equal(rule.maxPrice, 180);
    assert.equal(rule.targetGoodsName, '骏曜星藏');
    assert.equal(rule.alertSnapshot, true);
  });

  it('selects a zero-counter market listing because it is still purchasable', async () => {
    const service = new OrderExecutionService({ app: { logger: { warn() {} } } });
    const selected = service.selectCandidate(
      { targetGoodsName: '骏曜星藏', priceMode: 'total', minPrice: 0, maxPrice: 3400, lastListingId: null },
      {
        listings: [
          { id: 63037, goodsName: '骏曜星藏', listedPrice: 3333, remainingAssetCount: 0, listedStatus: 2, tradeBoard: 0 },
          { id: 63038, goodsName: '骏曜星藏', listedPrice: 3400, remainingAssetCount: 17, listedStatus: 2, tradeBoard: 0 },
        ],
      },
    );
    assert.equal(selected.id, 63037);
  });

  it('ignores a zero-counter special-board listing that has no redeemable rights', async () => {
    const service = new OrderExecutionService({ app: { logger: { warn() {} } } });
    const selected = service.selectCandidate(
      { targetGoodsName: '骏曜星藏', priceMode: 'total', minPrice: 0, maxPrice: 3400, lastListingId: null },
      {
        listings: [
          { id: 63037, goodsName: '骏曜星藏', listedPrice: 3333, remainingAssetCount: 0, listedStatus: 2, tradeBoard: 1 },
          { id: 63038, goodsName: '骏曜星藏', listedPrice: 3400, remainingAssetCount: 17, listedStatus: 2, tradeBoard: 1 },
        ],
      },
    );
    assert.equal(selected.id, 63038);
  });

  it('rejects a quick-order URL copied from an inactive alert', async () => {
    const service = new OrderExecutionService({ app: { logger: { warn() {} } } });
    service.queryOne = async () => ({
      id: 7,
      assetId: 71,
      targetGoodsName: null,
      priceMode: 'total',
      thresholdPrice: 1800,
      enabled: 1,
      alertActive: 0,
    });
    const monitor = await service.findMonitorSource({
      monitorId: 7,
      assetId: 71,
      targetGoodsName: null,
      priceMode: 'total',
      thresholdPrice: 1800,
    });
    assert.equal(monitor, null);
  });

  it('creates a product quick-order source with the displayed lowest price as its ceiling', async () => {
    const service = new OrderExecutionService({ app: { logger: { warn() {} } } });
    service.queryOne = async (sql, params) => {
      if (sql.includes('FROM target_assets')) {
        return { id: 34, targetAssetId: 71, assetName: '丙午', tradeBoard: 0 };
      }
      if (sql.includes('FROM asset_variants')) return { id: 1 };
      return null;
    };
    const rule = await service.findProductSource({
      assetId: 34,
      targetGoodsName: '骏曜星藏',
      priceMode: 'total',
      maxPrice: 1800,
      listingId: 61979,
    });
    assert.equal(rule.assetId, 34);
    assert.equal(rule.targetAssetId, 71);
    assert.equal(rule.maxPrice, 1800);
    assert.equal(rule.targetGoodsName, '骏曜星藏');
    assert.equal(rule.productSnapshot, true);
    assert.equal(rule.tradeBoard, 0);
    assert.equal(rule.lastListingId, 61979);
  });

  it('verifies a product quick-order candidate from the current listing feed instead of the price-less detail endpoint', async () => {
    const service = new OrderExecutionService({ app: { logger: { warn() {} } } });
    service.ctx = {
      service: {
        chinadepSales: {
          async fetchListingPage(credentials, targetAssetId, pageCount) {
            assert.equal(targetAssetId, 71);
            assert.equal(pageCount, 1);
            return {
              ok: true,
              pageSize: 100,
              total: 1,
              rows: [{
                id: 61979, goodsChainId: 61979, goodsName: '骏曜星藏',
                listedPrice: 1777, availableCount: 1, listedStatus: 2,
              }],
            };
          },
          normalize(row) {
            return { ...row, remainingAssetCount: row.availableCount, unitPrice: 1777 };
          },
        },
      },
    };
    const result = await service.findCurrentListing(
      { targetAssetId: 71, tradeBoard: 0 }, { token: 'token' }, 61979);
    assert.equal(result.ok, true);
    assert.equal(result.listing.listedPrice, 1777);
  });

  it('rejects a product quick-order source for an unknown asset or variant', async () => {
    const service = new OrderExecutionService({ app: { logger: { warn() {} } } });
    service.queryOne = async () => null;
    const rule = await service.findProductSource({
      assetId: 999,
      targetGoodsName: null,
      priceMode: 'total',
      maxPrice: 1800,
      listingId: 61979,
    });
    assert.equal(rule, null);
  });

  it('creates exactly one order attempt and returns the cashier URL', async () => {
    const { service, updates, events, paymentCalls, getCreateCalls } = createSubmitService();
    const result = await service.submit('00000000-0000-4000-8000-000000000001', 'captcha-value');
    assert.equal(result.httpStatus, 200);
    assert.equal(result.body.status, 'order_created');
    assert.equal(result.body.paymentUrl, 'https://pay.test/checkout');
    assert.equal(result.body.payChannelId, 5);
    assert.equal(result.body.payChannelName, '汇付支付');
    assert.equal(paymentCalls[0][4], 5);
    assert.equal(getCreateCalls(), 1);
    assert.equal(updates.at(-1).status, 'created');
    assert.equal(events.at(-1).status, 'order_created');
  });

  it('refuses a second submission of the same attempt', async () => {
    const { service, getCreateCalls } = createSubmitService({ claimed: false });
    const result = await service.submit('00000000-0000-4000-8000-000000000001', 'captcha-value');
    assert.equal(result.httpStatus, 409);
    assert.equal(result.body.status, 'attempt_not_submittable');
    assert.equal(getCreateCalls(), 0);
  });

  it('keeps a scheduled order and its CAPTCHA only in process memory', async () => {
    const { service, runs, getCreateCalls } = createSubmitService();
    const id = '00000000-0000-4000-8000-000000000001';
    service.activeAttempt = async () => ({
      rule: { id: 1, assetId: 71, priceMode: 'total' },
      credentials: { id: 2, mobile: '13900000000' },
      attempt: {
        id, status: 'prepared', inviteBound: 1, listingId: 9,
        expiresAt: new Date(Date.now() + 8 * 60 * 1000).toISOString(),
      },
    });
    const scheduledAt = new Date(Date.now() + 60 * 1000).toISOString();
    const captchaValidUntil = new Date(Date.now() + 3 * 60 * 1000).toISOString();
    const result = await service.schedule(id, 'captcha-memory-only', scheduledAt, captchaValidUntil);
    assert.equal(result.httpStatus, 200);
    assert.equal(result.body.memoryOnly, true);
    assert.equal(service.app.orderExecutionSchedules.has(id), true);
    assert.equal(service.app.orderExecutionSchedules.get(id).validate, 'captcha-memory-only');
    assert.equal(runs.length, 0);

    const blocked = await service.submit(id, 'captcha-memory-only');
    assert.equal(blocked.httpStatus, 409);
    assert.equal(blocked.body.status, 'already_scheduled');
    assert.equal(getCreateCalls(), 0);

    const cancelled = await service.cancelSchedule(id);
    assert.equal(cancelled.httpStatus, 200);
    assert.equal(service.app.orderExecutionSchedules.has(id), false);
  });

  it('executes due memory schedules directly without a second inventory request', async () => {
    const { service, getCreateCalls } = createSubmitService();
    const id = '00000000-0000-4000-8000-000000000001';
    service.scheduleRegistry();
    const entry = {
      validate: 'captcha-memory-only',
      scheduledAt: new Date(Date.now() - 1000).toISOString(),
      captchaValidUntil: new Date(Date.now() + 60 * 1000).toISOString(),
      timer: null,
    };
    service.app.orderExecutionSchedules.set(id, entry);
    service.findAttempt = async () => ({ status: 'prepared' });
    let verificationCalls = 0;
    service.verifyExactListing = async () => {
      verificationCalls += 1;
      return { ok: false, status: 'unexpected' };
    };
    const result = await service.executeScheduled(id, entry);
    assert.equal(result.httpStatus, 200);
    assert.equal(verificationCalls, 0);
    assert.equal(getCreateCalls(), 1);
    assert.equal(service.app.orderExecutionSchedules.has(id), false);
  });

  it('does not create an order when the in-memory CAPTCHA deadline has passed', async () => {
    const { service, updates, getCreateCalls } = createSubmitService();
    const id = '00000000-0000-4000-8000-000000000001';
    service.scheduleRegistry();
    const entry = {
      validate: 'captcha-expired',
      scheduledAt: new Date(Date.now() - 2000).toISOString(),
      captchaValidUntil: new Date(Date.now() - 1000).toISOString(),
      timer: null,
    };
    service.app.orderExecutionSchedules.set(id, entry);
    service.findAttempt = async () => ({ status: 'prepared' });
    const result = await service.executeScheduled(id, entry);
    assert.equal(result.httpStatus, 409);
    assert.equal(result.body.status, 'captcha_expired');
    assert.equal(getCreateCalls(), 0);
    assert.equal(updates.at(-1).status, 'failed');
  });

  it('prepares an attempt from the cached snapshot without re-reading the target feed', async () => {
    const service = new OrderExecutionService({ app: { logger: { warn() {} } } });
    let liveCalls = 0;
    service.findMonitorSource = async () => ({
      id: 7, assetId: 71, assetName: '丙午', targetAssetId: 71, tradeBoard: 0,
      targetGoodsName: null, priceMode: 'total', thresholdPrice: 2000,
    });
    service.findCurrentListing = async () => {
      liveCalls += 1;
      throw new Error('prepare must not read the live listing feed');
    };
    service.run = async () => ({ changes: 1 });
    service.ctx = {
      service: {
        connectionStore: {
          async getCredentialsForRole() { return { id: 2, mobile: '18980022603', token: 'token' }; },
          async markAuthExpired() {},
        },
        market: {
          async read() {
            return {
              listings: [{
                goodsChainId: 65354, goodsName: '引领群伦·32周年', listedPrice: 1119,
                unitPrice: 1119, totalAssetCount: 1, remainingAssetCount: 1,
                listedStatus: 2, rightsStatus: 1, tradeBoard: 0,
              }],
            };
          },
          project(snapshot) { return snapshot; },
        },
        chinadepOrders: {
          async inviteStatus() { return { ok: true, bound: true }; },
        },
      },
    };
    const result = await service.prepare({ monitorId: 7, assetId: 71, priceMode: 'total', maxPrice: 2000 });
    assert.equal(result.httpStatus, 200);
    assert.equal(liveCalls, 0);
    assert.equal(result.body.attempt.listingId, 65354);
    assert.equal(result.body.attempt.totalPrice, 1119);
  });

  it('submits immediately without a second inventory request after confirmation', async () => {
    const { service, getCreateCalls } = createSubmitService();
    let verificationCalls = 0;
    service.verifyExactListing = async () => {
      verificationCalls += 1;
      return { ok: false, status: 'unexpected' };
    };
    const result = await service.submit('00000000-0000-4000-8000-000000000001', 'captcha-value');
    assert.equal(result.httpStatus, 200);
    assert.equal(verificationCalls, 0);
    assert.equal(getCreateCalls(), 1);
  });

  it('keeps an uncertain upstream result non-retryable', async () => {
    const { service, updates } = createSubmitService({
      orderResult: { ok: false, httpStatus: 502, status: 'upstream_unavailable', message: 'timeout' },
    });
    const result = await service.submit('00000000-0000-4000-8000-000000000001', 'captcha-value');
    assert.equal(result.httpStatus, 502);
    assert.equal(updates.at(-1).status, 'result_unknown');
  });

  it('keeps a created order even when cashier URL generation fails', async () => {
    const { service, updates } = createSubmitService({
      paymentResult: { ok: false, status: 'cashier_code_missing', message: 'cashier failed' },
    });
    const result = await service.submit('00000000-0000-4000-8000-000000000001', 'captcha-value');
    assert.equal(result.body.success, true);
    assert.equal(result.body.status, 'order_created_payment_link_failed');
    assert.equal(updates.at(-1).status, 'created_payment_link_failed');
    assert.equal(updates.at(-1).targetOrderId, '901');
  });
});
