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
      logger: { warn() {} },
    },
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

  it('creates an order and returns a cashier URL', async () => {
    const { service, calls } = createService([
      { status: 200, data: { code: 1, data: { id: 901, payNo: 'PAY-1' } } },
      { status: 200, data: { code: 1, data: 'cashier-code' } },
    ]);
    const order = await service.createOrder(credentials, 63037, 'order-captcha');
    assert.deepStrictEqual(order, { ok: true, orderId: 901, payNo: 'PAY-1' });
    assert.deepStrictEqual(calls[0].options.data, {
      goodsChainId: 63037, captchaId: 'captcha-id', validate: 'order-captcha',
    });
    const payment = await service.paymentUrl(credentials, 901, 'PAY-1', 63037);
    assert.equal(payment.url, 'https://pay.test/payment/?code=cashier-code&payNo=PAY-1');
    assert.equal(calls[1].url, 'https://target.test/sm/api/sand/cashier/create/order/param/code');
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
