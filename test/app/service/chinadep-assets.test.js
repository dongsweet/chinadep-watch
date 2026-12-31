'use strict';

const assert = require('assert');
const ChinadepAssetsService = require('../../../app/service/chinadep-assets');

describe('service.chinadepAssets', () => {
  it('includes the linked monitor state when listing assets', async () => {
    let assetQuery = '';
    const app = {
      database: {
        all(sql, params, callback) {
          if (sql.includes('FROM asset_variants')) return callback(null, [{ assetId: 1, targetGoodsName: '测试细类' }]);
          if (sql.includes('FROM market_snapshots')) return callback(null, [{
            assetId: 1,
            fetchedAt: '2026-11-27T06:00:00.000Z',
            listingsJson: JSON.stringify([{
              id: 63037, goodsChainId: 63037, goodsName: '测试细类',
              listedPrice: 1800, remainingAssetCount: 1, listedStatus: 2, unitPrice: 1800,
            }]),
          }]);
          assetQuery = sql;
          callback(null, [{
            id: 1,
            targetAssetId: 75,
            name: '测试资产',
            enabled: 1,
            monitorId: 9,
            monitorEnabled: 1,
            monitorAlertActive: 0,
            monitorCurrentPrice: 88,
          }]);
        },
      },
    };
    const service = new ChinadepAssetsService({ app });
    const assets = await service.list();

    assert(assetQuery.includes('LEFT JOIN asset_monitors'));
    assert(assetQuery.includes('ORDER BY a.target_asset_id DESC, a.id DESC'));
    assert.equal(assetQuery.includes('a.updated_at DESC'), false);
    assert.equal(assetQuery.includes('a.enabled DESC'), false);
    assert.deepStrictEqual(assets[0].variants, ['测试细类']);
    assert.equal(assets[0].buyNowPrice, 1800);
    assert.equal(assets[0].buyNowListingId, 63037);
    assert.equal(assets[0].buyNowGoodsName, '测试细类');
    assert.equal(assets[0].monitorId, 9);
    assert.equal(assets[0].monitorEnabled, true);
    assert.equal(assets[0].monitorAlertActive, false);
    assert.equal(assets[0].monitorCurrentPrice, 88);
  });

  it('fetches and normalizes the target asset page', async () => {
    const app = {
      config: {
        chinadep: {
          baseUrl: 'https://m-math.chinadep.com',
          requestTimeout: 1000,
          userAgent: 'test-agent',
        },
      },
      async curl(url, options) {
        app.lastRequest = { url, options };
        return {
          status: 200,
          data: {
            code: 1,
            data: {
              pageSize: 10,
              dataCount: 1,
              data: [{
                id: 71,
                name: '测试资产',
                issuerName: '测试发行方',
                issuerId: 16,
                assetsType: { id: 2, name: '品牌营销' },
                assetsFileType: { id: 3, name: '图片' },
                issuePrice: 199,
                maxPrice: 9999,
                issueCount: 2026,
                tradeStartTime: '2026-03-16 12:00:00',
              }],
            },
          },
        };
      },
    };
    const service = new ChinadepAssetsService({ app });
    const result = await service.fetchPage({ token: 'target-token', deviceToken: 'device-token' }, 1, 10);

    assert.equal(result.ok, true);
    assert.equal(result.rows[0].id, 71);
    assert.equal(app.lastRequest.options.method, 'GET');
    assert.deepStrictEqual(app.lastRequest.options.data, { pageCount: 1, pageSize: 10, searchText: '' });
    assert.equal(app.lastRequest.options.headers.Authorization, 'target-token');
  });

  it('returns an explicit status when the target token expired', async () => {
    const app = {
      config: { chinadep: { baseUrl: 'https://m-math.chinadep.com', requestTimeout: 1000, userAgent: 'test-agent' } },
      async curl() { return { status: 200, data: { code: 401, status: '401', msg: '登录已超时请重新登录' } }; },
    };
    const service = new ChinadepAssetsService({ app });
    const result = await service.fetchPage({ token: 'expired' }, 1, 10);
    assert.equal(result.httpStatus, 401);
    assert.equal(result.status, 'target_auth_expired');
  });

  it('marks a connection expired when the target rejects its token', async () => {
    let markedMobile = null;
    const app = {
      config: { chinadep: { baseUrl: 'https://m-math.chinadep.com', requestTimeout: 1000, userAgent: 'test-agent' } },
      async curl() { return { status: 200, data: { code: 401, msg: '登录已超时' } }; },
    };
    const service = new ChinadepAssetsService({ app });
    service.ctx = { service: { connectionStore: { markAuthExpired: async mobile => { markedMobile = mobile; } } } };
    const result = await service.fetchPage({ token: 'expired', mobile: '13800138000' }, 1, 1);
    assert.equal(result.status, 'target_auth_expired');
    assert.equal(markedMobile, '13800138000');
  });
});
