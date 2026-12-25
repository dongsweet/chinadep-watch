'use strict';

const assert = require('assert');
const { app } = require('egg-mock/bootstrap');

describe('platform authentication', () => {
  it('logs in with the seeded platform account', async () => {
    const response = await app.httpRequest()
      .post('/api/auth/login')
      .send({ username: 'admin', password: 'admin123' })
      .expect(200);

    assert.equal(response.body.success, true);
    assert.equal(response.body.user.username, 'admin');
    assert(response.headers['set-cookie']);
  });

  it('rejects invalid credentials', async () => {
    const response = await app.httpRequest()
      .post('/api/auth/login')
      .send({ username: 'admin', password: 'wrong-password' })
      .expect(401);

    assert.deepStrictEqual(response.body, {
      success: false,
      message: '用户名或密码错误',
    });
  });

  it('rejects a wrong current password without changing the password', async () => {
    const login = await app.httpRequest()
      .post('/api/auth/login')
      .send({ username: 'admin', password: 'admin123' })
      .expect(200);
    const response = await app.httpRequest()
      .put('/api/auth/password')
      .set('Cookie', login.headers['set-cookie'])
      .send({ currentPassword: 'wrong-password', newPassword: 'changed-password' })
      .expect(400);
    assert.equal(response.body.status, 'invalid_current_password');
    await app.httpRequest()
      .post('/api/auth/login')
      .send({ username: 'admin', password: 'admin123' })
      .expect(200);
  });

  it('changes the password and invalidates every existing session', async () => {
    const first = await app.httpRequest()
      .post('/api/auth/login')
      .send({ username: 'admin', password: 'admin123' })
      .expect(200);
    const second = await app.httpRequest()
      .post('/api/auth/login')
      .send({ username: 'admin', password: 'admin123' })
      .expect(200);
    await app.httpRequest()
      .put('/api/auth/password')
      .set('Cookie', first.headers['set-cookie'])
      .send({ currentPassword: 'admin123', newPassword: 'new-admin-password' })
      .expect(200);
    await app.httpRequest().get('/api/auth/me').set('Cookie', first.headers['set-cookie']).expect(401);
    await app.httpRequest().get('/api/auth/me').set('Cookie', second.headers['set-cookie']).expect(401);
    const restoredSession = await app.httpRequest()
      .post('/api/auth/login')
      .send({ username: 'admin', password: 'new-admin-password' })
      .expect(200);
    await app.httpRequest()
      .put('/api/auth/password')
      .set('Cookie', restoredSession.headers['set-cookie'])
      .send({ currentPassword: 'new-admin-password', newPassword: 'admin123' })
      .expect(200);
  });
});
