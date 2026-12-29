'use strict';

const assert = require('assert');
const { app } = require('egg-mock/bootstrap');
const ChinadepHoldingsService = require('../../../app/service/chinadep-holdings');

function createService(response) {
  const app = {
    config: {
      chinadep: {
        baseUrl: 'https://m-math.chinadep.com',
        requestTimeout: 1000,
        userAgent: 'test-agent',
      },
    },
    logger: { warn() {} },
    async curl(url, options) {
      app.lastRequest = { url, options };
      return response;
    },
  };
  return { service: new ChinadepHoldingsService({ app }), app };
}

const credentials = { token: 'target-token', deviceToken: 'device-token' };

describe('service.chinadepHoldings', () => {
  it('reads my assets with the authenticated customer endpoint', async () => {
    const { service, app } = createService({
      status: 200,
      data: {
        code: 1,
        data: {
          data: [{
            chainId: 71, name: '丙午', ownerCount: 3, coverUrl: 'https://img.test/a.png', tradeBoard: 0,
          }],
          dataCount: 1,
          pageCount: 1,
          pageSize: 20,
        },
      },
    });
    service.holdings = async () => ({
      ok: true,
      rows: [{
        rightsStatus: 1, remainingAssetCount: 2,
        rightsList: [ { rightsName: '保级航段', rightsCount: 1, rightsStatus: 1 } ],
      }],
    });
    const result = await service.myAssets(credentials, { pageCount: 1, pageSize: 20 });
    assert.equal(result.ok, true);
    assert.equal(result.total, 1);
    assert.equal(result.rows[0].assetsName, '丙午');
    assert.equal(result.rows[0].chainId, 71);
    assert.equal(result.rows[0].ownerCount, 3);
    assert.equal(result.rows[0].tradeBoard, 0);
    assert.equal(result.rows[0].remainingAssetCount, 2);
    assert.equal(result.rows[0].rightsStatus, 1);
    assert.deepStrictEqual(result.rows[0].rightsList, [ { rightsName: '保级航段', rightsCount: 1, rightsStatus: 1 } ]);
    assert.equal(app.lastRequest.url, 'https://m-math.chinadep.com/sm/api/customer/assetsPage');
    assert.equal(app.lastRequest.options.method, 'GET');
    assert.equal(app.lastRequest.options.headers.Authorization, 'target-token');
    assert.equal(app.lastRequest.options.headers['Tencent-DeviceToken'], 'device-token');
  });

  it('requests every sale status so sold and cancelled listings are not hidden', async () => {
    const { service, app } = createService({
      status: 200,
      data: { code: 1, data: { data: [], dataCount: 0 } },
    });
    await service.listedItems(credentials, { pageCount: 1, pageSize: 20 });
    assert.deepStrictEqual(app.lastRequest.options.data.listedStatus, [ 2, 3, 4, 5, 6 ]);
  });

  it('reads my buy orders and confirms receipt with the order id', async () => {
    const { service, app } = createService({
      status: 200,
      data: {
        code: 1,
        data: { data: [ { id: 61620, assetsName: '传递吉祥', goodsName: '金辉款', tokenId: '36372', listedPrice: 1199, orderStatus: 2, orderNo: 'NO-1' } ], dataCount: 1 },
      },
    });
    const orders = await service.buyOrders(credentials, { pageCount: 1, pageSize: 50 });
    assert.equal(orders.ok, true);
    assert.equal(orders.rows[0].orderStatus, 2);
    assert.equal(orders.rows[0].orderNo, 'NO-1');
    assert.equal(app.lastRequest.url, 'https://m-math.chinadep.com/sm/api/customer/orderPage');

    const { service: confirmService, app: confirmApp } = createService({ status: 200, data: { code: 1, msg: '成功' } });
    const confirmed = await confirmService.confirmReceipt(credentials, 61620);
    assert.equal(confirmed.ok, true);
    assert.equal(confirmed.status, 'receipt_confirmed');
    assert.equal(confirmApp.lastRequest.url, 'https://m-math.chinadep.com/sm/api/trade/orderConfirm');
    assert.equal(confirmApp.lastRequest.options.method, 'PUT');
    assert.deepStrictEqual(confirmApp.lastRequest.options.data, { orderId: 61620 });
  });

  it('reads holdings for one asset', async () => {
    const { service, app } = createService({
      status: 200,
      data: { code: 1, data: { data: [{ id: 5, goodsChainId: 5, goodsName: '骏泽云藏', remainingAssetCount: 1 }], dataCount: 1 } },
    });
    const result = await service.holdings(credentials, 71, { pageCount: 1, pageSize: 20 });
    assert.equal(result.ok, true);
    assert.equal(result.rows[0].goodsChainId, 5);
    assert.equal(app.lastRequest.url, 'https://m-math.chinadep.com/sm/api/customer/goodsChainPage');
    assert.equal(app.lastRequest.options.data.assetsId, 71);
  });

  it('reads the listing limit before selling', async () => {
    const { service, app } = createService({
      status: 200,
      data: {
        code: 1,
        data: {
          platformStatus: 1, tradeStatus: 1, feeScale: 0.02, averageAmt: 1700,
          isLivingCheck: true, tradeStartTime: '2026-12-10 09:00:00', tradeEndTime: '2026-12-10 18:00:00',
          alertMessages: [ '注意风险' ],
        },
      },
    });
    const result = await service.listingLimit(credentials, 9001);
    assert.equal(result.ok, true);
    assert.equal(result.limit.feeScale, 0.02);
    assert.equal(result.limit.isLivingCheck, true);
    assert.deepStrictEqual(result.limit.alertMessages, [ '注意风险' ]);
    assert.equal(app.lastRequest.url, 'https://m-math.chinadep.com/sm/api/trade/onSelfLimit');
    assert.equal(app.lastRequest.options.data.goodsChainId, 9001);
  });

  it('lists an asset with the confirmed price and validity without hardcoding a legacy channel', async () => {
    const { service, app } = createService({ status: 200, data: { code: 1, msg: '上架成功' } });
    const result = await service.listForSale(credentials, {
      goodsChainId: 9001, listedPrice: 1888.5, removeDays: 30, livingCheckToken: 'living-token',
    });
    assert.equal(result.ok, true);
    assert.equal(result.status, 'listed');
    assert.equal(app.lastRequest.url, 'https://m-math.chinadep.com/sm/api/trade/onSelf');
    assert.equal(app.lastRequest.options.method, 'PUT');
    assert.deepStrictEqual(app.lastRequest.options.data, {
      goodsChainId: 9001,
      listedPrice: 1888.5,
      removeDays: 30,
      livingCheckToken: 'living-token',
    });
  });

  it('reports a living-check requirement instead of a generic failure', async () => {
    const { service } = createService({ status: 200, data: { code: 0, msg: '请先完成活体验证' } });
    const result = await service.listForSale(credentials, {
      goodsChainId: 9001, listedPrice: 1888, removeDays: 30,
    });
    assert.equal(result.ok, false);
    assert.equal(result.status, 'living_check_required');
  });

  it('delists an asset', async () => {
    const { service, app } = createService({ status: 200, data: { code: 1, msg: '下架成功' } });
    const result = await service.delist(credentials, 9001);
    assert.equal(result.ok, true);
    assert.equal(result.status, 'delisted');
    assert.equal(app.lastRequest.url, 'https://m-math.chinadep.com/sm/api/trade/offSelf');
    assert.equal(app.lastRequest.options.method, 'PUT');
    assert.equal(app.lastRequest.options.contentType, 'json');
    assert.deepStrictEqual(app.lastRequest.options.data, { goodsChainId: 9001 });
  });

  it('sends the listing request as JSON so the target receives goodsChainId', async () => {
    const { service, app } = createService({ status: 200, data: { code: 1, msg: '上架成功' } });
    await service.listForSale(credentials, { goodsChainId: 9001, listedPrice: 1888, removeDays: 30 });
    assert.equal(app.lastRequest.options.method, 'PUT');
    assert.equal(app.lastRequest.options.contentType, 'json');
  });

  it('surfaces a target refusal reason when a listing is locked', async () => {
    const { service } = createService({ status: 200, data: { status: '5008', msg: '商品正在交易中', code: 0, success: false } });
    const result = await service.delist(credentials, 62736);
    assert.equal(result.ok, false);
    assert.equal(result.status, 'listing_locked');
    assert(result.message.includes('商品正在交易中'));
  });

  it('marks an expired target session', async () => {
    const { service } = createService({ status: 200, data: { code: 401, msg: '登录已过期' } });
    const result = await service.myAssets(credentials, {});
    assert.equal(result.ok, false);
    assert.equal(result.status, 'target_auth_expired');
    assert.equal(result.httpStatus, 401);
  });
});

describe('holdings endpoints', () => {
  it('requires platform authentication for every holdings action', async () => {
    await app.httpRequest().get('/api/holdings').expect(401);
    await app.httpRequest().get('/api/holdings/71/items').expect(401);
    await app.httpRequest().get('/api/holdings/listed').expect(401);
    await app.httpRequest().get('/api/holdings/9001/limit').expect(401);
    await app.httpRequest().post('/api/holdings/list').send({}).expect(401);
    await app.httpRequest().post('/api/holdings/delist').send({}).expect(401);
    await app.httpRequest().get('/api/holdings/orders').expect(401);
    await app.httpRequest().post('/api/holdings/orders/confirm').send({}).expect(401);
  });

  it('serves the holdings page with sell and delist controls', async () => {
    const page = await app.httpRequest().get('/holdings.html').expect(200);
    assert(page.text.includes('我的数字资产'));
    assert(page.text.includes('id="sellModal"'));
    assert(page.text.includes('确认上架'));
    assert(page.text.includes('delist-item'));
    assert(page.text.includes('/api/holdings/list'));
    assert(page.text.includes('/api/holdings/delist'));
    assert(page.text.includes('我已核对资产、价格和有效期'));
    assert(page.text.includes("status === 2 ? '出售中'"));
    assert(page.text.includes("status === 3 ? '锁定中'"));
    assert(page.text.includes("status === 4 ? '待买方收货'"));
    assert(page.text.includes("status === 5 ? '已售出'"));
    assert(page.text.includes("status === 6 ? '已取消出售'"));
    assert(page.text.includes('const canDelist = row.listedStatus === 2'));
    assert(page.text.includes("data.role === 'order' ? '下单账号' : '查询账号'"));
    assert(page.text.includes('含出售中、锁定中、待收货、已售出、已取消'));
    assert(page.text.includes('我买入 / 确认收货'));
    assert(page.text.includes('id="ordersList"'));
    assert(page.text.includes('confirm-receipt'));
    assert(page.text.includes('/api/holdings/orders/confirm'));
    assert(page.text.includes("row.orderStatus === 2 || row.orderStatus === 7"));
    assert(page.text.includes('确认收货后不可退单'));
  });

  it('reads holdings from the order account because that account owns the assets', async () => {
    const store = {
      async getCredentialsForRole(role) {
        if (role === 'order') return { id: 19, mobile: '18980022603', token: 'order-token' };
        return { id: 4, mobile: '13990132812', token: 'query-token' };
      },
    };
    const HoldingsController = require('../../../app/controller/holdings');
    const controller = new HoldingsController({ app: {} });
    controller.ctx = {
      session: { platformUser: { id: 1 } },
      query: {},
      service: {
        connectionStore: store,
        chinadepHoldings: {
          async myAssets(credentials) {
            return { ok: true, rows: [ { chainId: 72, assetsName: '知音快线·飞快', ownerCount: 2 } ], total: 1, account: credentials.mobile };
          },
        },
      },
    };
    await controller.myAssets();
    assert.equal(controller.ctx.body.success, true);
    assert.equal(controller.ctx.body.account, '18980022603');
    assert.equal(controller.ctx.body.role, 'order');
    assert.equal(controller.ctx.body.rows[0].ownerCount, 2);
  });

  it('requires explicit confirmation before listing or delisting', async () => {
    const login = await app.httpRequest()
      .post('/api/auth/login')
      .send({ username: 'admin', password: 'admin123' })
      .expect(200);
    const cookie = login.headers['set-cookie'];
    const list = await app.httpRequest()
      .post('/api/holdings/list')
      .set('Cookie', cookie)
      .send({ goodsChainId: 9001, listedPrice: 1888, removeDays: 30 })
      .expect(400);
    assert.equal(list.body.status, 'confirmation_required');
    const delist = await app.httpRequest()
      .post('/api/holdings/delist')
      .set('Cookie', cookie)
      .send({ goodsChainId: 9001 })
      .expect(400);
    assert.equal(delist.body.status, 'confirmation_required');
    const receipt = await app.httpRequest()
      .post('/api/holdings/orders/confirm')
      .set('Cookie', cookie)
      .send({ orderId: 61620 })
      .expect(400);
    assert.equal(receipt.body.status, 'confirmation_required');
  });

  it('validates the listing price and validity range', async () => {
    const login = await app.httpRequest()
      .post('/api/auth/login')
      .send({ username: 'admin', password: 'admin123' })
      .expect(200);
    const cookie = login.headers['set-cookie'];
    const price = await app.httpRequest()
      .post('/api/holdings/list')
      .set('Cookie', cookie)
      .send({ goodsChainId: 9001, listedPrice: 0, removeDays: 30, confirm: true })
      .expect(400);
    assert.equal(price.body.status, 'invalid_request');
    const days = await app.httpRequest()
      .post('/api/holdings/list')
      .set('Cookie', cookie)
      .send({ goodsChainId: 9001, listedPrice: 100, removeDays: 0, confirm: true })
      .expect(400);
    assert.equal(days.body.status, 'invalid_request');
  });
});
