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

describe('live order confirmation endpoints', () => {
  it('requires authentication for every financial action', async () => {
    await app.httpRequest().post('/api/orders/prepare').send({ ruleId: 1 }).expect(401);
    await app.httpRequest().post('/api/orders/00000000-0000-4000-8000-000000000001/invite/send').send({}).expect(401);
    await app.httpRequest().post('/api/orders/00000000-0000-4000-8000-000000000001/invite/bind').send({}).expect(401);
    await app.httpRequest().post('/api/orders/00000000-0000-4000-8000-000000000001/submit').send({}).expect(401);
    await app.httpRequest().get('/api/orders/00000000-0000-4000-8000-000000000001/schedule').expect(401);
    await app.httpRequest().post('/api/orders/00000000-0000-4000-8000-000000000001/schedule').send({}).expect(401);
    await app.httpRequest().delete('/api/orders/00000000-0000-4000-8000-000000000001/schedule').expect(401);
  });

  it('distinguishes no buyable stock from a stopped monitor', async () => {
    const response = await app.httpRequest().get('/monitoring.html').expect(200);
    assert(response.text.includes('监控中 · 无可买库存'));
    assert(response.text.includes('无可买库存'));
  });

  it('links active price alerts to quick order without requiring a saved order rule', async () => {
    const monitorPage = await app.httpRequest().get('/monitoring.html').expect(200);
    assert(monitorPage.text.includes('function alertOrderHref(alert)'));
    assert(monitorPage.text.includes('alert.monitorId ?? alert.id'));
    assert(monitorPage.text.includes('快速下单'));
    assert(monitorPage.text.includes('/order-confirm.html?'));

    const cookie = await loginCookie();
    const response = await app.httpRequest()
      .post('/api/orders/prepare')
      .set('Cookie', cookie)
      .send({ monitorId: 1, assetId: 71, priceMode: 'invalid', thresholdPrice: 1800 })
      .expect(400);
    assert.equal(response.body.status, 'invalid_request');
  });

  it('offers product quick order based on the monitored lowest price only', async () => {
    const products = await app.httpRequest().get('/products.html').expect(200);
    const confirm = await app.httpRequest().get('/order-confirm.html').expect(200);
    assert(products.text.includes('function quickOrderHref(asset, priceMode, maxPrice, listingId'));
    assert(products.text.includes('function renderAssetActions(asset)'));
    assert(products.text.includes('按最低可买价 ￥'));
    assert(products.text.includes("source: 'product'"));
    assert(products.text.includes('buyNowListingId'));
    assert.equal(products.text.includes('暂无最低可买价'), false);
    assert(confirm.text.includes('productOrder'));
    assert(confirm.text.includes("source: 'product'"));
    assert(confirm.text.includes('productMaxPrice'));
    assert(confirm.text.includes('productListingId'));
  });

  it('requires a CAPTCHA before sending an invitation code', async () => {
    const cookie = await loginCookie();
    const response = await app.httpRequest()
      .post('/api/orders/00000000-0000-4000-8000-000000000001/invite/send')
      .set('Cookie', cookie)
      .send({})
      .expect(400);
    assert.equal(response.body.status, 'captcha_required');
  });

  it('validates the SMS invitation code before binding', async () => {
    const cookie = await loginCookie();
    const response = await app.httpRequest()
      .post('/api/orders/00000000-0000-4000-8000-000000000001/invite/bind')
      .set('Cookie', cookie)
      .send({ tradeCode: 'bad-code' })
      .expect(400);
    assert.equal(response.body.status, 'invalid_invite_code');
  });

  it('requires explicit confirmation and a CAPTCHA before creating an order', async () => {
    const cookie = await loginCookie();
    const id = '00000000-0000-4000-8000-000000000001';
    await app.httpRequest()
      .post(`/api/orders/${id}/submit`)
      .set('Cookie', cookie)
      .send({ confirm: true })
      .expect(400);
    await app.httpRequest()
      .post(`/api/orders/${id}/submit`)
      .set('Cookie', cookie)
      .send({ captchaValidate: 'captcha-value', confirm: false })
      .expect(400);
  });

  it('serves a confirmation page that has no extra confirmation step', async () => {
    const response = await app.httpRequest().get('/order-confirm.html').expect(200);
    assert(response.text.includes('完成验证并创建订单'));
    assert(response.text.includes('id="submitOrder"'));
    assert.equal(response.text.includes('confirmOrder'), false);
    assert.equal(response.text.includes('我已核对商品、细类、挂牌、价格和下单账号'), false);
    assert(response.text.includes('id="scheduledAt"'));
    assert(response.text.includes('完成验证并预约'));
    assert(response.text.includes('预约仅保存在当前服务内存'));
    assert.equal(response.text.includes('pendingCaptchaAction'), false);
    assert.equal(response.text.includes('captchaInstance.verify()'), false);
    assert(response.text.includes('图形验证已通过，请点击对应操作按钮'));
    assert.equal(response.text.includes('window.confirm(`将用 '), false);
    assert(response.text.includes('id="doNotAutoOrder"'));
    assert(response.text.includes('不自动下单'));
    assert(response.text.includes('function maybeAutoSubmit()'));
    assert(response.text.includes('submitOrder({ automatic: true })'));
    assert(response.text.includes('autoSubmitArmed = false'));
    assert(response.text.includes('自动下单已停止'));
  });
});
