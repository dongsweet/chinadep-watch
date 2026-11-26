'use strict';

const sqlite3 = require('sqlite3').verbose();
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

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
      last_login_at TEXT,
      last_verified_at TEXT,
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
      asset_id INTEGER NOT NULL UNIQUE,
      threshold_price REAL NOT NULL,
      price_mode TEXT NOT NULL DEFAULT 'total',
      interval_seconds INTEGER NOT NULL DEFAULT 120,
      enabled INTEGER NOT NULL DEFAULT 1,
      current_price REAL,
      last_checked_at TEXT,
      alert_active INTEGER NOT NULL DEFAULT 0,
      last_alert_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`);
    await run(database, `CREATE TABLE IF NOT EXISTS monitor_check_locks (
      name TEXT PRIMARY KEY,
      locked_at TEXT NOT NULL
    )`);
    const connectionColumns = await new Promise((resolve, reject) => {
      database.all('PRAGMA table_info(target_connections)', (error, rows) => error ? reject(error) : resolve(rows));
    });
    if (!connectionColumns.some(column => column.name === 'last_verified_at')) {
      await run(database, 'ALTER TABLE target_connections ADD COLUMN last_verified_at TEXT');
    }
    const monitorColumns = await new Promise((resolve, reject) => {
      database.all('PRAGMA table_info(asset_monitors)', (error, rows) => error ? reject(error) : resolve(rows));
    });
    if (!monitorColumns.some(column => column.name === 'price_mode')) {
      await run(database, "ALTER TABLE asset_monitors ADD COLUMN price_mode TEXT NOT NULL DEFAULT 'total'");
    }
    if (!monitorColumns.some(column => column.name === 'interval_seconds')) {
      await run(database, 'ALTER TABLE asset_monitors ADD COLUMN interval_seconds INTEGER NOT NULL DEFAULT 120');
    }

    await mergeDuplicateAssets(database);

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
