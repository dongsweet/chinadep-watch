'use strict';

const assert = require('assert');
const ConnectionStoreService = require('../../../app/service/connection-store');

describe('service.connectionStore', () => {
  it('stores all required timestamps for an authenticated connection', async () => {
    const calls = [];
    const app = {
      config: { keys: 'test-key' },
      database: {
        all(sql, params, callback) { callback(null, []); },
        get(sql, params, callback) { callback(null, { id: 1 }); },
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
    assert.equal(calls[0].params.length, 12);
    assert.equal(calls[0].params[7], 'query');
    assert(calls[0].params[8]);
    assert(calls[0].params[9]);
    assert(calls[0].params[10]);
    assert.equal(calls[0].params[8], calls[0].params[9]);
    assert.equal(calls[0].params[9], calls[0].params[10]);
  });

  it('uses the submitted full mobile instead of a masked upstream mobile', async () => {
    const calls = [];
    const app = {
      config: { keys: 'test-key' },
      database: {
        all(sql, params, callback) { callback(null, []); },
        get(sql, params, callback) { callback(null, { id: 1 }); },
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

  it('applies roles selected while adding a new connection atomically', async () => {
    const calls = [];
    const app = {
      config: { keys: 'test-key' },
      database: {
        all(sql, params, callback) { callback(null, [{ id: 1, mobile: '13800138000', roles: 'query,order' }]); },
        get(sql, params, callback) { callback(null, { id: 2 }); },
        run(sql, params, callback) {
          calls.push({ sql, params });
          callback.call({ changes: 1, lastID: 2 }, null);
        },
      },
    };
    const service = new ConnectionStoreService({ app });
    const result = await service.saveAuthenticated({
      session: { mobile: '13900139000', token: 'target-token' },
      requestedRoles: [ 'order' ],
    });
    assert.deepStrictEqual(result.roles, [ 'order' ]);
    assert.equal(result.id, 2);
    assert(calls.some(call => call.sql === 'BEGIN IMMEDIATE'));
    assert(calls.some(call => /^UPDATE target_connections SET roles/.test(call.sql) && call.params[0] === 'query'));
    assert(calls.some(call => call.sql.includes('INSERT INTO target_connections') && call.params[7] === 'order'));
    assert(calls.some(call => call.sql === 'COMMIT'));
  });

  it('assigns a second new connection to the open order role', async () => {
    let insertedRoles = null;
    const app = {
      config: { keys: 'test-key' },
      database: {
        all(sql, params, callback) { callback(null, [{ id: 1, mobile: '13800138000', roles: 'query' }]); },
        get(sql, params, callback) { callback(null, { id: 2 }); },
        run(sql, params, callback) {
          insertedRoles = params[7];
          callback(null);
        },
      },
    };
    const service = new ConnectionStoreService({ app });
    await service.saveAuthenticated({
      session: { mobile: '13900139000', token: 'target-token' },
    });
    assert.equal(insertedRoles, 'order');
  });

  it('leaves a third new connection unassigned when both roles are occupied', async () => {
    let insertedRoles = null;
    const app = {
      config: { keys: 'test-key' },
      database: {
        all(sql, params, callback) {
          callback(null, [
            { id: 1, mobile: '13800138000', roles: 'query' },
            { id: 2, mobile: '13900139000', roles: 'order' },
          ]);
        },
        get(sql, params, callback) { callback(null, { id: 3 }); },
        run(sql, params, callback) { insertedRoles = params[7]; callback(null); },
      },
    };
    const service = new ConnectionStoreService({ app });
    await service.saveAuthenticated({ session: { mobile: '13700137000', token: 'target-token' } });
    assert.equal(insertedRoles, '');
  });

  it('keeps query and order roles mutually assigned by role', async () => {
    const calls = [];
    const app = {
      config: { keys: 'test-key' },
      database: {
        get(sql, params, callback) { callback(null, { id: params[0] }); },
        all(sql, params, callback) {
          callback(null, [
            { id: 1, roles: 'query,order' },
            { id: 2, roles: 'query' },
          ]);
        },
        run(sql, params, callback) {
          calls.push({ sql, params });
          callback.call({ changes: 1 }, null);
        },
      },
    };
    const service = new ConnectionStoreService({ app });
    const result = await service.setRoles(2, [ 'order' ]);
    assert.equal(result.httpStatus, 200);
    assert.deepStrictEqual(result.body.roles, [ 'order' ]);
    assert(calls.some(call => call.sql.startsWith('UPDATE target_connections') && call.params[0] === 'query' && call.params[2] === 1));
    assert(calls.some(call => call.sql.startsWith('UPDATE target_connections') && call.params[0] === 'order' && call.params[2] === 2));
  });

  it('logs out by clearing credentials while preserving roles and shared assets', async () => {
    const calls = [];
    const app = {
      config: { keys: 'test-key' },
      database: {
        get(sql, params, callback) { callback(null, { id: params[0], roles: 'query,order' }); },
        run(sql, params, callback) {
          calls.push({ sql, params });
          callback.call({ changes: 1 }, null);
        },
      },
    };
    const service = new ConnectionStoreService({ app });
    const result = await service.logout(7);
    assert.equal(result.httpStatus, 200);
    assert.equal(result.body.status, 'logged_out');
    assert.match(calls[0].sql, /token_ciphertext = ''/);
    assert.match(calls[0].sql, /target_session_version = target_session_version \+ 1/);
    assert.match(calls[0].sql, /status = 'logged_out'/);
    assert.equal(calls.some(call => /DELETE FROM target_assets/.test(call.sql)), false);
    assert.equal(calls.some(call => /DELETE FROM target_connections/.test(call.sql)), false);
  });

  it('deletes a connection without deleting shared assets', async () => {
    const calls = [];
    const app = {
      config: { keys: 'test-key' },
      database: {
        get(sql, params, callback) { callback(null, { id: params[0], mobile: '13900123412' }); },
        all(sql, params, callback) { callback(null, [{ id: 7 }]); },
        run(sql, params, callback) {
          calls.push({ sql, params });
          callback.call({ changes: 1 }, null);
        },
      },
    };
    const service = new ConnectionStoreService({ app });
    const result = await service.remove(2);
    assert.equal(result.body.deletedAssets, 0);
    assert.equal(result.body.preservedAssets, 1);
    assert.equal(calls.some(call => /DELETE FROM target_assets/.test(call.sql)), false);
    assert(calls.some(call => /DELETE FROM target_connections/.test(call.sql)));
  });

  it('notifies once when a connection first becomes expired', async () => {
    const changes = [1, 0];
    const notifications = [];
    const app = {
      config: { keys: 'test-key' },
      database: {
        get(sql, params, callback) { callback(null, { id: 7, roles: 'query' }); },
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
    assert.deepStrictEqual(notifications, [{ connectionId: 7, mobile: '13900123412' }]);
  });

  it('keeps the connection list order stable across logins, logouts and role changes', async () => {
    const sqls = [];
    const service = new ConnectionStoreService({
      app: {
        database: {
          all(sql, callback) {
            sqls.push(sql);
            callback(null, []);
          },
        },
      },
    });
    await service.list();
    assert(sqls[0].includes('ORDER BY id ASC'));
    assert.equal(sqls[0].includes('updated_at DESC'), false);
  });
});
