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

class OrderRuleController extends Controller {
  parse(body, partial = false) {
    const result = {};
    if (body.assetId !== undefined || !partial) {
      const assetId = Number.parseInt(body.assetId, 10);
      if (!Number.isInteger(assetId) || assetId < 1) throw new Error('资产 ID 不正确');
      result.assetId = assetId;
    }
    if (body.targetGoodsName !== undefined || !partial) {
      result.targetGoodsName = normalizeTargetGoodsName(body.targetGoodsName);
    }
    if (body.priceMode !== undefined || !partial) {
      const priceMode = body.priceMode === undefined ? 'total' : body.priceMode;
      if (priceMode !== 'total' && priceMode !== 'unit') throw new Error('价格模式不正确');
      result.priceMode = priceMode;
    }
    if (body.minPrice !== undefined || !partial) {
      const minPrice = Number(body.minPrice);
      if (!validPrice(minPrice)) throw new Error('价格下限不正确');
      result.minPrice = minPrice;
    }
    if (body.maxPrice !== undefined || !partial) {
      const maxPrice = Number(body.maxPrice);
      if (!validPrice(maxPrice)) throw new Error('价格上限不正确');
      result.maxPrice = maxPrice;
    }
    if (result.minPrice !== undefined && result.maxPrice !== undefined && result.minPrice > result.maxPrice) {
      throw new Error('价格下限不能高于价格上限');
    }
    if (body.orderConnectionId !== undefined) {
      if (body.orderConnectionId === null || body.orderConnectionId === '') result.orderConnectionId = null;
      else {
        const id = Number.parseInt(body.orderConnectionId, 10);
        if (!Number.isInteger(id) || id < 1) throw new Error('下单账号 ID 不正确');
        result.orderConnectionId = id;
      }
    } else if (!partial) result.orderConnectionId = null;
    if (body.enabled !== undefined || !partial) result.enabled = body.enabled === undefined ? true : Boolean(body.enabled);
    if (body.dryRun !== undefined || !partial) result.dryRun = body.dryRun === undefined ? true : Boolean(body.dryRun);
    if (body.dailyLimit !== undefined || !partial) {
      const dailyLimit = body.dailyLimit === undefined ? 1 : Number(body.dailyLimit);
      if (!Number.isInteger(dailyLimit) || dailyLimit < 1 || dailyLimit > 50) throw new Error('每日上限必须为 1–50');
      result.dailyLimit = dailyLimit;
    }
    if (body.cooldownSeconds !== undefined || !partial) {
      const cooldownSeconds = body.cooldownSeconds === undefined ? 300 : Number(body.cooldownSeconds);
      if (!Number.isInteger(cooldownSeconds) || cooldownSeconds < 0 || cooldownSeconds > 86400) throw new Error('冷却时间不正确');
      result.cooldownSeconds = cooldownSeconds;
    }
    return result;
  }

  invalid(error) {
    this.ctx.status = 400;
    this.ctx.body = { success: false, status: 'invalid_request', message: error.message };
  }

  async list() {
    if (!this.ctx.session.platformUser) return unauthorized(this.ctx);
    this.ctx.body = { success: true, ...(await this.ctx.service.orderRule.status()) };
  }

  async create() {
    if (!this.ctx.session.platformUser) return unauthorized(this.ctx);
    let input;
    try { input = this.parse(this.ctx.request.body || {}); } catch (error) { return this.invalid(error); }
    const result = await this.ctx.service.orderRule.create(input);
    this.ctx.status = result.httpStatus;
    this.ctx.body = result.body;
  }

  async update() {
    if (!this.ctx.session.platformUser) return unauthorized(this.ctx);
    const id = Number.parseInt(this.ctx.params.id, 10);
    if (!Number.isInteger(id) || id < 1) return this.invalid(new Error('规则 ID 不正确'));
    let changes;
    try { changes = this.parse(this.ctx.request.body || {}, true); } catch (error) { return this.invalid(error); }
    if (changes.minPrice !== undefined || changes.maxPrice !== undefined) {
      const current = (await this.ctx.service.orderRule.list()).find(rule => rule.id === id);
      if (!current) {
        this.ctx.status = 404;
        this.ctx.body = { success: false, status: 'not_found', message: '下单规则不存在' };
        return;
      }
      if ((changes.minPrice ?? current.minPrice) > (changes.maxPrice ?? current.maxPrice)) {
        return this.invalid(new Error('价格下限不能高于价格上限'));
      }
    }
    const result = await this.ctx.service.orderRule.update(id, changes);
    this.ctx.status = result.httpStatus;
    this.ctx.body = result.body;
  }

  async remove() {
    if (!this.ctx.session.platformUser) return unauthorized(this.ctx);
    const id = Number.parseInt(this.ctx.params.id, 10);
    if (!Number.isInteger(id) || id < 1) return this.invalid(new Error('规则 ID 不正确'));
    const result = await this.ctx.service.orderRule.remove(id);
    this.ctx.status = result.httpStatus;
    this.ctx.body = result.body;
  }

  async events() {
    if (!this.ctx.session.platformUser) return unauthorized(this.ctx);
    const id = Number.parseInt(this.ctx.params.id, 10);
    if (!Number.isInteger(id) || id < 1) return this.invalid(new Error('规则 ID 不正确'));
    this.ctx.body = { success: true, events: await this.ctx.service.orderRule.events(id) };
  }

  async check() {
    if (!this.ctx.session.platformUser) return unauthorized(this.ctx);
    const force = this.ctx.query.force === 'true' || this.ctx.query.force === '1';
    this.ctx.body = { success: true, ...(await this.ctx.service.orderRule.check({ force })) };
  }
}

module.exports = OrderRuleController;
