'use strict';

const { Service } = require('egg');
const crypto = require('crypto');

const VALID_ROLES = new Set([ 'query', 'order' ]);

function maskMobile(mobile) {
  const value = String(mobile || '');
  return /^1[3-9]\d{9}$/.test(value) ? `${value.slice(0, 5)}****${value.slice(-2)}` : value;
}

function parseRoles(value) {
  return String(value || '').split(',').map(item => item.trim()).filter(item => VALID_ROLES.has(item));
}

function normalizeRoles(value) {
  if (!Array.isArray(value)) return [];
  return [ ...new Set(value.filter(item => VALID_ROLES.has(item))) ];
}

class ConnectionStoreService extends Service {
  queryOne(sql, params = []) {
    return new Promise((resolve, reject) => {
      this.app.database.get(sql, params, (error, row) => error ? reject(error) : resolve(row));
    });
  }

  queryAll(sql, params = []) {
    return new Promise((resolve, reject) => {
      this.app.database.all(sql, params, (error, rows) => error ? reject(error) : resolve(rows));
    });
  }

  run(sql, params = []) {
    return new Promise((resolve, reject) => {
      this.app.database.run(sql, params, function(error) {
        if (error) return reject(error);
        resolve({ changes: this.changes });
      });
    });
  }

  getKey() {
    return crypto.createHash('sha256').update(this.app.config.keys).digest();
  }

  encrypt(value) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', this.getKey(), iv);
    const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
    return [iv, cipher.getAuthTag(), encrypted].map(item => item.toString('base64')).join(':');
  }

  decrypt(value) {
    const [ivText, tagText, encryptedText] = String(value || '').split(':');
    if (!ivText || !tagText || !encryptedText) throw new Error('invalid encrypted value');
    const decipher = crypto.createDecipheriv('aes-256-gcm', this.getKey(), Buffer.from(ivText, 'base64'));
    decipher.setAuthTag(Buffer.from(tagText, 'base64'));
    return Buffer.concat([
      decipher.update(Buffer.from(encryptedText, 'base64')),
      decipher.final(),
    ]).toString('utf8');
  }

  async saveAuthenticated({ session, deviceToken, mobile, previousMobile, previousMobileInferred = false, requestedRoles, sessionVersion }) {
    const now = new Date().toISOString();
    const connectionMobile = mobile || session.mobile;
    const roleRows = await this.queryAll('SELECT id, mobile, roles FROM target_connections');
    const existingConnection = roleRows.find(row => row.mobile === connectionMobile);
    if (sessionVersion !== undefined && sessionVersion !== null) {
      const current = await this.queryOne('SELECT target_session_version FROM target_connections WHERE mobile = ?',
        [connectionMobile]);
      if (current && Number(current.target_session_version) !== Number(sessionVersion)) {
        throw new Error('connection session was logged out during login');
      }
    }
    const desiredRoles = normalizeRoles(requestedRoles || []);
    let assignment = existingConnection ? existingConnection.roles : 'query';
    if (!existingConnection && desiredRoles.length) {
      assignment = desiredRoles.join(',');
    } else if (!existingConnection) {
      const assigned = new Set(roleRows.flatMap(row => parseRoles(row.roles)));
      if (assigned.has('query') && !assigned.has('order')) assignment = 'order';
      else if (assigned.has('query') && assigned.has('order')) assignment = '';
    }
    const transferRoles = !existingConnection && desiredRoles.length > 0;
    let connectionId = existingConnection ? existingConnection.id : null;
    if (previousMobile && previousMobile !== connectionMobile) {
      const previous = previousMobileInferred
        ? await this.queryOne('SELECT id FROM target_connections WHERE id = ?', [previousMobile])
        : await this.queryOne('SELECT id FROM target_connections WHERE mobile = ?', [previousMobile]);
      const current = await this.queryOne('SELECT id FROM target_connections WHERE mobile = ?', [connectionMobile]);
      if (previous && !current) {
        await this.run('UPDATE target_connections SET mobile = ? WHERE id = ?', [connectionMobile, previous.id]);
        connectionId = previous.id;
      }
    }
    const params = [
      connectionMobile,
      this.encrypt(session.token),
      deviceToken ? this.encrypt(deviceToken) : null,
      session.userId || null,
      session.nickName || null,
      session.isVerified ? 1 : 0,
      'authenticated',
      assignment,
      now,
      now,
      now,
      now,
    ];
    if (transferRoles) await this.run('BEGIN IMMEDIATE');
    try {
      if (transferRoles) {
        for (const row of roleRows) {
          const remaining = parseRoles(row.roles).filter(role => !desiredRoles.includes(role));
          await this.run('UPDATE target_connections SET roles = ?, updated_at = ? WHERE id = ?',
            [remaining.join(','), now, row.id]);
        }
      }
      await new Promise((resolve, reject) => {
        this.app.database.run(`INSERT INTO target_connections
          (mobile, token_ciphertext, device_token_ciphertext, target_user_id, nick_name,
           is_verified, status, roles, last_login_at, last_verified_at, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(mobile) DO UPDATE SET token_ciphertext = excluded.token_ciphertext,
            device_token_ciphertext = excluded.device_token_ciphertext,
            target_user_id = excluded.target_user_id, nick_name = excluded.nick_name,
            is_verified = excluded.is_verified, status = excluded.status,
            last_login_at = excluded.last_login_at, last_verified_at = excluded.last_verified_at, last_error = NULL,
            updated_at = excluded.updated_at`, params, error => error ? reject(error) : resolve());
      });
      if (transferRoles) await this.run('COMMIT');
    } catch (error) {
      if (transferRoles) {
        try { await this.run('ROLLBACK'); } catch (rollbackError) { /* preserve the original connection-store error */ }
      }
      throw error;
    }
    const saved = await this.queryOne('SELECT id FROM target_connections WHERE mobile = ?', [connectionMobile]);
    return {
      id: saved ? saved.id : connectionId,
      mobile: connectionMobile,
      targetUserId: session.userId || null,
      nickName: session.nickName || null,
      isVerified: Boolean(session.isVerified),
      roles: parseRoles(assignment),
      canQuery: parseRoles(assignment).includes('query'),
      canOrder: parseRoles(assignment).includes('order'),
      status: 'authenticated',
      lastLoginAt: now,
      lastVerifiedAt: now,
    };
  }

  async list() {
    return new Promise((resolve, reject) => {
      this.app.database.all(`SELECT id, mobile, target_user_id AS targetUserId, nick_name AS nickName,
        is_verified AS isVerified, roles, target_session_version AS sessionVersion,
        CASE WHEN status = 'authenticated' AND last_error IS NOT NULL THEN 'error' ELSE status END AS status,
        last_login_at AS lastLoginAt,
        last_verified_at AS lastVerifiedAt, last_error AS lastError, updated_at AS updatedAt
        FROM target_connections ORDER BY updated_at DESC`, (error, rows) => {
        if (error) return reject(error);
        resolve(rows.map(row => {
          const roles = parseRoles(row.roles);
          return {
            ...row,
            mobile: maskMobile(row.mobile),
            roles,
            canQuery: roles.includes('query'),
            canOrder: roles.includes('order'),
            isVerified: Boolean(row.isVerified),
          };
        }));
      });
    });
  }

  async getLoginMobile(id) {
    return new Promise((resolve, reject) => {
      this.app.database.get('SELECT mobile FROM target_connections WHERE id = ?', [id], (error, row) => {
        if (error) return reject(error);
        resolve(row && row.mobile ? row.mobile : null);
      });
    });
  }

  async logout(id) {
    const connection = await this.queryOne(`SELECT id, roles FROM target_connections WHERE id = ?`, [id]);
    if (!connection) {
      return { httpStatus: 404, body: { success: false, status: 'not_found', message: '账号不存在' } };
    }
    const now = new Date().toISOString();
    await this.run(`UPDATE target_connections SET token_ciphertext = '', device_token_ciphertext = NULL,
      status = 'logged_out', target_session_version = target_session_version + 1,
      last_error = NULL, updated_at = ? WHERE id = ?`, [now, id]);
    return {
      httpStatus: 200,
      body: {
        success: true,
        status: 'logged_out',
        message: '账号已登出；账号角色和共享商品数据已保留',
        roles: parseRoles(connection.roles),
      },
    };
  }

  async remove(id) {
    const connection = await this.queryOne('SELECT id, mobile FROM target_connections WHERE id = ?', [id]);
    if (!connection) return { httpStatus: 404, body: { success: false, status: 'not_found', message: '账号不存在' } };
    const assets = await this.queryAll('SELECT id FROM target_assets WHERE target_connection_id = ?', [id]);
    await this.run('BEGIN IMMEDIATE');
    try {
      await this.run(`UPDATE order_rules SET enabled = 0, last_status = 'connection_deleted',
        updated_at = ? WHERE order_connection_id = ?`, [new Date().toISOString(), id]);
      await this.run('DELETE FROM target_connections WHERE id = ?', [id]);
      await this.run('COMMIT');
    } catch (error) {
      try { await this.run('ROLLBACK'); } catch (rollbackError) { /* preserve the original deletion error */ }
      throw error;
    }
    return {
      httpStatus: 200,
      body: {
        success: true,
        status: 'deleted',
        preservedAssets: assets.length,
        deletedAssets: 0,
        message: '账号已删除；共享商品目录和缓存已保留',
      },
    };
  }

  async listForVerification() {
    return new Promise((resolve, reject) => {
      this.app.database.all("SELECT mobile, status FROM target_connections WHERE status <> 'expired'", (error, rows) => error ? reject(error) : resolve(rows));
    });
  }

  async setRoles(id, roles) {
    const normalized = normalizeRoles(roles);
    if (!normalized.length) return { httpStatus: 400, body: { success: false, status: 'invalid_request', message: '至少选择一个账号角色' } };
    const connection = await this.queryOne('SELECT id FROM target_connections WHERE id = ?', [id]);
    if (!connection) return { httpStatus: 404, body: { success: false, status: 'not_found', message: '账号不存在' } };
    const rows = await this.queryAll('SELECT id, roles FROM target_connections');
    await this.run('BEGIN IMMEDIATE');
    try {
      for (const row of rows) {
        if (row.id === id) continue;
        const remaining = parseRoles(row.roles).filter(role => !normalized.includes(role));
        await this.run('UPDATE target_connections SET roles = ?, updated_at = ? WHERE id = ?',
          [remaining.join(','), new Date().toISOString(), row.id]);
      }
      await this.run('UPDATE target_connections SET roles = ?, updated_at = ? WHERE id = ?',
        [normalized.join(','), new Date().toISOString(), id]);
      await this.run('COMMIT');
    } catch (error) {
      try { await this.run('ROLLBACK'); } catch (rollbackError) { /* preserve the original role update error */ }
      throw error;
    }
    return { httpStatus: 200, body: { success: true, status: 'updated', id, roles: normalized } };
  }

  async getCredentialsForRole(role, preferredId = null) {
    if (!VALID_ROLES.has(role)) return null;
    const rows = await this.queryAll(`SELECT id, mobile, roles, token_ciphertext, device_token_ciphertext, status
      FROM target_connections WHERE status = 'authenticated' ORDER BY updated_at DESC`);
    const row = preferredId
      ? rows.find(candidate => candidate.id === Number(preferredId) && parseRoles(candidate.roles).includes(role))
      : rows.find(candidate => parseRoles(candidate.roles).includes(role));
    if (!row) return null;
    return {
      id: row.id,
      mobile: row.mobile,
      token: this.decrypt(row.token_ciphertext),
      deviceToken: row.device_token_ciphertext ? this.decrypt(row.device_token_ciphertext) : null,
    };
  }

  async getCredentials(mobile) {
    const row = await new Promise((resolve, reject) => {
      const query = mobile
        ? 'SELECT id, mobile, token_ciphertext, device_token_ciphertext, status FROM target_connections WHERE mobile = ?'
        : `SELECT id, mobile, token_ciphertext, device_token_ciphertext, status
          FROM target_connections WHERE status = 'authenticated' ORDER BY updated_at DESC LIMIT 1`;
      const params = mobile ? [mobile] : [];
      this.app.database.get(query, params, (error, result) => error ? reject(error) : resolve(result));
    });
    let credentialRow = row;
    if ((!credentialRow || credentialRow.status !== 'authenticated') && /\*/.test(String(mobile || ''))) {
      credentialRow = await new Promise((resolve, reject) => {
        this.app.database.all("SELECT id, mobile, token_ciphertext, device_token_ciphertext, status FROM target_connections WHERE status = 'authenticated' ORDER BY updated_at DESC", [], (error, rows) => {
          if (error) return reject(error);
          resolve(rows.find(candidate => maskMobile(candidate.mobile) === mobile) || null);
        });
      });
    }
    if (!credentialRow || credentialRow.status !== 'authenticated') return null;
    return {
      id: credentialRow.id,
      mobile: credentialRow.mobile,
      token: this.decrypt(credentialRow.token_ciphertext),
      deviceToken: credentialRow.device_token_ciphertext ? this.decrypt(credentialRow.device_token_ciphertext) : null,
    };
  }

  async markVerified(mobile, verifiedAt = new Date().toISOString()) {
    await new Promise((resolve, reject) => {
      this.app.database.run("UPDATE target_connections SET status = 'authenticated', last_verified_at = ?, last_error = NULL, updated_at = ? WHERE mobile = ?",
      [verifiedAt, verifiedAt, mobile], error => error ? reject(error) : resolve());
    });
  }

  async markAuthExpired(mobile, message = '目标平台登录已过期，请重新登录') {
    const updatedAt = new Date().toISOString();
    const result = await this.run("UPDATE target_connections SET status = 'expired', last_error = ?, updated_at = ? WHERE mobile = ? AND status <> 'expired'",
      [message, updatedAt, mobile]);
    if (result.changes && this.ctx && this.ctx.service && this.ctx.service.notification && this.ctx.service.notification.notifyConnectionExpired) {
      try {
        const connection = await this.queryOne('SELECT id, roles FROM target_connections WHERE mobile = ?', [mobile]);
        const notification = await this.ctx.service.notification.notifyConnectionExpired({
          connectionId: connection && connection.id,
          mobile,
        });
        if (notification && !notification.ok && this.ctx.logger && this.ctx.logger.warn) {
          this.ctx.logger.warn('[connection-health] expiration notification was not sent: %s', notification.message || notification.status || 'unknown error');
        }
      } catch (error) {
        if (this.ctx.logger && this.ctx.logger.warn) this.ctx.logger.warn('[connection-health] expiration notification failed: %s', error.message);
      }
    }
    return { changed: Boolean(result.changes) };
  }

  async markError(mobile, message) {
    const updatedAt = new Date().toISOString();
    await new Promise((resolve, reject) => {
      this.app.database.run('UPDATE target_connections SET last_error = ?, updated_at = ? WHERE mobile = ?',
        [message || '目标平台请求失败', updatedAt, mobile], error => error ? reject(error) : resolve());
    });
  }
}

module.exports = ConnectionStoreService;
