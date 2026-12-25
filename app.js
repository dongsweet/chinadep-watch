'use strict';

const sqlite3 = require('sqlite3').verbose();
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

for (const stream of [ process.stdout, process.stderr ]) {
  stream.on('error', error => {
    if (error.code === 'EPIPE') process.exit(1);
  });
}

function run(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.run(sql, params, function(error) {
      if (error) return reject(error);
      resolve({ lastID: this.lastID, changes: this.changes });
    });
  });
}

function all(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (error, rows) => error ? reject(error) : resolve(rows));
  });
}

async function backfillAssetVariants(database) {
  const assets = await all(database, 'SELECT id, name, raw_json AS rawJson FROM target_assets ORDER BY id');
  const now = new Date().toISOString();
  for (const asset of assets) {
    let raw = {};
    try { raw = JSON.parse(asset.rawJson || '{}'); } catch (error) { /* retain the asset name fallback */ }
    const names = Array.isArray(raw.goodsNames) ? raw.goodsNames : [ asset.name ];
    const normalized = [ ...new Set(names.map(name => String(name || '').trim()).filter(Boolean)) ];
    for (const targetGoodsName of normalized) {
      await run(database, `INSERT INTO asset_variants
        (asset_id, target_goods_name, first_seen_at, last_synced_at)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(asset_id, target_goods_name) DO NOTHING`,
      [ asset.id, targetGoodsName, now, now ]);
    }
  }
}

async function mergeDuplicateAssets(database) {
  const rows = await all(database, `SELECT a.id, a.target_asset_id AS targetAssetId,
      a.target_connection_id AS targetConnectionId,
      a.updated_at AS updatedAt,
      c.status AS connectionStatus,
      c.updated_at AS connectionUpdatedAt
      FROM target_assets a
      LEFT JOIN target_connections c ON c.id = a.target_connection_id
      ORDER BY CASE WHEN c.status = 'authenticated' THEN 0 ELSE 1 END,
        c.updated_at DESC, a.updated_at DESC, a.id DESC`);
  const groups = new Map();
  for (const row of rows) {
    if (!groups.has(row.targetAssetId)) groups.set(row.targetAssetId, []);
    groups.get(row.targetAssetId).push(row);
  }
  const duplicateGroups = [...groups.values()].filter(group => group.length > 1);
  if (!duplicateGroups.length) {
    await run(database, 'CREATE UNIQUE INDEX IF NOT EXISTS idx_target_assets_target_asset_id ON target_assets(target_asset_id)');
    return;
  }

  await run(database, 'BEGIN IMMEDIATE');
  try {
    const cacheTables = ['target_asset_sales_pages', 'target_asset_listing_pages', 'target_asset_transaction_pages'];
    for (const group of duplicateGroups) {
      const canonical = group[0];
      for (const duplicate of group.slice(1)) {
        await run(database, `DELETE FROM asset_monitors
          WHERE asset_id = ? AND EXISTS (SELECT 1 FROM asset_monitors WHERE asset_id = ?)`,
        [duplicate.id, canonical.id]);
        await run(database, 'UPDATE asset_monitors SET asset_id = ? WHERE asset_id = ?', [canonical.id, duplicate.id]);
        for (const table of cacheTables) {
          await run(database, `DELETE FROM ${table}
            WHERE asset_id = ? AND EXISTS (
              SELECT 1 FROM ${table} canonical_cache
              WHERE canonical_cache.asset_id = ?
                AND canonical_cache.page_count = ${table}.page_count
                AND canonical_cache.page_size = ${table}.page_size
            )`, [duplicate.id, canonical.id]);
          await run(database, `UPDATE ${table} SET asset_id = ? WHERE asset_id = ?`, [canonical.id, duplicate.id]);
        }
        await run(database, 'DELETE FROM target_assets WHERE id = ?', [duplicate.id]);
      }
    }
    await run(database, 'CREATE UNIQUE INDEX IF NOT EXISTS idx_target_assets_target_asset_id ON target_assets(target_asset_id)');
    await run(database, 'COMMIT');
  } catch (error) {
    try { await run(database, 'ROLLBACK'); } catch (rollbackError) { /* preserve the original migration error */ }
    throw error;
  }
}

function hashPassword(password, salt = crypto.randomBytes(16)) {
  const hash = crypto.scryptSync(password, salt, 64);
  return `${salt.toString('base64')}:${hash.toString('base64')}`;
}

module.exports = app => {
  app.beforeStart(async () => {
    fs.mkdirSync(path.dirname(app.config.sqlite.path), { recursive: true });
    const database = await new Promise((resolve, reject) => {
      const db = new sqlite3.Database(app.config.sqlite.path, error => error ? reject(error) : resolve(db));
    });

    await run(database, 'PRAGMA journal_mode = WAL');
    await run(database, `CREATE TABLE IF NOT EXISTS platform_users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      display_name TEXT NOT NULL,
      session_version INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`);
    await run(database, `CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`);
    await run(database, `CREATE TABLE IF NOT EXISTS target_connections (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      mobile TEXT NOT NULL UNIQUE,
      token_ciphertext TEXT NOT NULL,
      device_token_ciphertext TEXT,
      target_user_id INTEGER,
      nick_name TEXT,
      is_verified INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL,
      roles TEXT NOT NULL DEFAULT 'query',
      last_login_at TEXT,
      last_verified_at TEXT,
      target_session_version INTEGER NOT NULL DEFAULT 0,
      last_error TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`);
    await run(database, `CREATE TABLE IF NOT EXISTS target_assets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      target_connection_id INTEGER NOT NULL,
      target_asset_id INTEGER NOT NULL,
      name TEXT NOT NULL,
      issuer_name TEXT,
      issuer_id INTEGER,
      assets_type_id INTEGER,
      assets_type_name TEXT,
      assets_file_type_name TEXT,
      cover_url TEXT,
      issue_price REAL,
      max_price REAL,
      listed_count INTEGER,
      issue_count INTEGER,
      issue_time TEXT,
      trade_start_time TEXT,
      trade_end_time TEXT,
      trade_board INTEGER,
      show_status INTEGER,
      raw_json TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      note TEXT NOT NULL DEFAULT '',
      first_seen_at TEXT NOT NULL,
      last_synced_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(target_asset_id),
      UNIQUE(target_connection_id, target_asset_id)
    )`);
    await run(database, `CREATE TABLE IF NOT EXISTS target_asset_sales_pages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      asset_id INTEGER NOT NULL,
      page_count INTEGER NOT NULL,
      page_size INTEGER NOT NULL,
      total_count INTEGER NOT NULL DEFAULT 0,
      rows_json TEXT NOT NULL,
      fetched_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(asset_id, page_count, page_size)
    )`);
    await run(database, `CREATE TABLE IF NOT EXISTS target_asset_listing_pages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      asset_id INTEGER NOT NULL,
      page_count INTEGER NOT NULL,
      page_size INTEGER NOT NULL,
      total_count INTEGER NOT NULL DEFAULT 0,
      rows_json TEXT NOT NULL,
      fetched_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(asset_id, page_count, page_size)
    )`);
    await run(database, `CREATE TABLE IF NOT EXISTS target_asset_transaction_pages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      asset_id INTEGER NOT NULL,
      page_count INTEGER NOT NULL,
      page_size INTEGER NOT NULL,
      total_count INTEGER NOT NULL DEFAULT 0,
      rows_json TEXT NOT NULL,
      fetched_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(asset_id, page_count, page_size)
    )`);
    await run(database, `CREATE TABLE IF NOT EXISTS asset_monitors (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      asset_id INTEGER NOT NULL,
      target_goods_name TEXT,
      threshold_price REAL NOT NULL,
      price_mode TEXT NOT NULL DEFAULT 'total',
      interval_seconds INTEGER NOT NULL DEFAULT 5,
      enabled INTEGER NOT NULL DEFAULT 1,
      current_price REAL,
      last_checked_at TEXT,
      alert_active INTEGER NOT NULL DEFAULT 0,
      last_alert_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`);
    await run(database, `CREATE TABLE IF NOT EXISTS asset_variants (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      asset_id INTEGER NOT NULL,
      target_goods_name TEXT NOT NULL,
      first_seen_at TEXT NOT NULL,
      last_synced_at TEXT NOT NULL,
      UNIQUE(asset_id, target_goods_name)
    )`);
    await run(database, `CREATE TABLE IF NOT EXISTS market_snapshots (
      asset_id INTEGER PRIMARY KEY,
      fetched_at TEXT NOT NULL,
      total_listings INTEGER NOT NULL DEFAULT 0,
      pages INTEGER NOT NULL DEFAULT 0,
      listings_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`);
    await run(database, `CREATE TABLE IF NOT EXISTS order_rules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      asset_id INTEGER NOT NULL,
      target_goods_name TEXT,
      price_mode TEXT NOT NULL DEFAULT 'total',
      min_price REAL NOT NULL,
      max_price REAL NOT NULL,
      interval_seconds INTEGER NOT NULL DEFAULT 120,
      order_connection_id INTEGER,
      enabled INTEGER NOT NULL DEFAULT 1,
      dry_run INTEGER NOT NULL DEFAULT 1,
      daily_limit INTEGER NOT NULL DEFAULT 1,
      cooldown_seconds INTEGER NOT NULL DEFAULT 300,
      current_price REAL,
      last_checked_at TEXT,
      last_matched_at TEXT,
      last_listing_id INTEGER,
      last_status TEXT,
      last_fingerprint TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`);
    await run(database, 'CREATE UNIQUE INDEX IF NOT EXISTS order_rule_concrete_unique ON order_rules(asset_id, target_goods_name) WHERE target_goods_name IS NOT NULL');
    await run(database, 'CREATE UNIQUE INDEX IF NOT EXISTS order_rule_any_unique ON order_rules(asset_id) WHERE target_goods_name IS NULL');
    await run(database, `CREATE TABLE IF NOT EXISTS order_attempts (
      id TEXT PRIMARY KEY,
      rule_id INTEGER NOT NULL,
      order_connection_id INTEGER NOT NULL,
      asset_id INTEGER NOT NULL,
      target_goods_name TEXT,
      listing_id INTEGER NOT NULL,
      token_id TEXT,
      seller_name TEXT,
      total_price REAL NOT NULL,
      unit_price REAL,
      remaining_count INTEGER,
      price_mode TEXT NOT NULL,
      min_price REAL NOT NULL,
      max_price REAL NOT NULL,
      status TEXT NOT NULL,
      invite_bound INTEGER NOT NULL DEFAULT 0,
      target_order_id TEXT,
      pay_no TEXT,
      payment_url TEXT,
      error_code TEXT,
      error_message TEXT,
      expires_at TEXT NOT NULL,
      submitted_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`);
    await run(database, 'CREATE INDEX IF NOT EXISTS order_attempt_rule_status ON order_attempts(rule_id, status, created_at)');
    await run(database, `CREATE TABLE IF NOT EXISTS login_callbacks (
      state TEXT PRIMARY KEY,
      context_ciphertext TEXT NOT NULL,
      status TEXT NOT NULL,
      connection_id INTEGER,
      message TEXT,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`);
    await run(database, 'CREATE INDEX IF NOT EXISTS login_callback_expiry ON login_callbacks(expires_at)');
    await run(database, `CREATE TABLE IF NOT EXISTS order_rule_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      rule_id INTEGER NOT NULL,
      status TEXT NOT NULL,
      dry_run INTEGER NOT NULL DEFAULT 1,
      asset_id INTEGER,
      target_goods_name TEXT,
      listing_id INTEGER,
      token_id TEXT,
      price REAL,
      price_mode TEXT,
      fingerprint TEXT,
      message TEXT,
      created_at TEXT NOT NULL
    )`);
    await run(database, `CREATE TABLE IF NOT EXISTS monitor_check_locks (
      name TEXT PRIMARY KEY,
      locked_at TEXT NOT NULL
    )`);
    const userColumns = await new Promise((resolve, reject) => {
      database.all('PRAGMA table_info(platform_users)', (error, rows) => error ? reject(error) : resolve(rows));
    });
    if (!userColumns.some(column => column.name === 'session_version')) {
      await run(database, 'ALTER TABLE platform_users ADD COLUMN session_version INTEGER NOT NULL DEFAULT 0');
    }
    const connectionColumns = await new Promise((resolve, reject) => {
      database.all('PRAGMA table_info(target_connections)', (error, rows) => error ? reject(error) : resolve(rows));
    });
    if (!connectionColumns.some(column => column.name === 'last_verified_at')) {
      await run(database, 'ALTER TABLE target_connections ADD COLUMN last_verified_at TEXT');
    }
    if (!connectionColumns.some(column => column.name === 'roles')) {
      await run(database, "ALTER TABLE target_connections ADD COLUMN roles TEXT NOT NULL DEFAULT 'query'");
    }
    if (!connectionColumns.some(column => column.name === 'target_session_version')) {
      await run(database, 'ALTER TABLE target_connections ADD COLUMN target_session_version INTEGER NOT NULL DEFAULT 0');
    }
    let monitorColumns = await new Promise((resolve, reject) => {
      database.all('PRAGMA table_info(asset_monitors)', (error, rows) => error ? reject(error) : resolve(rows));
    });
    if (!monitorColumns.some(column => column.name === 'price_mode')) {
      await run(database, "ALTER TABLE asset_monitors ADD COLUMN price_mode TEXT NOT NULL DEFAULT 'total'");
    }
    if (!monitorColumns.some(column => column.name === 'interval_seconds')) {
      await run(database, 'ALTER TABLE asset_monitors ADD COLUMN interval_seconds INTEGER NOT NULL DEFAULT 5');
    }
    if (!monitorColumns.some(column => column.name === 'target_goods_name')) {
      await run(database, 'BEGIN IMMEDIATE');
      try {
        await run(database, `CREATE TABLE asset_monitors_variant_migration (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          asset_id INTEGER NOT NULL,
          target_goods_name TEXT,
          threshold_price REAL NOT NULL,
          price_mode TEXT NOT NULL DEFAULT 'total',
          interval_seconds INTEGER NOT NULL DEFAULT 5,
          enabled INTEGER NOT NULL DEFAULT 1,
          current_price REAL,
          last_checked_at TEXT,
          alert_active INTEGER NOT NULL DEFAULT 0,
          last_alert_at TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        )`);
        await run(database, `INSERT INTO asset_monitors_variant_migration
          (id, asset_id, target_goods_name, threshold_price, price_mode, interval_seconds,
           enabled, current_price, last_checked_at, alert_active, last_alert_at, created_at, updated_at)
          SELECT id, asset_id, NULL, threshold_price, price_mode, interval_seconds,
             enabled, current_price, last_checked_at, alert_active, last_alert_at, created_at, updated_at
          FROM asset_monitors`);
        await run(database, 'DROP TABLE asset_monitors');
        await run(database, 'ALTER TABLE asset_monitors_variant_migration RENAME TO asset_monitors');
        await run(database, 'CREATE UNIQUE INDEX monitor_concrete_unique ON asset_monitors(asset_id, target_goods_name) WHERE target_goods_name IS NOT NULL');
        await run(database, 'CREATE UNIQUE INDEX monitor_any_unique ON asset_monitors(asset_id) WHERE target_goods_name IS NULL');
        await run(database, 'COMMIT');
      } catch (error) {
        try { await run(database, 'ROLLBACK'); } catch (rollbackError) { /* preserve the original migration error */ }
        throw error;
      }
      monitorColumns = await new Promise((resolve, reject) => {
        database.all('PRAGMA table_info(asset_monitors)', (error, rows) => error ? reject(error) : resolve(rows));
      });
    }
    if (!monitorColumns.some(column => column.name === 'target_goods_name')) {
      throw new Error('asset_monitors migration did not add target_goods_name');
    }
    await run(database, 'CREATE UNIQUE INDEX IF NOT EXISTS monitor_concrete_unique ON asset_monitors(asset_id, target_goods_name) WHERE target_goods_name IS NOT NULL');
    await run(database, 'CREATE UNIQUE INDEX IF NOT EXISTS monitor_any_unique ON asset_monitors(asset_id) WHERE target_goods_name IS NULL');

    await mergeDuplicateAssets(database);
    await backfillAssetVariants(database);

    app.orderExecutionSchedules = new Map();

    const auth = app.config.platformAuth;
    const existing = await new Promise((resolve, reject) => {
      database.get('SELECT id FROM platform_users WHERE username = ?', [auth.username], (error, row) => error ? reject(error) : resolve(row));
    });
    if (!existing) {
      const now = new Date().toISOString();
      await run(database, `INSERT INTO platform_users
        (username, password_hash, display_name, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?)`, [auth.username, hashPassword(auth.password), auth.username, now, now]);
    }

    app.database = database;
  });
};

module.exports.run = run;
module.exports.hashPassword = hashPassword;
