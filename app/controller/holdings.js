'use strict';

const { Controller } = require('egg');

function unauthorized(ctx) {
  ctx.status = 401;
  ctx.body = { success: false, message: '请先登录监控平台' };
}

function parsePage(value, fallback, max) {
  const number = Number.parseInt(value, 10);
  if (!Number.isInteger(number) || number < 1) return fallback;
  return Math.min(number, max);
}

// Holdings belong to the account that actually trades. Prefer the order-role
// connection and fall back to the query connection so a read-only setup still works.
async function holdingsCredentials(store, preferredRole) {
  const order = await store.getCredentialsForRole('order');
  if (order) return { credentials: order, role: 'order' };
  const query = await store.getCredentialsForRole('query');
  if (query) return { credentials: query, role: 'query' };
  return null;
}

class HoldingsController extends Controller {
  async myAssets() {
    const { ctx } = this;
    if (!ctx.session.platformUser) return unauthorized(ctx);
    const resolved = await holdingsCredentials(ctx.service.connectionStore);
    if (!resolved) {
      ctx.status = 409;
      ctx.body = { success: false, status: 'connection_missing', message: '请先登录一个平台账号' };
      return;
    }
    const { credentials, role } = resolved;
    const result = await ctx.service.chinadepHoldings.myAssets(credentials, {
      pageCount: parsePage(ctx.query.pageCount, 1, 1000),
      pageSize: parsePage(ctx.query.pageSize, 20, 100),
    });
    if (!result.ok) {
      if (result.status === 'target_auth_expired') {
        await ctx.service.connectionStore.markAuthExpired(credentials.mobile, result.message);
      }
      ctx.status = result.httpStatus;
      ctx.body = { success: false, ...result };
      return;
    }
    ctx.body = { success: true, account: credentials.mobile, role, ...result };
  }

  async holdings() {
    const { ctx } = this;
    if (!ctx.session.platformUser) return unauthorized(ctx);
    const assetsId = Number.parseInt(ctx.params.assetsId, 10);
    if (!Number.isInteger(assetsId) || assetsId < 1) {
      ctx.status = 400;
      ctx.body = { success: false, status: 'invalid_request', message: '资产 ID 不正确' };
      return;
    }
    const resolved = await holdingsCredentials(ctx.service.connectionStore);
    if (!resolved) {
      ctx.status = 409;
      ctx.body = { success: false, status: 'connection_missing', message: '请先登录一个平台账号' };
      return;
    }
    const { credentials, role } = resolved;
    const result = await ctx.service.chinadepHoldings.holdings(credentials, assetsId, {
      pageCount: parsePage(ctx.query.pageCount, 1, 1000),
      pageSize: parsePage(ctx.query.pageSize, 20, 100),
    });
    if (!result.ok) {
      if (result.status === 'target_auth_expired') {
        await ctx.service.connectionStore.markAuthExpired(credentials.mobile, result.message);
      }
      ctx.status = result.httpStatus;
      ctx.body = { success: false, ...result };
      return;
    }
    ctx.body = { success: true, account: credentials.mobile, role, ...result };
  }

  async listedItems() {
    const { ctx } = this;
    if (!ctx.session.platformUser) return unauthorized(ctx);
    const credentials = await ctx.service.connectionStore.getCredentialsForRole('order');
    if (!credentials) {
      ctx.status = 409;
      ctx.body = { success: false, status: 'order_connection_missing', message: '请先登录一个下单账号' };
      return;
    }
    const result = await ctx.service.chinadepHoldings.listedItems(credentials, {
      pageCount: parsePage(ctx.query.pageCount, 1, 1000),
      pageSize: parsePage(ctx.query.pageSize, 20, 100),
    });
    if (!result.ok) {
      if (result.status === 'target_auth_expired') {
        await ctx.service.connectionStore.markAuthExpired(credentials.mobile, result.message);
      }
      ctx.status = result.httpStatus;
      ctx.body = { success: false, ...result };
      return;
    }
    ctx.body = { success: true, ...result };
  }

  async listingLimit() {
    const { ctx } = this;
    if (!ctx.session.platformUser) return unauthorized(ctx);
    const goodsChainId = Number.parseInt(ctx.params.goodsChainId, 10);
    if (!Number.isInteger(goodsChainId) || goodsChainId < 1) {
      ctx.status = 400;
      ctx.body = { success: false, status: 'invalid_request', message: '资产记录 ID 不正确' };
      return;
    }
    const credentials = await ctx.service.connectionStore.getCredentialsForRole('order');
    if (!credentials) {
      ctx.status = 409;
      ctx.body = { success: false, status: 'order_connection_missing', message: '请先登录一个下单账号' };
      return;
    }
    const result = await ctx.service.chinadepHoldings.listingLimit(credentials, goodsChainId);
    if (!result.ok) {
      if (result.status === 'target_auth_expired') {
        await ctx.service.connectionStore.markAuthExpired(credentials.mobile, result.message);
      }
      ctx.status = result.httpStatus;
      ctx.body = { success: false, ...result };
      return;
    }
    ctx.body = { success: true, ...result };
  }

  async listForSale() {
    const { ctx } = this;
    if (!ctx.session.platformUser) return unauthorized(ctx);
    const body = ctx.request.body || {};
    if (body.confirm !== true) {
      ctx.status = 400;
      ctx.body = { success: false, status: 'confirmation_required', message: '必须明确确认后才能上架' };
      return;
    }
    const goodsChainId = Number.parseInt(body.goodsChainId, 10);
    const listedPrice = Number(body.listedPrice);
    const removeDays = Number.parseInt(body.removeDays, 10);
    const livingCheckToken = typeof body.livingCheckToken === 'string' ? body.livingCheckToken.trim() : '';
    if (!Number.isInteger(goodsChainId) || goodsChainId < 1) {
      ctx.status = 400;
      ctx.body = { success: false, status: 'invalid_request', message: '资产记录 ID 不正确' };
      return;
    }
    if (!Number.isFinite(listedPrice) || listedPrice <= 0 || listedPrice > 999999999) {
      ctx.status = 400;
      ctx.body = { success: false, status: 'invalid_request', message: '上架价格必须大于 0' };
      return;
    }
    if (!Number.isInteger(removeDays) || removeDays < 1 || removeDays > 365) {
      ctx.status = 400;
      ctx.body = { success: false, status: 'invalid_request', message: '售卖有效期必须为 1–365 天' };
      return;
    }
    if (livingCheckToken.length > 4096) {
      ctx.status = 400;
      ctx.body = { success: false, status: 'invalid_request', message: '活体验证 token 过长' };
      return;
    }
    const credentials = await ctx.service.connectionStore.getCredentialsForRole('order');
    if (!credentials) {
      ctx.status = 409;
      ctx.body = { success: false, status: 'order_connection_missing', message: '请先登录一个下单账号' };
      return;
    }
    const result = await ctx.service.chinadepHoldings.listForSale(credentials, {
      goodsChainId,
      listedPrice,
      removeDays,
      livingCheckToken: livingCheckToken || undefined,
    });
    if (!result.ok) {
      if (result.status === 'target_auth_expired') {
        await ctx.service.connectionStore.markAuthExpired(credentials.mobile, result.message);
      }
      ctx.status = result.httpStatus;
      ctx.body = { success: false, ...result };
      return;
    }
    ctx.body = { success: true, ...result };
  }

  async orders() {
    const { ctx } = this;
    if (!ctx.session.platformUser) return unauthorized(ctx);
    const resolved = await holdingsCredentials(ctx.service.connectionStore);
    if (!resolved) {
      ctx.status = 409;
      ctx.body = { success: false, status: 'connection_missing', message: '请先登录一个平台账号' };
      return;
    }
    const { credentials, role } = resolved;
    const result = await ctx.service.chinadepHoldings.buyOrders(credentials, {
      pageCount: parsePage(ctx.query.pageCount, 1, 1000),
      pageSize: parsePage(ctx.query.pageSize, 50, 100),
      orderStatus: typeof ctx.query.orderStatus === 'string' ? ctx.query.orderStatus : '',
    });
    if (!result.ok) {
      if (result.status === 'target_auth_expired') {
        await ctx.service.connectionStore.markAuthExpired(credentials.mobile, result.message);
      }
      ctx.status = result.httpStatus;
      ctx.body = { success: false, ...result };
      return;
    }
    ctx.body = { success: true, account: credentials.mobile, role, ...result };
  }

  async confirmReceipt() {
    const { ctx } = this;
    if (!ctx.session.platformUser) return unauthorized(ctx);
    const body = ctx.request.body || {};
    if (body.confirm !== true) {
      ctx.status = 400;
      ctx.body = { success: false, status: 'confirmation_required', message: '必须明确确认后才能确认收货' };
      return;
    }
    const orderId = Number.parseInt(body.orderId, 10);
    if (!Number.isInteger(orderId) || orderId < 1) {
      ctx.status = 400;
      ctx.body = { success: false, status: 'invalid_request', message: '订单 ID 不正确' };
      return;
    }
    const resolved = await holdingsCredentials(ctx.service.connectionStore);
    if (!resolved) {
      ctx.status = 409;
      ctx.body = { success: false, status: 'connection_missing', message: '请先登录一个平台账号' };
      return;
    }
    const { credentials } = resolved;
    const result = await ctx.service.chinadepHoldings.confirmReceipt(credentials, orderId);
    if (!result.ok) {
      if (result.status === 'target_auth_expired') {
        await ctx.service.connectionStore.markAuthExpired(credentials.mobile, result.message);
      }
      ctx.status = result.httpStatus;
      ctx.body = { success: false, ...result };
      return;
    }
    ctx.body = { success: true, ...result };
  }

  async delist() {
    const { ctx } = this;
    if (!ctx.session.platformUser) return unauthorized(ctx);
    const body = ctx.request.body || {};
    if (body.confirm !== true) {
      ctx.status = 400;
      ctx.body = { success: false, status: 'confirmation_required', message: '必须明确确认后才能下架' };
      return;
    }
    const goodsChainId = Number.parseInt(body.goodsChainId, 10);
    if (!Number.isInteger(goodsChainId) || goodsChainId < 1) {
      ctx.status = 400;
      ctx.body = { success: false, status: 'invalid_request', message: '资产记录 ID 不正确' };
      return;
    }
    const credentials = await ctx.service.connectionStore.getCredentialsForRole('order');
    if (!credentials) {
      ctx.status = 409;
      ctx.body = { success: false, status: 'order_connection_missing', message: '请先登录一个下单账号' };
      return;
    }
    const result = await ctx.service.chinadepHoldings.delist(credentials, goodsChainId);
    if (!result.ok) {
      if (result.status === 'target_auth_expired') {
        await ctx.service.connectionStore.markAuthExpired(credentials.mobile, result.message);
      }
      ctx.status = result.httpStatus;
      ctx.body = { success: false, ...result };
      return;
    }
    ctx.body = { success: true, ...result };
  }
}

module.exports = HoldingsController;
