'use strict';

const assert = require('assert');
const ChinadepSalesService = require('../../../app/service/chinadep-sales');

describe('service.chinadepSales', () => {
  it('fetches and normalizes the target listing page', async () => {
    const app = {
      config: { chinadep: { baseUrl: 'https://m-math.chinadep.com', requestTimeout: 1000, userAgent: 'test-agent' } },
      async curl(url, options) {
        app.lastRequest = { url, options };
        return { status: 200, data: { status: '0000', data: { pageSize: 10, pageCount: 1, dataCount: 1, data: [{ id: 55693, goodsName: '知音相伴·31周年（璀璨款）', listedPrice: 17000, availableCount: 34, rightsList: Array.from({ length: 49 }, () => ({ rightsCount: 1, rightsStatus: 1 })) }] } } };
      },
    };
    const service = new ChinadepSalesService({ app });
    const result = await service.fetchListingPage({ token: 'target-token' }, 65, 1, 10);
    assert.equal(result.ok, true);
    assert.equal(result.rows[0].availableCount, 34);
    assert.deepStrictEqual(app.lastRequest.options.data, {
      pageCount: 1, pageSize: 10, assetsId: 65, isLock: true, isTrade: true,
      isSpecial: '', orderType: 5, rightsStatus: '', tag: '', goodsName: '',
      minRightsCount: '', maxRightsCount: '', tradeBoard: 1,
    });
    await service.fetchListingPage({ token: 'target-token' }, 65, 1, 10, 0);
    assert.equal(app.lastRequest.options.data.tradeBoard, 0);
  });

  it('calculates total, remaining and unit asset prices', () => {
    const app = { config: { chinadep: { userAgent: 'test-agent', baseUrl: 'https://example.test' } } };
    const service = new ChinadepSalesService({ app });
    const row = service.normalize({ id: 1, listedPrice: '17000', availableCount: 34, removeDays: 29, rightsList: Array.from({ length: 49 }, () => ({ rightsCount: 1 })) });
    assert.equal(row.totalAssetCount, 49);
    assert.equal(row.remainingAssetCount, 34);
    assert.equal(row.unitPrice, 500);
    assert.equal(row.removeDays, 29);
    const transaction = service.normalize({ id: 2, availableCount: 41, rightsList: [{ rightsCount: 1 }] }, 49);
    assert.equal(transaction.totalAssetCount, 49);
  });

  it('scans every listing page when calculating monitoring prices', async () => {
    const app = { config: { chinadep: { userAgent: 'test-agent', baseUrl: 'https://example.test' } } };
    const service = new ChinadepSalesService({ app });
    service.findAsset = async () => ({ connectionMobile: '13800138000' });
    service.ctx = {
      service: {
        connectionStore: { getCredentialsForRole: async () => ({ mobile: '13800138000', token: 'target-token' }) },
        chinadepAuth: { verifySession: async () => ({ ok: true, status: 'authenticated' }) },
      },
    };
    const calls = [];
    service.listListings = async ({ pageCount }) => {
      calls.push(pageCount);
      const pages = {
        1: { total: 3, rows: [{ id: 1, listedPrice: 1000, unitPrice: 100 }, { id: 2, listedPrice: 900, unitPrice: 180 }], pageSize: 2 },
        2: { total: 3, rows: [{ id: 3, listedPrice: 1200, unitPrice: 80 }], pageSize: 2 },
      };
      return { httpStatus: 200, body: { success: true, fetchedAt: '2026-09-01T00:00:00.000Z', ...pages[pageCount] } };
    };

    const snapshot = await service.currentPriceSnapshot(1, { pageSize: 2, intervalMs: 0 });
    assert.deepStrictEqual(calls, [1, 2]);
    assert.equal(snapshot.totalPrice, 900);
    assert.equal(snapshot.unitPrice, 80);
    assert.equal(snapshot.listingCount, 3);
    assert.equal(snapshot.pages, 2);
  });

  it('filters listings by concrete variant while preserving quantity per listing', async () => {
    const app = { config: { chinadep: { userAgent: 'test-agent', baseUrl: 'https://example.test' } } };
    const service = new ChinadepSalesService({ app });
    service.findAsset = async () => ({ targetAssetId: 71 });
    service.ctx = {
      service: {
        connectionStore: { getCredentialsForRole: async () => ({ mobile: '13800138000', token: 'target-token' }) },
        chinadepAuth: { verifySession: async () => ({ ok: true, status: 'authenticated' }) },
      },
    };
    service.listListings = async () => ({
      httpStatus: 200,
      body: {
        total: 3,
        pageSize: 100,
        fetchedAt: '2026-09-01T00:00:00.000Z',
        rows: [
          { id: 1, goodsChainId: 1, goodsName: '骏曜星藏', listedPrice: 500, remainingAssetCount: 2, unitPrice: 250 },
          { id: 2, goodsChainId: 2, goodsName: '骏泽云藏', listedPrice: 100, remainingAssetCount: 1, unitPrice: 100 },
          { id: 3, goodsChainId: 3, goodsName: '骏曜星藏', listedPrice: 400, remainingAssetCount: 2, unitPrice: 200 },
        ],
      },
    });

    const snapshot = await service.currentPriceSnapshot(1, { targetGoodsName: '骏曜星藏', intervalMs: 0 });
    assert.equal(snapshot.listingCount, 2);
    assert.equal(snapshot.totalPrice, 400);
    assert.equal(snapshot.unitPrice, 200);
    assert.deepStrictEqual(snapshot.listings.map(row => row.id), [1, 3]);
  });

  it('uses every concrete listing when target goods scope is wildcard', async () => {
    const app = { config: { chinadep: { userAgent: 'test-agent', baseUrl: 'https://example.test' } } };
    const service = new ChinadepSalesService({ app });
    service.findAsset = async () => ({ targetAssetId: 71 });
    service.ctx = {
      service: {
        connectionStore: { getCredentialsForRole: async () => ({ mobile: '13800138000', token: 'target-token' }) },
        chinadepAuth: { verifySession: async () => ({ ok: true, status: 'authenticated' }) },
      },
    };
    service.listListings = async () => ({
      httpStatus: 200,
      body: {
        total: 2,
        pageSize: 100,
        fetchedAt: '2026-09-01T00:00:00.000Z',
        rows: [
          { id: 1, goodsChainId: 1, goodsName: '骏曜星藏', listedPrice: 500, remainingAssetCount: 2, unitPrice: 250 },
          { id: 2, goodsChainId: 2, goodsName: '骏泽云藏', listedPrice: 100, remainingAssetCount: 1, unitPrice: 100 },
        ],
      },
    });

    const snapshot = await service.currentPriceSnapshot(1, { targetGoodsName: null, intervalMs: 0 });
    assert.equal(snapshot.listingCount, 2);
    assert.equal(snapshot.totalPrice, 100);
    assert.equal(snapshot.unitPrice, 100);
  });

  it('fetches and normalizes the target sales page', async () => {
    const app = {
      config: { chinadep: { baseUrl: 'https://m-math.chinadep.com', requestTimeout: 1000, userAgent: 'test-agent' } },
      async curl(url, options) {
        app.lastRequest = { url, options };
        return { status: 200, data: { code: 1, data: { pageSize: 10, pageCount: 1, dataCount: 1, data: [{ id: 123, assetsName: '测试商品', goodsName: '测试商品-001', listedPrice: '88.50', customerName: 'ab*****z', listedTime: '2026-09-01 10:00:00' }] } } };
      },
    };
    const service = new ChinadepSalesService({ app });
    const result = await service.fetchPage({ token: 'target-token' }, 65, 1, 10);
    assert.equal(result.ok, true);
    assert.equal(result.total, 1);
    assert.equal(result.rows[0].listedPrice, '88.50');
    assert.deepStrictEqual(app.lastRequest.options.data, { pageCount: 1, pageSize: 10, isListed: 2, orderType: 4, assetsId: 65 });
    assert.equal(app.lastRequest.options.headers.Authorization, 'target-token');
  });

  it('returns an explicit status when the target token expired', async () => {
    const app = {
      config: { chinadep: { baseUrl: 'https://m-math.chinadep.com', requestTimeout: 1000, userAgent: 'test-agent' } },
      async curl() { return { status: 200, data: { code: 401, status: '401', msg: '登录已超时请重新登录' } }; },
    };
    const service = new ChinadepSalesService({ app });
    const result = await service.fetchPage({ token: 'expired' }, 65, 1, 10);
    assert.equal(result.httpStatus, 401);
    assert.equal(result.status, 'target_auth_expired');
  });
});
