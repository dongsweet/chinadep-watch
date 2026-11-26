'use strict';

const { app } = require('egg-mock/bootstrap');

describe('target platform connection', () => {
  it('requires platform authentication before listing connections', async () => {
    await app.httpRequest().get('/api/connections').expect(401);
  });

  it('requires platform authentication before checking connection status', async () => {
    await app.httpRequest().post('/api/connections/check').expect(401);
  });

  it('requires platform authentication before deleting a connection', async () => {
    await app.httpRequest().delete('/api/connections/1').expect(401);
  });

  it('requires platform authentication before target login', async () => {
    await app.httpRequest()
      .post('/api/connections/login')
      .send({ mobile: '13800138000', password: 'not-used' })
      .expect(401);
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
