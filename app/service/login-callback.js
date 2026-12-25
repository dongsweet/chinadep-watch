'use strict';

const { Service } = require('egg');
const crypto = require('crypto');

const TTL_MS = 15 * 60 * 1000;

class LoginCallbackService extends Service {
  getKey() {
    return crypto.createHash('sha256').update(this.app.config.keys).digest();
  }

  encrypt(value) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', this.getKey(), iv);
    const encrypted = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
    return [ iv, cipher.getAuthTag(), encrypted ].map(item => item.toString('base64')).join(':');
  }

  decrypt(value) {
    const [ ivText, tagText, encryptedText ] = String(value || '').split(':');
    if (!ivText || !tagText || !encryptedText) throw new Error('invalid login callback context');
    const decipher = crypto.createDecipheriv('aes-256-gcm', this.getKey(), Buffer.from(ivText, 'base64'));
    decipher.setAuthTag(Buffer.from(tagText, 'base64'));
    const text = Buffer.concat([
      decipher.update(Buffer.from(encryptedText, 'base64')),
      decipher.final(),
    ]).toString('utf8');
    return JSON.parse(text);
  }

  run(sql, params = []) {
    return new Promise((resolve, reject) => {
      this.app.database.run(sql, params, function(error) {
        if (error) return reject(error);
        resolve({ changes: this.changes });
      });
    });
  }

  queryOne(sql, params = []) {
    return new Promise((resolve, reject) => {
      this.app.database.get(sql, params, (error, row) => error ? reject(error) : resolve(row));
    });
  }

  async cleanup(now = new Date().toISOString()) {
    await this.run('DELETE FROM login_callbacks WHERE expires_at <= ?', [ now ]);
  }

  async create(input) {
    const now = new Date().toISOString();
    const state = crypto.randomBytes(24).toString('base64url');
    const context = {
      mobile: input.mobile,
      previousMobile: input.previousMobile || null,
      previousMobileInferred: Boolean(input.previousMobileInferred),
      requestedRoles: Array.isArray(input.requestedRoles) ? input.requestedRoles : undefined,
      sessionVersion: input.sessionVersion,
      deviceToken: input.deviceToken || null,
    };
    await this.cleanup(now);
    await this.run(`INSERT INTO login_callbacks
      (state, context_ciphertext, status, message, expires_at, created_at, updated_at)
      VALUES (?, ?, 'awaiting_verification', ?, ?, ?, ?)`, [
      state,
      this.encrypt(context),
      '等待目标平台活体验证完成',
      new Date(Date.parse(now) + TTL_MS).toISOString(),
      now,
      now,
    ]);
    return { state, ...context, status: 'awaiting_verification' };
  }

  async get(state) {
    await this.cleanup();
    const row = await this.queryOne(`SELECT state, context_ciphertext AS contextCiphertext,
      status, connection_id AS connectionId, message, expires_at AS expiresAt,
      created_at AS createdAt, updated_at AS updatedAt
      FROM login_callbacks WHERE state = ?`, [ state ]);
    if (!row) return null;
    const { contextCiphertext, ...rest } = row;
    return { ...rest, ...this.decrypt(contextCiphertext) };
  }

  async remove(state) {
    await this.run('DELETE FROM login_callbacks WHERE state = ?', [ state ]);
  }

  async claim(state) {
    const now = new Date().toISOString();
    await this.cleanup(now);
    const result = await this.run(`UPDATE login_callbacks SET status = 'processing', updated_at = ?
      WHERE state = ? AND status = 'awaiting_verification' AND expires_at > ?`,
    [ now, state, now ]);
    if (!result.changes) return null;
    return this.get(state);
  }

  async update(state, changes) {
    const sets = [];
    const params = [];
    if (changes.status !== undefined) { sets.push('status = ?'); params.push(changes.status); }
    if (changes.connectionId !== undefined) { sets.push('connection_id = ?'); params.push(changes.connectionId); }
    if (changes.message !== undefined) { sets.push('message = ?'); params.push(changes.message); }
    if (!sets.length) return this.get(state);
    sets.push('updated_at = ?');
    params.push(new Date().toISOString(), state);
    await this.run(`UPDATE login_callbacks SET ${sets.join(', ')} WHERE state = ?`, params);
    return this.get(state);
  }

  async finish(state, changes) {
    const context = { mobile: changes.mobile };
    await this.run(`UPDATE login_callbacks SET context_ciphertext = ?, status = ?,
      connection_id = ?, message = ?, updated_at = ? WHERE state = ?`, [
      this.encrypt(context),
      changes.status,
      changes.connectionId || null,
      changes.message,
      new Date().toISOString(),
      state,
    ]);
    return this.publicResult(state);
  }

  async publicResult(state) {
    await this.cleanup();
    const row = await this.queryOne(`SELECT status, connection_id AS connectionId,
      message, expires_at AS expiresAt FROM login_callbacks WHERE state = ?`, [ state ]);
    if (!row) {
      return {
        success: false,
        status: 'not_found',
        message: '验证回调不存在或已过期，请回到监控平台账号页重新登录',
      };
    }
    const context = row.status === 'authenticated'
      ? await this.queryOne('SELECT context_ciphertext AS contextCiphertext FROM login_callbacks WHERE state = ?', [ state ])
      : null;
    const mobile = context ? this.decrypt(context.contextCiphertext).mobile : undefined;
    return {
      success: true,
      status: row.status,
      mobile: row.status === 'authenticated' ? mobile : undefined,
      message: row.message,
      connectionId: row.connectionId || null,
    };
  }
}

module.exports = LoginCallbackService;
module.exports.TTL_MS = TTL_MS;
