'use strict';

const assert = require('assert');
const crypto = require('crypto');
const NotificationService = require('../../../app/service/notification');

function createService(notification, response = { status: 200, data: { code: 0, msg: 'success' } }) {
  const app = {
    config: { notification },
    logger: { warn() {} },
    async curl(url, options) {
      app.lastRequest = { url, options };
      return response;
    },
  };
  return { service: new NotificationService({ app }), app };
}

function createStoredPrefixDatabase(prefix) {
  return {
    get(sql, params, callback) {
      callback(null, { value: prefix });
    },
  };
}

describe('service.notification', () => {
  it('reports an unconfigured Feishu webhook without sending', async () => {
    const { service, app } = createService({ enabled: true });
    assert.deepStrictEqual(await service.status(), {
      enabled: true,
      configured: false,
      provider: null,
      signed: false,
      prefix: '【CHINADEP】',
    });
    const result = await service.sendText('test');
    assert.equal(result.status, 'not_configured');
    assert.equal(app.lastRequest, undefined);
  });

  it('sends a signed Feishu text message', async () => {
    const { service, app } = createService({
      enabled: true,
      feishuWebhookUrl: 'https://open.feishu.cn/open-apis/bot/v2/hook/test',
      feishuSecret: 'secret-value',
      requestTimeout: 1000,
    });
    const result = await service.sendText('价格提醒');
    assert.deepStrictEqual(result, { ok: true, status: 'sent' });
    assert.equal(app.lastRequest.url, 'https://open.feishu.cn/open-apis/bot/v2/hook/test');
    assert.equal(app.lastRequest.options.method, 'POST');
    assert.equal(app.lastRequest.options.contentType, 'json');
    assert.equal(app.lastRequest.options.data.msg_type, 'text');
    assert.equal(app.lastRequest.options.data.content.text, '【CHINADEP】 价格提醒');
    const { timestamp, sign } = app.lastRequest.options.data;
    const stringToSign = `${timestamp}\nsecret-value`;
    const expected = crypto.createHmac('sha256', stringToSign).update('').digest('base64');
    assert.match(timestamp, /^\d+$/);
    assert.equal(sign, expected);
  });

  it('normalizes a monitor alert message', () => {
    const { service } = createService({ enabled: true });
    assert.equal(service.formatMonitorAlert({
      assetName: '测试商品', priceMode: 'unit', currentPrice: 12.5, thresholdPrice: 20,
    }), '价格提醒：测试商品\n当前最低剩余资产单价 ￥12.5\n提醒线 ￥20');
  });

  it('formats an account expiration notice with a masked mobile', () => {
    const { service } = createService({ enabled: true });
    assert.equal(service.formatConnectionExpired({ mobile: '13900123412' }),
      '登录失效提醒：监控平台账号 13900****12 的登录状态已失效，请打开“平台登录”重新验证。');
  });

  it('prepends the stored prefix to outgoing messages', async () => {
    const { service, app } = createService({
      enabled: true,
      feishuWebhookUrl: 'https://example.test/hook',
    });
    app.database = createStoredPrefixDatabase('【自定义】');
    await service.sendText('测试内容');
    assert.equal(app.lastRequest.options.data.content.text, '【自定义】 测试内容');
  });
});
