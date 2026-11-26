'use strict';

const { Service } = require('egg');
const crypto = require('crypto');

const DEFAULT_PREFIX = '【CHINADEP】';
const PREFIX_SETTING_KEY = 'notification.prefix';

function asString(value) {
  return typeof value === 'string' ? value.trim() : '';
}

class NotificationService extends Service {
  get notificationConfig() {
    return this.app.config.notification || {};
  }

  async readStoredPrefix() {
    if (!this.app.database) return null;
    try {
      return await new Promise((resolve, reject) => {
        this.app.database.get('SELECT value FROM app_settings WHERE key = ?', [PREFIX_SETTING_KEY], (error, row) => {
          if (error) return reject(error);
          resolve(row ? row.value : null);
        });
      });
    } catch (error) {
      if (this.app.logger && this.app.logger.warn) this.app.logger.warn('[notification] failed to read prefix setting: %s', error.message);
      return null;
    }
  }

  async getPrefix() {
    const storedPrefix = await this.readStoredPrefix();
    if (storedPrefix !== null) return asString(storedPrefix);
    const config = this.notificationConfig;
    return config.feishuPrefix === undefined ? DEFAULT_PREFIX : asString(config.feishuPrefix);
  }

  async status() {
    const config = this.notificationConfig;
    const webhookUrl = asString(config.feishuWebhookUrl);
    return {
      enabled: config.enabled !== false,
      configured: config.enabled !== false && Boolean(webhookUrl),
      provider: webhookUrl ? 'feishu_webhook' : null,
      signed: Boolean(asString(config.feishuSecret)),
      prefix: await this.getPrefix(),
    };
  }

  sign(timestamp, secret) {
    const stringToSign = `${timestamp}\n${secret}`;
    return crypto.createHmac('sha256', stringToSign).update('').digest('base64');
  }

  async sendText(text) {
    const config = this.notificationConfig;
    if (config.enabled === false) {
      return { ok: false, status: 'disabled', message: '飞书通知已停用' };
    }
    const webhookUrl = asString(config.feishuWebhookUrl);
    if (!webhookUrl) {
      return { ok: false, status: 'not_configured', message: '尚未配置飞书机器人 Webhook' };
    }
    const content = asString(text);
    if (!content) return { ok: false, status: 'invalid_request', message: '通知内容不能为空' };
    const prefix = await this.getPrefix();
    const message = prefix && !content.startsWith(prefix) ? `${prefix} ${content}` : content;
    const body = { msg_type: 'text', content: { text: message.slice(0, 4000) } };
    const secret = asString(config.feishuSecret);
    if (secret) {
      const timestamp = Math.floor(Date.now() / 1000).toString();
      body.timestamp = timestamp;
      body.sign = this.sign(timestamp, secret);
    }

    let response;
    try {
      response = await this.app.curl(webhookUrl, {
        method: 'POST',
        contentType: 'json',
        dataType: 'json',
        data: body,
        timeout: config.requestTimeout || 10000,
        followRedirect: false,
      });
    } catch (error) {
      if (this.app.logger && this.app.logger.warn) this.app.logger.warn('[notification] feishu request failed: %s', error.message);
      return { ok: false, status: 'upstream_unavailable', message: '飞书通知服务不可用' };
    }

    const payload = response && response.data ? response.data : {};
    if (!response || response.status !== 200) {
      return { ok: false, status: 'upstream_error', message: '飞书通知服务返回异常状态' };
    }
    if (Number(payload.code || payload.StatusCode || 0) !== 0) {
      return { ok: false, status: 'provider_rejected', message: payload.msg || payload.StatusMessage || '飞书机器人拒绝了通知' };
    }
    return { ok: true, status: 'sent' };
  }

  formatMonitorAlert({ assetName, priceMode, currentPrice, thresholdPrice }) {
    const modeLabel = priceMode === 'unit' ? '剩余资产单价' : '挂牌总价';
    return `价格提醒：${assetName || '未知商品'}\n当前最低${modeLabel} ￥${currentPrice}\n提醒线 ￥${thresholdPrice}`;
  }

  async notifyMonitorAlert(alert) {
    return this.sendText(this.formatMonitorAlert(alert));
  }

  formatConnectionExpired({ mobile }) {
    const value = String(mobile || '未知账号');
    const maskedMobile = /^1[3-9]\d{9}$/.test(value) ? `${value.slice(0, 5)}****${value.slice(-2)}` : value;
    return `登录失效提醒：监控平台账号 ${maskedMobile} 的登录状态已失效，请打开“平台登录”重新验证。`;
  }

  async notifyConnectionExpired(connection) {
    return this.sendText(this.formatConnectionExpired(connection));
  }
}

module.exports = NotificationService;
