'use strict';

const assert = require('assert');
const { app } = require('egg-mock/bootstrap');

describe('target platform connection', () => {
  it('shows roles read-only on cards and exposes role changes only through editors', async () => {
    const response = await app.httpRequest().get('/accounts.html').expect(200);
    assert.equal(response.text.includes('connection-role'), false);
    assert(response.text.includes('connection-edit-roles'));
    assert(response.text.includes('id="roleEditModal"'));
    assert(response.text.includes('id="newAccountRoleQuery"'));
    assert(response.text.includes('id="newAccountRoleOrder"'));
  });

  it('hides new-account role selection for an existing connection relogin', async () => {
    const response = await app.httpRequest().get('/accounts.html').expect(200);
    assert(response.text.includes('id="newAccountRoleSection"'));
    assert(response.text.includes('id="existingAccountRoleSection"'));
    assert(response.text.includes('重新登录会沿用原角色'));
    assert(response.text.includes('openLoginModal(/\\*/.test(storedMobile)'));
  });

  it('requires platform authentication before listing connections', async () => {
    await app.httpRequest().get('/api/connections').expect(401);
  });

  it('requires platform authentication before checking connection status', async () => {
    await app.httpRequest().post('/api/connections/check').expect(401);
  });

  it('requires platform authentication before deleting a connection', async () => {
    await app.httpRequest().delete('/api/connections/1').expect(401);
  });

  it('requires platform authentication before changing connection roles', async () => {
    await app.httpRequest().put('/api/connections/1/roles').send({ roles: [ 'query' ] }).expect(401);
  });

  it('requires platform authentication before logging out a target connection', async () => {
    await app.httpRequest().post('/api/connections/1/logout').expect(401);
  });

  it('shows target logout separately from account deletion', async () => {
    const response = await app.httpRequest().get('/accounts.html').expect(200);
    assert(response.text.includes('connection-logout'));
    assert(response.text.includes('账号角色和共享商品会保留'));
    assert(response.text.includes('删除账号'));
  });

  it('rebuilds the CAPTCHA when reopening the login modal and opens a requested account', async () => {
    const response = await app.httpRequest().get('/accounts.html').expect(200);
    assert(response.text.includes('function resetCaptcha()'));
    assert(response.text.includes('captchaReady = false'));
    assert(response.text.includes('resetSmsForm(); resetCaptcha();'));
    assert(response.text.includes('function openRequestedConnection()'));
    assert(response.text.includes("new URLSearchParams(location.search).get('connectionId')"));
    assert(response.text.includes("history.replaceState({}, '', '/accounts.html')"));
  });

  it('requires platform authentication before target login and living-check callbacks', async () => {
    await app.httpRequest()
      .post('/api/connections/login')
      .send({ mobile: '13800138000', password: 'not-used' })
      .expect(401);
    await app.httpRequest()
      .post('/api/connections/living-check/complete')
      .send({ state: 'not-used', token: 'not-used' })
      .expect(401);
    await app.httpRequest().get('/api/connections/living-check/not-used').expect(401);
  });

  it('serves the dedicated living-check callback page', async () => {
    const response = await app.httpRequest().get('/living-check-callback.html').expect(200);
    assert(response.text.includes('/api/connections/living-check/complete'));
    assert(response.text.includes("get('state')"));
    assert(response.text.includes("get('token')"));
    assert(response.text.includes("history.replaceState({}, '', `${location.pathname}?state="));
    assert(response.text.includes('目标账号登录成功'));
  });

  it('rejects a missing or expired living-check callback state', async () => {
    const login = await app.httpRequest()
      .post('/api/auth/login')
      .send({ username: 'admin', password: 'admin123' })
      .expect(200);
    const response = await app.httpRequest()
      .post('/api/connections/living-check/complete')
      .set('Cookie', login.headers['set-cookie'])
      .send({ state: 'not-a-state', token: 'target-token' })
      .expect(410);
    assert.equal(response.body.status, 'callback_expired');
  });

  it('requires platform authentication before sending an SMS', async () => {
    await app.httpRequest()
      .post('/api/connections/sms/send')
      .send({ mobile: '13800138000', validate: 'not-used' })
      .expect(401);
  });

  it('requires platform authentication before SMS login', async () => {
    await app.httpRequest()
      .post('/api/connections/sms/login')
      .send({ mobile: '13800138000', code: '123456' })
      .expect(401);
  });

  it('requires platform authentication before listing assets', async () => {
    await app.httpRequest().get('/api/assets').expect(401);
  });

  it('requires platform authentication before syncing assets', async () => {
    await app.httpRequest().post('/api/assets/sync').send({}).expect(401);
  });

  it('requires platform authentication before listing sales', async () => {
    await app.httpRequest().get('/api/assets/1/sales').expect(401);
  });

  it('requires platform authentication before listing transactions', async () => {
    await app.httpRequest().get('/api/assets/1/transactions').expect(401);
  });

  it('requires platform authentication before listing monitors', async () => {
    await app.httpRequest().get('/api/monitors').expect(401);
  });

  it('requires platform authentication before creating monitors', async () => {
    await app.httpRequest().post('/api/monitors').send({ assetId: 1, thresholdPrice: 100 }).expect(401);
  });

  it('requires platform authentication before reading notification status', async () => {
    await app.httpRequest().get('/api/notifications/status').expect(401);
  });

  it('requires platform authentication before sending a test notification', async () => {
    await app.httpRequest().post('/api/notifications/test').send({}).expect(401);
  });
});
