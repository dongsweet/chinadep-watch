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
        connectionStore: { getCredentials: async () => ({ mobile: '13800138000', token: 'target-token' }) },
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
