'use strict';

const { Controller } = require('egg');

function unauthorized(ctx) {
  ctx.status = 401;
  ctx.body = { success: false, message: '请先登录监控平台' };
}

class OrderController extends Controller {
  async prepare() {
    if (!this.ctx.session.platformUser) return unauthorized(this.ctx);
    const body = this.ctx.request.body || {};
    const ruleId = Number.parseInt(body.ruleId, 10);
    const monitorId = Number.parseInt(body.monitorId, 10);
    let source;
    if (Number.isInteger(ruleId) && ruleId > 0) {
      source = { ruleId };
    } else if (Number.isInteger(monitorId) && monitorId > 0) {
      source = {
        source: 'alert',
        monitorId,
        assetId: Number.parseInt(body.assetId, 10),
        targetGoodsName: typeof body.targetGoodsName === 'string' && body.targetGoodsName.trim()
          ? body.targetGoodsName.trim()
          : null,
        priceMode: body.priceMode,
        maxPrice: Number(body.maxPrice ?? body.thresholdPrice),
      };
      if (!Number.isInteger(source.assetId) || source.assetId < 1
        || (source.priceMode !== 'total' && source.priceMode !== 'unit')
        || !Number.isFinite(source.maxPrice) || source.maxPrice < 0) {
        this.ctx.status = 400;
        this.ctx.body = { success: false, status: 'invalid_request', message: '快速下单参数不完整或已失效' };
        return;
      }
    } else if (body.source === 'product') {
      source = {
        source: 'product',
        assetId: Number.parseInt(body.assetId, 10),
        targetGoodsName: typeof body.targetGoodsName === 'string' && body.targetGoodsName.trim()
          ? body.targetGoodsName.trim()
          : null,
        priceMode: body.priceMode,
        maxPrice: Number(body.maxPrice),
        listingId: Number.parseInt(body.listingId, 10),
      };
      if (!Number.isInteger(source.assetId) || source.assetId < 1
        || !Number.isInteger(source.listingId) || source.listingId < 1
        || (source.priceMode !== 'total' && source.priceMode !== 'unit')
        || !Number.isFinite(source.maxPrice) || source.maxPrice < 0) {
        this.ctx.status = 400;
        this.ctx.body = { success: false, status: 'invalid_request', message: '商品快速下单参数不完整或已失效' };
        return;
      }
    } else {
      this.ctx.status = 400;
      this.ctx.body = { success: false, status: 'invalid_request', message: '缺少下单规则或价格监控提醒信息' };
      return;
    }
    if (source.source === 'product') {
      source.listingId = Number.parseInt(body.listingId, 10);
      if (!Number.isInteger(source.listingId) || source.listingId < 1) {
        this.ctx.status = 400;
        this.ctx.body = { success: false, status: 'invalid_request', message: '商品快速下单缺少具体挂牌 ID' };
        return;
      }
    }
    const result = await this.ctx.service.orderExecution.prepare(source);
    this.ctx.status = result.httpStatus;
    this.ctx.body = result.body;
  }

  async sendInvite() {
    if (!this.ctx.session.platformUser) return unauthorized(this.ctx);
    const attemptId = this.validAttemptId();
    const validate = this.validCaptchaValidate();
    if (!attemptId || !validate) return;
    const result = await this.ctx.service.orderExecution.sendInvite(attemptId, validate);
    this.ctx.status = result.httpStatus;
    this.ctx.body = result.body;
  }

  async bindInvite() {
    if (!this.ctx.session.platformUser) return unauthorized(this.ctx);
    const attemptId = this.validAttemptId();
    if (!attemptId) return;
    const tradeCode = typeof this.ctx.request.body?.tradeCode === 'string'
      ? this.ctx.request.body.tradeCode.trim()
      : '';
    if (!/^\d{4,8}$/.test(tradeCode)) {
      this.ctx.status = 400;
      this.ctx.body = { success: false, status: 'invalid_invite_code', message: '请输入短信中的交易邀请码' };
      return;
    }
    const result = await this.ctx.service.orderExecution.bindInvite(attemptId, tradeCode);
    this.ctx.status = result.httpStatus;
    this.ctx.body = result.body;
  }

  async submit() {
    if (!this.ctx.session.platformUser) return unauthorized(this.ctx);
    const attemptId = this.validAttemptId();
    const validate = this.validCaptchaValidate();
    if (!attemptId || !validate) return;
    if (this.ctx.request.body?.confirm !== true) {
      this.ctx.status = 400;
      this.ctx.body = { success: false, status: 'confirmation_required', message: '必须明确确认后才能创建订单' };
      return;
    }
    const result = await this.ctx.service.orderExecution.submit(attemptId, validate);
    this.ctx.status = result.httpStatus;
    this.ctx.body = result.body;
  }

  async schedule() {
    if (!this.ctx.session.platformUser) return unauthorized(this.ctx);
    const attemptId = this.validAttemptId();
    const validate = this.validCaptchaValidate();
    if (!attemptId || !validate) return;
    const body = this.ctx.request.body || {};
    if (body.confirm !== true) {
      this.ctx.status = 400;
      this.ctx.body = { success: false, status: 'confirmation_required', message: '必须明确确认后才能预约下单' };
      return;
    }
    const scheduledAt = typeof body.scheduledAt === 'string' ? body.scheduledAt.trim() : '';
    const captchaValidUntil = typeof body.captchaValidUntil === 'string' ? body.captchaValidUntil.trim() : '';
    const result = await this.ctx.service.orderExecution.schedule(
      attemptId, validate, scheduledAt, captchaValidUntil);
    this.ctx.status = result.httpStatus;
    this.ctx.body = result.body;
  }

  async scheduleStatus() {
    if (!this.ctx.session.platformUser) return unauthorized(this.ctx);
    const attemptId = this.validAttemptId();
    if (!attemptId) return;
    const result = await this.ctx.service.orderExecution.scheduleStatus(attemptId);
    this.ctx.status = result.httpStatus;
    this.ctx.body = result.body;
  }

  async cancelSchedule() {
    if (!this.ctx.session.platformUser) return unauthorized(this.ctx);
    const attemptId = this.validAttemptId();
    if (!attemptId) return;
    const result = await this.ctx.service.orderExecution.cancelSchedule(attemptId);
    this.ctx.status = result.httpStatus;
    this.ctx.body = result.body;
  }

  validAttemptId() {
    const id = typeof this.ctx.params.id === 'string' ? this.ctx.params.id.trim() : '';
    if (!/^[0-9a-f-]{36}$/i.test(id)) {
      this.ctx.status = 400;
      this.ctx.body = { success: false, status: 'invalid_request', message: '待确认订单 ID 不正确' };
      return null;
    }
    return id;
  }

  validCaptchaValidate() {
    const validate = typeof this.ctx.request.body?.captchaValidate === 'string'
      ? this.ctx.request.body.captchaValidate.trim()
      : '';
    if (!validate || validate.length > 4096) {
      this.ctx.status = 400;
      this.ctx.body = { success: false, status: 'captcha_required', message: '请先完成图形验证' };
      return null;
    }
    return validate;
  }
}

module.exports = OrderController;
