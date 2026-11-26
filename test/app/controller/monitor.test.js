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

describe('monitor configuration', () => {
  it('validates interval range and monitoring mode', async () => {
    const cookie = await loginCookie();
    const invalidInterval = await app.httpRequest()
      .post('/api/monitors')
      .set('Cookie', cookie)
      .send({ assetId: 1, thresholdPrice: 100, intervalSeconds: 59, priceMode: 'total' })
      .expect(400);
    assert.equal(invalidInterval.body.status, 'invalid_request');

    await app.httpRequest()
      .post('/api/monitors')
      .set('Cookie', cookie)
      .send({ assetId: 1, thresholdPrice: 100, intervalSeconds: 3601, priceMode: 'total' })
      .expect(400);

    await app.httpRequest()
      .post('/api/monitors')
      .set('Cookie', cookie)
      .send({ assetId: 1, thresholdPrice: 100, intervalSeconds: 60, priceMode: 'invalid' })
      .expect(400);

    const status = await app.httpRequest()
      .get('/api/monitors/status')
      .set('Cookie', cookie)
      .expect(200);
    assert.equal(status.body.status, 'ok');
  });
});
