'use strict';

const assert = require('assert');
const ConnectionStoreService = require('../../../app/service/connection-store');

describe('service.connectionStore', () => {
  it('stores all required timestamps for an authenticated connection', async () => {
    const calls = [];
    const app = {
      config: { keys: 'test-key' },
      database: {
        run(sql, params, callback) {
          calls.push({ sql, params });
          callback(null);
        },
      },
    };
    const service = new ConnectionStoreService({ app });
    const result = await service.saveAuthenticated({
      session: {
        mobile: '13800138000',
        token: 'target-token',
        userId: 42,
        nickName: 'demo',
        isVerified: true,
      },
    });

    assert.equal(result.status, 'authenticated');
    assert.equal(result.lastVerifiedAt, result.lastLoginAt);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].params.length, 11);
    assert(calls[0].params[7]);
    assert(calls[0].params[8]);
    assert(calls[0].params[9]);
    assert.equal(calls[0].params[7], calls[0].params[8]);
    assert.equal(calls[0].params[8], calls[0].params[9]);
  });

  it('uses the submitted full mobile instead of a masked upstream mobile', async () => {
    const calls = [];
    const app = {
      config: { keys: 'test-key' },
      database: {
        run(sql, params, callback) {
          calls.push({ sql, params });
          callback(null);
        },
      },
    };
    const service = new ConnectionStoreService({ app });
    const result = await service.saveAuthenticated({
      session: { mobile: '13990****12', token: 'target-token' },
      mobile: '13990123412',
    });

    assert.equal(result.mobile, '13990123412');
    assert.equal(calls[0].params[0], '13990123412');
  });

  it('notifies once when a connection first becomes expired', async () => {
    const changes = [1, 0];
    const notifications = [];
    const app = {
      config: { keys: 'test-key' },
      database: {
        run(sql, params, callback) {
          assert.match(sql, /status <> 'expired'/);
          callback.call({ changes: changes.shift() }, null);
        },
      },
    };
    const service = new ConnectionStoreService({ app });
    service.ctx = {
      logger: { warn() {} },
      service: {
        notification: {
          async notifyConnectionExpired(connection) {
            notifications.push(connection);
            return { ok: true, status: 'sent' };
          },
        },
      },
    };

    assert.deepStrictEqual(await service.markAuthExpired('13900123412'), { changed: true });
    assert.deepStrictEqual(await service.markAuthExpired('13900123412'), { changed: false });
    assert.deepStrictEqual(notifications, [{ mobile: '13900123412' }]);
  });
});
