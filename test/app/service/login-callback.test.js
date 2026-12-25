'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const sqlite3 = require('sqlite3').verbose();
const LoginCallbackService = require('../../../app/service/login-callback');

function createDatabase() {
  const file = path.join(os.tmpdir(), `chinadep-login-callback-${process.pid}-${Date.now()}-${Math.random()}.sqlite3`);
  const database = new sqlite3.Database(file);
  const run = (sql, params = [], callback) => database.run(sql, params, callback);
  const get = (sql, params, callback) => database.get(sql, params, callback);
  const runAsync = (sql, params = []) => new Promise((resolve, reject) => {
    run(sql, params, function(error) {
      if (error) return reject(error);
      resolve({ changes: this.changes });
    });
  });
  return {
    file,
    database,
    runAsync,
    app: { config: { keys: 'callback-test-key' }, database: { run, get } },
    async close() {
      await new Promise(resolve => database.close(resolve));
      for (const suffix of [ '', '-wal', '-shm' ]) {
        try { fs.unlinkSync(file + suffix); } catch (error) { /* already removed */ }
      }
    },
  };
}

async function createService() {
  const fixture = createDatabase();
  await fixture.runAsync(`CREATE TABLE login_callbacks (
    state TEXT PRIMARY KEY,
    context_ciphertext TEXT NOT NULL,
    status TEXT NOT NULL,
    connection_id INTEGER,
    message TEXT,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`);
  return { ...fixture, service: new LoginCallbackService({ app: fixture.app }) };
}

describe('service.loginCallback', () => {
  it('persists callback context across workers without storing the target token in plaintext', async () => {
    const fixture = await createService();
    try {
      const callback = await fixture.service.create({
        mobile: '13900123412',
        previousMobile: '13900****12',
        requestedRoles: [ 'query' ],
        sessionVersion: 4,
        deviceToken: 'device-token-secret',
      });
      assert.match(callback.state, /^[A-Za-z0-9_-]{20,}$/);
      assert.equal(callback.status, 'awaiting_verification');

      const raw = await new Promise((resolve, reject) => {
        fixture.database.get('SELECT * FROM login_callbacks WHERE state = ?', [ callback.state ],
          (error, row) => error ? reject(error) : resolve(row));
      });
      assert.equal(JSON.stringify(raw).includes('device-token-secret'), false);
      assert.equal(JSON.stringify(raw).includes('target-token'), false);

      const secondWorker = new LoginCallbackService({ app: fixture.app });
      const loaded = await secondWorker.get(callback.state);
      assert.equal(loaded.mobile, '13900123412');
      assert.equal(loaded.previousMobile, '13900****12');
      assert.equal(loaded.deviceToken, 'device-token-secret');
      assert.deepStrictEqual(loaded.requestedRoles, [ 'query' ]);
      assert.equal(loaded.sessionVersion, 4);
    } finally {
      await fixture.close();
    }
  });

  it('atomically claims a callback once and supports a safe authenticated result', async () => {
    const fixture = await createService();
    try {
      const callback = await fixture.service.create({ mobile: '13900123412', deviceToken: 'secret' });
      const [ first, second ] = await Promise.all([
        fixture.service.claim(callback.state),
        fixture.service.claim(callback.state),
      ]);
      assert.equal([ first, second ].filter(Boolean).length, 1);
      await fixture.service.finish(callback.state, {
        mobile: '13900123412',
        status: 'authenticated',
        connectionId: 8,
        message: '目标账号登录成功',
      });
      assert.deepStrictEqual(await fixture.service.publicResult(callback.state), {
        success: true,
        status: 'authenticated',
        mobile: '13900123412',
        message: '目标账号登录成功',
        connectionId: 8,
      });
      const loaded = await fixture.service.get(callback.state);
      assert.equal(loaded.deviceToken, undefined);
      assert.equal(loaded.previousMobile, undefined);
    } finally {
      await fixture.close();
    }
  });

  it('expires callback state after fifteen minutes and exposes no credentials', async () => {
    const fixture = await createService();
    try {
      const callback = await fixture.service.create({ mobile: '13900123412' });
      await fixture.runAsync('UPDATE login_callbacks SET expires_at = ? WHERE state = ?',
        [ new Date(Date.now() - 1).toISOString(), callback.state ]);
      assert.equal(await fixture.service.get(callback.state), null);
      assert.deepStrictEqual(await fixture.service.publicResult(callback.state), {
        success: false,
        status: 'not_found',
        message: '验证回调不存在或已过期，请回到监控平台账号页重新登录',
      });
    } finally {
      await fixture.close();
    }
  });
});
