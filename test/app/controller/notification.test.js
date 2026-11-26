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

describe('notification endpoints', () => {
  it('reports notification configuration without exposing secrets', async () => {
    const cookie = await loginCookie();
    const response = await app.httpRequest()
      .get('/api/notifications/status')
      .set('Cookie', cookie)
      .expect(200);
    assert.equal(response.body.success, true);
    assert.equal(response.body.notification.configured, false);
    assert.equal(Object.prototype.hasOwnProperty.call(response.body.notification, 'secret'), false);
  });

  it('rejects an oversized test notification before sending', async () => {
    const cookie = await loginCookie();
    await app.httpRequest()
      .post('/api/notifications/test')
      .set('Cookie', cookie)
      .send({ text: 'x'.repeat(501) })
      .expect(400);
  });

  it('reads and updates the notification prefix', async () => {
    const cookie = await loginCookie();
    const before = await app.httpRequest()
      .get('/api/settings/notification')
      .set('Cookie', cookie)
      .expect(200);
    assert.equal(typeof before.body.settings.prefix, 'string');

    const updated = await app.httpRequest()
      .put('/api/settings/notification')
      .set('Cookie', cookie)
      .send({ prefix: '【TEST】' })
      .expect(200);
    assert.equal(updated.body.settings.prefix, '【TEST】');

    const after = await app.httpRequest()
      .get('/api/settings/notification')
      .set('Cookie', cookie)
      .expect(200);
    assert.equal(after.body.settings.prefix, '【TEST】');
  });

  it('rejects notification prefixes containing line breaks', async () => {
    const cookie = await loginCookie();
    await app.httpRequest()
      .put('/api/settings/notification')
      .set('Cookie', cookie)
      .send({ prefix: 'bad\nvalue' })
      .expect(400);
  });
});
