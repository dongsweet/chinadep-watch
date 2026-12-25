'use strict';

const assert = require('assert');
const { app } = require('egg-mock/bootstrap');

async function loginCookie() {
  const response = await app.httpRequest()
    .post('/api/auth/login')
    .send({ username: 'admin', password: 'admin123' })
    .expect(200);
  return response.headers['set-cookie'];
}

describe('order rule endpoints', () => {
  it('uses monitor-owned market data instead of exposing an order-rule polling interval', async () => {
    const response = await app.httpRequest().get('/order-rules.html').expect(200);
    assert.equal(response.text.includes('ruleIntervalSeconds'), false);
    assert(response.text.includes('用最新监控行情预演'));
    assert(response.text.includes('下单规则不单独请求目标平台'));
  });

  it('requires platform authentication', async () => {
    await app.httpRequest().get('/api/order-rules').expect(401);
    await app.httpRequest().post('/api/order-rules').send({}).expect(401);
    await app.httpRequest().post('/api/order-rules/check').expect(401);
  });

  it('validates both bounds and their ordering', async () => {
    const cookie = await loginCookie();
    const missing = await app.httpRequest()
      .post('/api/order-rules')
      .set('Cookie', cookie)
      .send({ assetId: 1, targetGoodsName: null, priceMode: 'total', minPrice: 200, maxPrice: 100 })
      .expect(400);
    assert.equal(missing.body.status, 'invalid_request');
    assert.match(missing.body.message, /价格下限不能高于价格上限/);
  });

  it('normalizes the wildcard marker before validation reaches the service', async () => {
    const cookie = await loginCookie();
    const response = await app.httpRequest()
      .post('/api/order-rules')
      .set('Cookie', cookie)
      .send({
        assetId: 1,
        targetGoodsName: '<任意>',
        priceMode: 'unit',
        minPrice: 100,
        maxPrice: 200,
        intervalSeconds: 60,
      })
      .expect(404);
    assert.equal(response.body.status, 'not_found');
  });

  it('returns preview status without contacting the target when no rules exist', async () => {
    const cookie = await loginCookie();
    const response = await app.httpRequest()
      .post('/api/order-rules/check')
      .set('Cookie', cookie)
      .expect(200);
    assert.equal(response.body.success, true);
    assert.equal(typeof response.body.checkedRuleCount, 'number');
  });
});
