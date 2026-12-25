'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const sqlite3 = require('sqlite3').verbose();
const bootstrap = require('../../app');

describe('database migration', () => {
  it('upgrades the legacy monitor and connection tables without losing monitor rows', async () => {
    const file = path.join(os.tmpdir(), `chinadep-migration-${process.pid}-${Date.now()}.sqlite3`);
    const db = new sqlite3.Database(file);
    const run = sql => new Promise((resolve, reject) => db.run(sql, error => error ? reject(error) : resolve()));
    await run(`CREATE TABLE platform_users (
      id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL, display_name TEXT NOT NULL,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`);
    await run(`CREATE TABLE target_connections (
      id INTEGER PRIMARY KEY AUTOINCREMENT, mobile TEXT NOT NULL UNIQUE,
      token_ciphertext TEXT NOT NULL, device_token_ciphertext TEXT,
      target_user_id INTEGER, nick_name TEXT, is_verified INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL, last_login_at TEXT, last_verified_at TEXT, last_error TEXT,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`);
    await run(`CREATE TABLE target_assets (
      id INTEGER PRIMARY KEY AUTOINCREMENT, target_connection_id INTEGER NOT NULL,
      target_asset_id INTEGER NOT NULL, name TEXT NOT NULL, issuer_name TEXT,
      issuer_id INTEGER, assets_type_id INTEGER, assets_type_name TEXT,
      assets_file_type_name TEXT, cover_url TEXT, issue_price REAL, max_price REAL,
      listed_count INTEGER, issue_count INTEGER, issue_time TEXT, trade_start_time TEXT,
      trade_end_time TEXT, trade_board INTEGER, show_status INTEGER, raw_json TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1, note TEXT NOT NULL DEFAULT '',
      first_seen_at TEXT NOT NULL, last_synced_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      UNIQUE(target_asset_id), UNIQUE(target_connection_id, target_asset_id))`);
    await run(`CREATE TABLE asset_monitors (
      id INTEGER PRIMARY KEY AUTOINCREMENT, asset_id INTEGER NOT NULL UNIQUE,
      threshold_price REAL NOT NULL, price_mode TEXT NOT NULL DEFAULT 'total',
      interval_seconds INTEGER NOT NULL DEFAULT 120, enabled INTEGER NOT NULL DEFAULT 1,
      current_price REAL, last_checked_at TEXT, alert_active INTEGER NOT NULL DEFAULT 0,
      last_alert_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`);
    await run("INSERT INTO target_connections (id,mobile,token_ciphertext,status,created_at,updated_at) VALUES (1,'13800138000','encrypted','authenticated','now','now')");
    await run(`INSERT INTO target_assets
      (id,target_connection_id,target_asset_id,name,raw_json,first_seen_at,last_synced_at,updated_at)
      VALUES (1,1,71,'丙午','{"goodsNames":["骏曜星藏","骏泽云藏","骏逸福藏"]}','now','now','now')`);
    await run("INSERT INTO asset_monitors (id,asset_id,threshold_price,created_at,updated_at) VALUES (5,1,199,'now','now')");
    await new Promise((resolve, reject) => db.close(error => error ? reject(error) : resolve()));

    let start;
    const fake = {
      config: {
        sqlite: { path: file },
        keys: 'migration-test-key',
        platformAuth: { username: 'migration-admin', password: 'migration-password' },
      },
      beforeStart(fn) { start = fn; },
    };
    bootstrap(fake);
    await start();
    try {
      const columns = await new Promise((resolve, reject) => {
        fake.database.all("SELECT name FROM pragma_table_info('asset_monitors')",
          (error, rows) => error ? reject(error) : resolve(rows.map(row => row.name)));
      });
      const monitor = await new Promise((resolve, reject) => {
        fake.database.get('SELECT id, asset_id AS assetId, target_goods_name AS targetGoodsName FROM asset_monitors WHERE id = 5',
          (error, row) => error ? reject(error) : resolve(row));
      });
      const connectionColumns = await new Promise((resolve, reject) => {
        fake.database.all("SELECT name FROM pragma_table_info('target_connections')",
          (error, rows) => error ? reject(error) : resolve(rows.map(row => row.name)));
      });
      const variants = await new Promise((resolve, reject) => {
        fake.database.all('SELECT target_goods_name AS targetGoodsName FROM asset_variants ORDER BY target_goods_name',
          (error, rows) => error ? reject(error) : resolve(rows));
      });
      const financialTables = await new Promise((resolve, reject) => {
        fake.database.all(`SELECT name FROM sqlite_master WHERE type='table'
          AND name IN ('market_snapshots','order_attempts','login_callbacks') ORDER BY name`,
        (error, rows) => error ? reject(error) : resolve(rows));
      });
      const attemptColumns = await new Promise((resolve, reject) => {
        fake.database.all("SELECT name FROM pragma_table_info('order_attempts')",
          (error, rows) => error ? reject(error) : resolve(rows.map(row => row.name)));
      });
      assert(columns.includes('target_goods_name'));
      assert.deepStrictEqual(monitor, { id: 5, assetId: 1, targetGoodsName: null });
      assert(connectionColumns.includes('roles'));
      assert.deepStrictEqual(new Set(variants.map(row => row.targetGoodsName)), new Set([ '骏曜星藏', '骏泽云藏', '骏逸福藏' ]));
      assert.deepStrictEqual(financialTables.map(row => row.name), [ 'login_callbacks', 'market_snapshots', 'order_attempts' ]);
      assert.equal(attemptColumns.includes('scheduled_at'), false);
      assert.equal(attemptColumns.includes('captcha_valid_until'), false);
      assert(fake.orderExecutionSchedules instanceof Map);
    } finally {
      await new Promise(resolve => fake.database.close(resolve));
      for (const suffix of [ '', '-wal', '-shm' ]) {
        try { fs.unlinkSync(file + suffix); } catch (error) { /* already removed */ }
      }
    }
  });
});
