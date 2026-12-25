'use strict';

const { Controller } = require('egg');
const { normalizeTargetGoodsName } = require('../lib/variant-scope');

function unauthorized(ctx) {
  ctx.status = 401;
  ctx.body = { success: false, message: '请先登录监控平台' };
}

function validPrice(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 999999999;
}

function validPriceMode(value) {
  return value === 'total' || value === 'unit';
}

function validIntervalSeconds(value) {
  return Number.isInteger(value) && value >= 5 && value <= 3600;
}

class MonitorController extends Controller {
  async list() {
    if (!this.ctx.session.platformUser) return unauthorized(this.ctx);
    this.ctx.body = { success: true, monitors: await this.ctx.service.monitor.list() };
  }

  async create() {
    if (!this.ctx.session.platformUser) return unauthorized(this.ctx);
    const body = this.ctx.request.body || {};
    const assetId = Number.parseInt(body.assetId, 10);
    const thresholdPrice = Number(body.thresholdPrice);
    const priceMode = body.priceMode === undefined ? 'total' : body.priceMode;
    const intervalSeconds = body.intervalSeconds === undefined ? 5 : Number(body.intervalSeconds);
    let targetGoodsName;
    try { targetGoodsName = normalizeTargetGoodsName(body.targetGoodsName); } catch (error) {
      this.ctx.status = 400;
      this.ctx.body = { success: false, status: 'invalid_variant', message: '细类名称过长' };
      return;
    }
    if (!Number.isInteger(assetId) || assetId < 1 || !validPrice(thresholdPrice) || !validPriceMode(priceMode) || !validIntervalSeconds(intervalSeconds)) {
      this.ctx.status = 400;
      this.ctx.body = { success: false, status: 'invalid_request', message: '请选择资产、监控方式，填写有效提醒价格和 5–3600 秒的检查间隔' };
      return;
    }
    const result = await this.ctx.service.monitor.create({ assetId, targetGoodsName, thresholdPrice, priceMode, intervalSeconds });
    this.ctx.status = result.httpStatus;
    this.ctx.body = result.body;
  }

  async update() {
    if (!this.ctx.session.platformUser) return unauthorized(this.ctx);
    const id = Number.parseInt(this.ctx.params.id, 10);
    const body = this.ctx.request.body || {};
    const thresholdPrice = body.thresholdPrice === undefined ? undefined : Number(body.thresholdPrice);
    const priceMode = body.priceMode === undefined ? undefined : body.priceMode;
    const intervalSeconds = body.intervalSeconds === undefined ? undefined : Number(body.intervalSeconds);
    let targetGoodsName;
    try {
      targetGoodsName = body.targetGoodsName === undefined ? undefined : normalizeTargetGoodsName(body.targetGoodsName);
    } catch (error) {
      this.ctx.status = 400;
      this.ctx.body = { success: false, status: 'invalid_variant', message: '细类名称过长' };
      return;
    }
    if (!Number.isInteger(id) || id < 1 || (thresholdPrice !== undefined && !validPrice(thresholdPrice)) || (priceMode !== undefined && !validPriceMode(priceMode)) || (intervalSeconds !== undefined && !validIntervalSeconds(intervalSeconds))) {
      this.ctx.status = 400;
      this.ctx.body = { success: false, status: 'invalid_request', message: '监控参数不正确' };
      return;
    }
    const result = await this.ctx.service.monitor.update(id, {
      enabled: typeof body.enabled === 'boolean' ? body.enabled : undefined,
      targetGoodsName,
      thresholdPrice,
      priceMode,
      intervalSeconds,
    });
    this.ctx.status = result.httpStatus;
    this.ctx.body = result.body;
  }

  async remove() {
    if (!this.ctx.session.platformUser) return unauthorized(this.ctx);
    const id = Number.parseInt(this.ctx.params.id, 10);
    if (!Number.isInteger(id) || id < 1) {
      this.ctx.status = 400;
      this.ctx.body = { success: false, status: 'invalid_request', message: '监控 ID 不正确' };
      return;
    }
    const result = await this.ctx.service.monitor.remove(id);
    this.ctx.status = result.httpStatus;
    this.ctx.body = result.body;
  }

  async status() {
    if (!this.ctx.session.platformUser) return unauthorized(this.ctx);
    const force = this.ctx.query.force === 'true' || this.ctx.query.force === '1';
    const result = force
      ? await this.ctx.service.monitor.check({ force: true })
      : await this.ctx.service.monitor.status();
    this.ctx.body = { success: true, status: force ? 'checked' : 'ok', ...result };
  }
}

module.exports = MonitorController;
