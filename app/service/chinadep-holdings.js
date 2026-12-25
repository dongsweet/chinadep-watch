'use strict';

const { Service } = require('egg');

function asNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function asInteger(value) {
  const number = asNumber(value);
  return number === null ? null : Math.trunc(number);
}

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

class ChinadepHoldingsService extends Service {
  headers(credentials) {
    const { chinadep } = this.app.config;
    const headers = {
      accept: 'application/json, text/plain, */*',
      'user-agent': chinadep.userAgent,
      referer: `${chinadep.baseUrl}/`,
      Authorization: credentials.token,
    };
    if (credentials.deviceToken) headers['Tencent-DeviceToken'] = credentials.deviceToken;
    return headers;
  }

  async request(url, data, credentials, method = 'GET') {
    const { app } = this;
    const { chinadep } = app.config;
    try {
      return await app.curl(url, {
        method,
        dataType: 'json',
        ...(method === 'GET' ? {} : { contentType: 'json' }),
        data,
        headers: this.headers(credentials),
        timeout: chinadep.requestTimeout,
        followRedirect: false,
      });
    } catch (error) {
      app.logger.warn('[chinadep-holdings] upstream request failed: %s', error.message);
      return null;
    }
  }

  normalizeFailure(response, payload, label) {
    const targetCode = String(payload.code || payload.status || '');
    if (targetCode === '401' || targetCode === '600' || isAuthFailure(payload)) {
      return { ok: false, httpStatus: 401, status: 'target_auth_expired', message: '目标平台登录已过期，请重新连接账号' };
    }
    if (!response || response.status !== 200) {
      return { ok: false, httpStatus: 502, status: 'upstream_unavailable', message: `目标平台${label}服务不可用` };
    }
    if (!isSuccess(payload)) {
      return {
        ok: false,
        httpStatus: 422,
        status: 'target_request_failed',
        message: payload.msg || payload.message || `目标平台拒绝了${label}请求`,
        code: payload.status || payload.code || null,
      };
    }
    return null;
  }

  normalizeHolding(row) {
    const raw = row || {};
    return {
      id: asInteger(raw.id),
      chainId: asInteger(raw.chainId ?? raw.assetsId ?? raw.id),
      assetsId: asInteger(raw.assetsId ?? raw.chainId ?? raw.id),
      assetsName: raw.name || raw.assetsName || null,
      coverUrl: raw.coverUrl || raw.assetsCoverUrl || null,
      ownerCount: asInteger(raw.ownerCount),
      tradeBoard: asInteger(raw.tradeBoard),
      goodsChainId: asInteger(raw.goodsChainId ?? raw.id),
      goodsName: raw.goodsName || null,
      tokenId: raw.tokenId === undefined || raw.tokenId === null ? null : String(raw.tokenId),
      totalAssetCount: asInteger(raw.totalAssetCount),
      remainingAssetCount: asInteger(raw.remainingAssetCount ?? raw.availableCount),
      availableCount: asInteger(raw.availableCount),
      rightsStatus: asInteger(raw.rightsStatus),
      rightsList: Array.isArray(raw.rightsList) ? raw.rightsList.map(right => ({
        id: asInteger(right.id),
        rightsName: right.rightsName || null,
        rightsCount: asInteger(right.rightsCount),
        rightsStatus: asInteger(right.rightsStatus),
      })) : [],
      listedStatus: asInteger(raw.listedStatus),
      listedPrice: asNumber(raw.listedPrice),
      averageAmt: asNumber(raw.averageAmt),
      isLivingCheck: Boolean(raw.isLivingCheck),
      tradeStartTime: raw.tradeStartTime || null,
      tradeEndTime: raw.tradeEndTime || null,
      raw,
    };
  }

  aggregateRights(rows) {
    const known = rows.filter(row => Number.isFinite(row.rightsStatus));
    if (!known.length) return null;
    const statuses = new Set(known.map(row => row.rightsStatus));
    if (statuses.size === 1) return known[0].rightsStatus;
    if (statuses.has(1) && statuses.has(2)) return 10;
    return known[0].rightsStatus;
  }

  async myAssets(credentials, { pageCount = 1, pageSize = 20 } = {}) {
    const { chinadep } = this.app.config;
    const url = `${chinadep.baseUrl}/sm/api/customer/assetsPage`;
    const response = await this.request(url, {
      pageCount,
      pageSize,
      assetsSecondaryType: undefined,
    }, credentials, 'GET');
    const payload = response && response.data ? response.data : {};
    const failure = this.normalizeFailure(response, payload, '我的资产');
    if (failure) return failure;
    const container = payload.data || {};
    const rows = Array.isArray(container.data) ? container.data : [];
    // assetsPage only reports ownerCount. Rights status and remaining rights live
    // on the per-asset goods rows, so enrich each asset with its holdings.
    const enriched = await Promise.all(rows.map(async row => {
      const normalized = this.normalizeHolding(row);
      const detail = await this.holdings(credentials, normalized.chainId, { pageCount: 1, pageSize: 100 });
      if (!detail.ok || !detail.rows.length) return normalized;
      const remaining = detail.rows.reduce((sum, item) => sum + (item.remainingAssetCount || 0), 0);
      return {
        ...normalized,
        remainingAssetCount: detail.rows.some(item => item.remainingAssetCount !== null) ? remaining : null,
        rightsStatus: this.aggregateRights(detail.rows),
        rightsList: detail.rows.flatMap(item => item.rightsList),
      };
    }));
    return {
      ok: true,
      rows: enriched,
      total: asInteger(container.dataCount) || 0,
      pageCount: asInteger(container.pageCount) || pageCount,
      pageSize: asInteger(container.pageSize) || pageSize,
    };
  }

  async holdings(credentials, assetsId, { pageCount = 1, pageSize = 20 } = {}) {
    const { chinadep } = this.app.config;
    const url = `${chinadep.baseUrl}/sm/api/customer/goodsChainPage`;
    const response = await this.request(url, { pageCount, pageSize, assetsId }, credentials, 'GET');
    const payload = response && response.data ? response.data : {};
    const failure = this.normalizeFailure(response, payload, '资产明细');
    if (failure) return failure;
    const container = payload.data || {};
    const rows = Array.isArray(container.data) ? container.data : [];
    return {
      ok: true,
      rows: rows.map(row => this.normalizeHolding(row)),
      total: asInteger(container.dataCount) || 0,
      pageCount: asInteger(container.pageCount) || pageCount,
      pageSize: asInteger(container.pageSize) || pageSize,
    };
  }

  async listingLimit(credentials, goodsChainId) {
    const { chinadep } = this.app.config;
    const url = `${chinadep.baseUrl}/sm/api/trade/onSelfLimit`;
    const response = await this.request(url, { goodsChainId }, credentials, 'GET');
    const payload = response && response.data ? response.data : {};
    const failure = this.normalizeFailure(response, payload, '上架限制');
    if (failure) return failure;
    const data = payload.data || {};
    return {
      ok: true,
      limit: {
        platformStatus: asInteger(data.platformStatus),
        platformMemo: data.platformMemo || null,
        tradeStatus: asInteger(data.tradeStatus),
        tradeStartTime: data.tradeStartTime || null,
        tradeEndTime: data.tradeEndTime || null,
        feeScale: asNumber(data.feeScale),
        averageAmt: asNumber(data.averageAmt),
        isLivingCheck: Boolean(data.isLivingCheck),
        alertMessages: Array.isArray(data.alertMessages) ? data.alertMessages : [],
      },
    };
  }

  async listedItems(credentials, { pageCount = 1, pageSize = 20 } = {}) {
    const { chinadep } = this.app.config;
    const url = `${chinadep.baseUrl}/sm/api/customer/listedPage`;
    const response = await this.request(url, { pageCount, pageSize, listedStatus: [ 2, 3, 4, 5, 6 ] }, credentials, 'GET');
    const payload = response && response.data ? response.data : {};
    const failure = this.normalizeFailure(response, payload, '我的售出');
    if (failure) return failure;
    const container = payload.data || {};
    const rows = Array.isArray(container.data) ? container.data : [];
    return {
      ok: true,
      rows: rows.map(row => this.normalizeHolding(row)),
      total: asInteger(container.dataCount) || 0,
      pageCount: asInteger(container.pageCount) || pageCount,
      pageSize: asInteger(container.pageSize) || pageSize,
    };
  }

  async listForSale(credentials, { goodsChainId, listedPrice, removeDays, livingCheckToken }) {
    const { chinadep } = this.app.config;
    const url = `${chinadep.baseUrl}/sm/api/trade/onSelf`;
    const data = {
      goodsChainId,
      listedPrice,
      payChannelId: 2,
      removeDays,
    };
    if (livingCheckToken) data.livingCheckToken = livingCheckToken;
    const response = await this.request(url, data, credentials, 'PUT');
    const payload = response && response.data ? response.data : {};
    const failure = this.normalizeFailure(response, payload, '上架');
    if (failure) {
      if (failure.status === 'target_request_failed' && /活体|人脸|living/i.test(String(failure.message))) {
        return { ok: false, httpStatus: 409, status: 'living_check_required', message: '目标平台要求先完成活体验证才能上架' };
      }
      return failure;
    }
    return { ok: true, status: 'listed', message: payload.msg || '上架成功' };
  }

  async delist(credentials, goodsChainId) {    const { chinadep } = this.app.config;
    const url = `${chinadep.baseUrl}/sm/api/trade/offSelf`;
    const response = await this.request(url, { goodsChainId }, credentials, 'PUT');
    const payload = response && response.data ? response.data : {};
    const failure = this.normalizeFailure(response, payload, '下架');
    if (failure) {
      if (failure.status === 'target_request_failed') {
        const message = String(failure.message || '');
        if (/交易中|锁定|正在/.test(message)) {
          return { ...failure, status: 'listing_locked', message: `目标平台拒绝下架：${message}` };
        }
        return { ...failure, message: `目标平台拒绝下架：${message}` };
      }
      return failure;
    }
    return { ok: true, status: 'delisted', message: payload.msg || '下架成功' };
  }

  normalizeOrder(row) {
    const raw = row || {};
    return {
      id: asInteger(raw.id),
      orderNo: raw.orderNo || null,
      assetsName: raw.assetsName || null,
      goodsName: raw.goodsName || null,
      tokenId: raw.tokenId === undefined || raw.tokenId === null ? null : String(raw.tokenId),
      coverUrl: raw.coverUrl || null,
      listedPrice: asNumber(raw.listedPrice),
      orderStatus: asInteger(raw.orderStatus),
      payNo: raw.payNo || null,
      payTime: raw.payTime || null,
      confirmTime: raw.confirmTime || null,
      orderTime: raw.orderTime || null,
      sellerName: raw.sellerName || null,
      buyerName: raw.buyerName || null,
      goodsChainId: asInteger(raw.goodsChainId),
      assetsId: asInteger(raw.assetsId),
    };
  }

  async buyOrders(credentials, { pageCount = 1, pageSize = 50, orderStatus = '' } = {}) {
    const { chinadep } = this.app.config;
    const url = `${chinadep.baseUrl}/sm/api/customer/orderPage`;
    const response = await this.request(url, { pageCount, pageSize, orderStatus }, credentials, 'GET');
    const payload = response && response.data ? response.data : {};
    const failure = this.normalizeFailure(response, payload, '我的订单');
    if (failure) return failure;
    const container = payload.data || {};
    const rows = Array.isArray(container.data) ? container.data : [];
    return {
      ok: true,
      rows: rows.map(row => this.normalizeOrder(row)),
      total: asInteger(container.dataCount) || 0,
      pageCount: asInteger(container.pageCount) || pageCount,
      pageSize: asInteger(container.pageSize) || pageSize,
    };
  }

  async confirmReceipt(credentials, orderId) {
    const { chinadep } = this.app.config;
    const url = `${chinadep.baseUrl}/sm/api/trade/orderConfirm`;
    const response = await this.request(url, { orderId }, credentials, 'PUT');
    const payload = response && response.data ? response.data : {};
    const failure = this.normalizeFailure(response, payload, '确认收货');
    if (failure) {
      if (failure.status === 'target_request_failed') {
        return { ...failure, message: `目标平台拒绝确认收货：${failure.message}` };
      }
      return failure;
    }
    return { ok: true, status: 'receipt_confirmed', message: payload.msg || '确认收货成功' };
  }
}

module.exports = ChinadepHoldingsService;
