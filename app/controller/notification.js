'use strict';

const { Controller } = require('egg');

class NotificationController extends Controller {
  unauthorized() {
    this.ctx.status = 401;
    this.ctx.body = { success: false, message: '未登录' };
  }

  async status() {
    if (!this.ctx.session.platformUser) return this.unauthorized();
    this.ctx.body = { success: true, notification: await this.ctx.service.notification.status() };
  }

  async test() {
    if (!this.ctx.session.platformUser) return this.unauthorized();
    const body = this.ctx.request.body || {};
    const text = typeof body.text === 'string' && body.text.trim() ? body.text.trim() : 'Chinadep Watch 测试通知';
    if (text.length > 500) {
      this.ctx.status = 400;
      this.ctx.body = { success: false, status: 'invalid_request', message: '通知内容不能超过 500 个字符' };
      return;
    }
    const result = await this.ctx.service.notification.sendText(text);
    this.ctx.status = result.ok ? 200 : (result.status === 'not_configured' || result.status === 'disabled' ? 503 : 502);
    this.ctx.body = { success: result.ok, ...result };
  }
}

module.exports = NotificationController;
