'use strict';

const assert = require('assert');
const ChinadepOrdersService = require('../../../app/service/chinadep-orders');

function createService(responses) {
  let index = 0;
  const calls = [];
  const app = {
    config: {
      chinadep: {
        baseUrl: 'https://target.test',
        userAgent: 'test-agent',
        requestTimeout: 1000,
        captchaId: 'captcha-id',
        paymentBaseUrl: 'https://pay.test',
        orderReturnUrl: 'https://target.test/#/order',
      },
    },
    logger: { warn() {} },
    async curl(url, options) {
      calls.push({ url, options });
      return responses[index++];
    },
  };
  return { service: new ChinadepOrdersService({ app }), calls };
}

const credentials = { token: 'target-token', deviceToken: 'device-token' };

describe('service.chinadepOrders', () => {
  it('checks invitation-code status for the target asset', async () => {
    const { service, calls } = createService([{ status: 200, data: { code: 1, data: null } }]);
    const result = await service.inviteStatus(credentials, 71);
    assert.equal(result.bound, false);
    assert.equal(calls[0].url, 'https://target.test/sm/api/customer/tradeCodeStatus');
    assert.deepStrictEqual(calls[0].options.data, { assetsId: 71 });
    assert.equal(calls[0].options.headers.Authorization, 'target-token');
  });

  it('sends and binds a trade invitation code', async () => {
    const { service, calls } = createService([
      { status: 200, data: { code: 1, msg: 'sent' } },
      { status: 200, data: { code: 1 } },
    ]);
    assert.equal((await service.sendInviteCode(credentials, 71, 'captcha-value')).ok, true);
    assert.equal((await service.bindInviteCode(credentials, 71, '123456')).ok, true);
    assert.equal(calls[0].options.method, 'GET');
    assert.equal(calls[0].options.data.captchaId, 'captcha-id');
    assert.equal(calls[0].options.data.validate, 'captcha-value');
    assert.equal(calls[1].options.method, 'PUT');
    assert.deepStrictEqual(calls[1].options.data, { assetsId: 71, tradeCode: '123456' });
  });

  it('creates an order and returns a Sand cashier URL by default', async () => {
    const { service, calls } = createService([
      { status: 200, data: { code: 1, data: { id: 901, payNo: 'PAY-1', payChannelId: 2 } } },
      { status: 200, data: { code: 1, data: 'cashier-code' } },
    ]);
    const order = await service.createOrder(credentials, 63037, 'order-captcha');
    assert.deepStrictEqual(order, { ok: true, orderId: 901, payNo: 'PAY-1', payChannelId: 2 });
    assert.deepStrictEqual(calls[0].options.data, {
      goodsChainId: 63037, captchaId: 'captcha-id', validate: 'order-captcha',
    });
    const payment = await service.paymentUrl(credentials, 901, 'PAY-1', 63037, order.payChannelId);
    assert.equal(payment.ok, true);
    assert.equal(payment.payChannelId, 2);
    assert.equal(payment.payChannelName, '杉德支付');
    assert.equal(payment.url, 'https://pay.test/payment/?code=cashier-code&payNo=PAY-1');
    assert.equal(calls[1].url, 'https://target.test/sm/api/sand/cashier/create/order/param/code');
    assert.equal(calls[1].options.data.returnUrl, 'https://target.test/#/order?id=901&goodsChainId=63037');
  });

  it('uses the HuiFu cashier endpoint and landing URL when payChannelId is 5', async () => {
    const { service, calls } = createService([
      { status: 200, data: { code: 1, data: { id: 62280, payNo: 'PB9038', payChannelId: 5 } } },
      { status: 200, data: { code: 1, data: 'hf-code-123' } },
    ]);
    const order = await service.createOrder(credentials, 63037, 'order-captcha');
    assert.deepStrictEqual(order, { ok: true, orderId: 62280, payNo: 'PB9038', payChannelId: 5 });

    const payment = await service.paymentUrl(credentials, 62280, 'PB9038', 63037, order.payChannelId);
    assert.equal(payment.ok, true);
    assert.equal(payment.payChannelId, 5);
    assert.equal(payment.payChannelName, '汇付支付');
    assert.equal(payment.url, 'https://target.test/#/pages/land/cashier?c=hf-code-123');
    assert.equal(calls[1].url, 'https://target.test/sm/api/hf/cashier/create/order/param/code');
    assert.deepStrictEqual(calls[1].options.data, {
      orderId: 62280,
      orderPaymentNo: 'PB9038',
      returnUrl: 'https://target.test/#/order?id=62280&goodsChainId=63037&src=hf',
    });
  });

  it('falls back to HuiFu cashier when payChannelId is omitted and Sand reports a channel change', async () => {
    const { service, calls } = createService([
      { status: 200, data: { code: 0, status: '5001', msg: '该资产的支付渠道已调整，暂时无法购买' } },
      { status: 200, data: { code: 1, data: 'hf-fallback-code' } },
    ]);
    const payment = await service.paymentUrl(credentials, 62280, 'PB9038', 63037);
    assert.equal(payment.ok, true);
    assert.equal(payment.payChannelId, 5);
    assert.equal(payment.payChannelName, '汇付支付');
    assert.equal(payment.url, 'https://target.test/#/pages/land/cashier?c=hf-fallback-code');
    assert.equal(calls[0].url, 'https://target.test/sm/api/sand/cashier/create/order/param/code');
    assert.equal(calls[1].url, 'https://target.test/sm/api/hf/cashier/create/order/param/code');
  });

  it('reports wallet_not_opened when HuiFu returns status 3020 or 3043', async () => {
    const { service } = createService([
      { status: 200, data: { code: 0, status: '3020', msg: '未开通钱包' } },
    ]);
    const result = await service.paymentUrl(credentials, 62280, 'PB9038', 63037, 5);
    assert.equal(result.ok, false);
    assert.equal(result.status, 'wallet_not_opened');
    assert.equal(result.code, '3020');
  });

  it('treats a missing order identifier as an uncertain result', async () => {
    const { service } = createService([{ status: 200, data: { code: 1, data: {} } }]);
    const result = await service.createOrder(credentials, 63037, 'order-captcha');
    assert.equal(result.ok, false);
    assert.equal(result.status, 'uncertain_order_result');
  });

  it('marks an invalid target token as an expired connection', async () => {
    const { service } = createService([{ status: 200, data: { code: 401, msg: '登录已失效' } }]);
    const result = await service.inviteStatus(credentials, 71);
    assert.equal(result.status, 'target_auth_expired');
    assert.equal(result.httpStatus, 401);
  });
});
