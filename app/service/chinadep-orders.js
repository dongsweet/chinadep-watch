'use strict';

const { Service } = require('egg');

const HUIFU_PAY_CHANNEL_ID = 5;
const SAND_PAY_CHANNEL_ID = 2;
const WALLET_NOT_OPENED_CODES = new Set([ '3020', '3043' ]);

function isSuccess(payload) {
  return payload && (payload.code === 1 || payload.status === 1 || payload.status === '0000' || payload.success === true);
}

function isAuthFailure(payload) {
  if (!payload) return false;
  const code = String(payload.code || payload.status || '').toLowerCase();
  if (code === '401' || code === '600' || code === 'unauthorized' || code === 'unauthenticated') return true;
  const message = String(payload.msg || payload.message || '');
  return /(登录|登入|认证|授权|token|令牌|session).*(过期|失效|超时|无效|失败|不存在)|未(登录|授权|认证)|请先(登录|登入)/i.test(message);
}

function parsePayChannelId(value) {
  if (value === null || value === undefined || value === '') return null;
  const parsed = Number(value);
  return Number.isInteger(parsed) ? parsed : null;
}

class ChinadepOrdersService extends Service {
  headers(credentials) {
    const { chinadep } = this.app.config;
    const headers = {
      accept: 'application/json, text/plain, */*',
      'content-type': 'application/json;charset=UTF-8',
      'user-agent': chinadep.userAgent,
      referer: `${chinadep.baseUrl}/`,
      Authorization: credentials.token,
    };
    if (credentials.deviceToken) headers['Tencent-DeviceToken'] = credentials.deviceToken;
    return headers;
  }

  async request(credentials, method, path, data = {}) {
    const { app } = this;
    const { chinadep } = app.config;
    try {
      return await app.curl(`${chinadep.baseUrl}/sm/api${path}`, {
        method,
        dataType: 'json',
        contentType: 'json',
        data,
        headers: this.headers(credentials),
        timeout: chinadep.requestTimeout,
        followRedirect: false,
      });
    } catch (error) {
      app.logger.warn('[chinadep-orders] %s %s failed: %s', method, path, error.message);
      return null;
    }
  }

  normalizeResponse(response, label) {
    const payload = response && response.data ? response.data : {};
    if (!response) {
      return { ok: false, httpStatus: 502, status: 'upstream_unavailable', message: `${label}服务不可用` };
    }
    if (isAuthFailure(payload) || String(payload.code || payload.status || '') === '401') {
      return { ok: false, httpStatus: 401, status: 'target_auth_expired', message: '目标平台登录已过期，请重新连接账号' };
    }
    if (response.status !== 200) {
      return { ok: false, httpStatus: 502, status: 'upstream_error', message: `${label}服务返回异常状态` };
    }
    if (!isSuccess(payload)) {
      const code = payload.status || payload.code || null;
      const rawMessage = payload.msg || payload.message || `${label}请求被目标平台拒绝`;
      const walletNotOpened = WALLET_NOT_OPENED_CODES.has(String(code || ''));
      const message = walletNotOpened && !/钱包/.test(String(rawMessage))
        ? `${rawMessage}（购买支付须先在目标平台开通汇付钱包）`
        : rawMessage;
      this.app.logger.warn('[chinadep-orders] %s rejected: status=%s code=%s message=%s',
        label, response.status, code || 'none', String(message).slice(0, 300));
      return {
        ok: false,
        httpStatus: 422,
        status: walletNotOpened ? 'wallet_not_opened' : 'target_rejected',
        message,
        code,
      };
    }
    return { ok: true, data: payload.data, payload };
  }

  async inviteStatus(credentials, targetAssetId) {
    const response = await this.request(credentials, 'GET', '/customer/tradeCodeStatus', {
      assetsId: targetAssetId,
    });
    const normalized = this.normalizeResponse(response, '交易邀请码状态');
    if (!normalized.ok) return normalized;
    return { ok: true, bound: Boolean(normalized.data) };
  }

  async sendInviteCode(credentials, targetAssetId, validate) {
    const { captchaId } = this.app.config.chinadep;
    const response = await this.request(credentials, 'GET', '/customer/sendTradeCode', {
      assetsId: targetAssetId,
      captchaId,
      validate,
    });
    const normalized = this.normalizeResponse(response, '邀请码短信');
    if (!normalized.ok) return normalized;
    return { ok: true, status: 'sms_sent', message: normalized.payload.msg || '邀请码已发送' };
  }

  async bindInviteCode(credentials, targetAssetId, tradeCode) {
    const response = await this.request(credentials, 'PUT', '/customer/tradeCode', {
      assetsId: targetAssetId,
      tradeCode,
    });
    const normalized = this.normalizeResponse(response, '邀请码绑定');
    if (!normalized.ok) return normalized;
    return { ok: true, status: 'invite_bound' };
  }

  async fetchListing(credentials, listingId) {
    const response = await this.request(credentials, 'GET', '/assets/anonymous/goodsChain', { id: listingId });
    const normalized = this.normalizeResponse(response, '挂牌详情');
    if (!normalized.ok) return normalized;
    return { ok: true, raw: normalized.data || {} };
  }

  async createOrder(credentials, listingId, validate) {
    const { captchaId } = this.app.config.chinadep;
    const response = await this.request(credentials, 'POST', '/trade/order', {
      goodsChainId: listingId,
      captchaId,
      validate,
    });
    const normalized = this.normalizeResponse(response, '创建订单');
    if (!normalized.ok) return normalized;
    const data = normalized.data || {};
    if (!data.id || !data.payNo) {
      return {
        ok: false,
        httpStatus: 502,
        status: 'uncertain_order_result',
        message: '目标平台返回成功，但没有提供完整订单号，请先到目标平台检查待支付订单',
      };
    }
    return {
      ok: true,
      orderId: data.id,
      payNo: data.payNo,
      payChannelId: parsePayChannelId(data.payChannelId),
    };
  }

  async requestCashierUrl(credentials, orderId, payNo, listingId, payChannelId) {
    const { chinadep } = this.app.config;
    const isHuiFu = payChannelId === HUIFU_PAY_CHANNEL_ID;
    const returnQuery = `id=${encodeURIComponent(orderId)}&goodsChainId=${encodeURIComponent(listingId)}${isHuiFu ? '&src=hf' : ''}`;
    const returnUrl = `${chinadep.orderReturnUrl}?${returnQuery}`;
    const endpoint = isHuiFu
      ? '/hf/cashier/create/order/param/code'
      : '/sand/cashier/create/order/param/code';
    const response = await this.request(credentials, 'POST', endpoint, {
      orderId,
      orderPaymentNo: payNo,
      returnUrl,
    });
    const normalized = this.normalizeResponse(response, isHuiFu ? '汇付收银台' : '杉德收银台');
    if (!normalized.ok) return normalized;
    const code = normalized.data;
    if (!code) {
      return { ok: false, httpStatus: 502, status: 'cashier_code_missing', message: '订单已创建，但收银台链接生成失败' };
    }
    const baseUrl = String(chinadep.baseUrl || '').replace(/\/+$/, '');
    const paymentBaseUrl = String(chinadep.paymentBaseUrl || '').replace(/\/+$/, '');
    return {
      ok: true,
      payChannelId: isHuiFu ? HUIFU_PAY_CHANNEL_ID : (payChannelId ?? SAND_PAY_CHANNEL_ID),
      payChannelName: isHuiFu ? '汇付支付' : '杉德支付',
      url: isHuiFu
        ? `${baseUrl}/#/pages/land/cashier?c=${encodeURIComponent(code)}`
        : `${paymentBaseUrl}/payment/?code=${encodeURIComponent(code)}&payNo=${encodeURIComponent(payNo)}`,
    };
  }

  async paymentUrl(credentials, orderId, payNo, listingId, payChannelId = null) {
    const normalizedChannelId = parsePayChannelId(payChannelId);
    const first = await this.requestCashierUrl(
      credentials, orderId, payNo, listingId, normalizedChannelId);
    if (!first.ok && normalizedChannelId === null
      && first.status === 'target_rejected' && /支付渠道/.test(String(first.message || ''))) {
      return this.requestCashierUrl(credentials, orderId, payNo, listingId, HUIFU_PAY_CHANNEL_ID);
    }
    return first;
  }
}

module.exports = ChinadepOrdersService;
