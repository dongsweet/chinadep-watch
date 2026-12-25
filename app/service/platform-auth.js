'use strict';

const { Service } = require('egg');
const crypto = require('crypto');

function hashPassword(password, salt = crypto.randomBytes(16)) {
  const hash = crypto.scryptSync(password, salt, 64);
  return `${salt.toString('base64')}:${hash.toString('base64')}`;
}

function verifyPassword(password, encoded) {
  const [saltText, hashText] = String(encoded).split(':');
  if (!saltText || !hashText) return false;
  const salt = Buffer.from(saltText, 'base64');
  const expected = Buffer.from(hashText, 'base64');
  const actual = crypto.scryptSync(password, salt, expected.length);
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

class PlatformAuthService extends Service {
  async findUser(username, password) {
    const user = await new Promise((resolve, reject) => {
      this.app.database.get('SELECT id, username, password_hash, display_name, session_version FROM platform_users WHERE username = ?', [username], (error, row) => error ? reject(error) : resolve(row));
    });
    if (!user || !verifyPassword(password, user.password_hash)) return null;
    return {
      id: user.id,
      username: user.username,
      displayName: user.display_name,
      sessionVersion: user.session_version,
    };
  }

  async changePassword(userId, currentPassword, newPassword) {
    const user = await new Promise((resolve, reject) => {
      this.app.database.get('SELECT id, password_hash FROM platform_users WHERE id = ?', [userId],
        (error, row) => error ? reject(error) : resolve(row));
    });
    if (!user) return { httpStatus: 404, body: { success: false, status: 'not_found', message: '控制台账号不存在' } };
    if (!verifyPassword(currentPassword, user.password_hash)) {
      return { httpStatus: 400, body: { success: false, status: 'invalid_current_password', message: '当前密码不正确' } };
    }
    if (verifyPassword(newPassword, user.password_hash)) {
      return { httpStatus: 400, body: { success: false, status: 'password_unchanged', message: '新密码不能与当前密码相同' } };
    }
    const now = new Date().toISOString();
    await new Promise((resolve, reject) => {
      this.app.database.run(`UPDATE platform_users SET password_hash = ?, session_version = session_version + 1,
        updated_at = ? WHERE id = ?`, [hashPassword(newPassword), now, userId],
      error => error ? reject(error) : resolve());
    });
    return { httpStatus: 200, body: { success: true, status: 'password_changed', message: '密码已修改，请重新登录' } };
  }
}

module.exports = PlatformAuthService;
