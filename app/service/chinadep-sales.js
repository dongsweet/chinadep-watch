'use strict';

const { Service } = require('egg');
const { matchesTargetGoodsName } = require('../lib/variant-scope');

const MAX_PAGE_SIZE = 100;
const MAX_PAGE_COUNT = 1000;
const MONITOR_PAGE_INTERVAL_MS = 350;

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

class ChinadepSalesService extends Service {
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

  async findAsset(assetId) {
    return new Promise((resolve, reject) => {
      this.app.database.get(`SELECT a.id, a.target_asset_id AS targetAssetId,
        a.target_connection_id AS connectionId, a.issue_count AS issueCount,
        a.trade_board AS tradeBoard, a.raw_json AS rawJson,
        c.mobile AS connectionMobile, c.status AS connectionStatus
        FROM target_assets a LEFT JOIN target_connections c ON c.id = a.target_connection_id
        WHERE a.id = ?`, [assetId], (error, row) => error ? reject(error) : resolve(row));
    });
  }

  async fetchListingPage(credentials, targetAssetId, pageCount, pageSize, tradeBoard = 1) {
    const { app } = this;
    const { chinadep } = app.config;
    const url = `${chinadep.baseUrl}/sm/api/assets/anonymous/goodsChainPage`;
    let response;
    try {
      response = await app.curl(url, {
        method: 'GET',
        dataType: 'json',
        data: {
          pageCount, pageSize, assetsId: targetAssetId, isLock: true, isTrade: true,
          isSpecial: '', orderType: 5, rightsStatus: '', tag: '', goodsName: '',
          minRightsCount: '', maxRightsCount: '', tradeBoard,
        },
        headers: this.headers(credentials),
        timeout: chinadep.requestTimeout,
        followRedirect: false,
      });
    } catch (error) {
      app.logger.warn('[chinadep-sales] listing request failed: %s', error.message);
      return { ok: false, httpStatus: 502, status: 'upstream_unavailable', message: '目标平台在售列表服务不可用' };
    }

    return this.parsePageResponse(response, pageCount, pageSize, '在售列表');
  }

  async fetchPage(credentials, targetAssetId, pageCount, pageSize) {
    const { app } = this;
    const { chinadep } = app.config;
    const url = `${chinadep.baseUrl}/sm/api/trade/anonymous/onSelfListedPage`;
    let response;
    try {
      response = await app.curl(url, {
        method: 'GET',
        dataType: 'json',
        data: { pageCount, pageSize, isListed: 2, orderType: 4, assetsId: targetAssetId },
        headers: this.headers(credentials),
        timeout: chinadep.requestTimeout,
        followRedirect: false,
      });
    } catch (error) {
      app.logger.warn('[chinadep-sales] upstream request failed: %s', error.message);
      return { ok: false, httpStatus: 502, status: 'upstream_unavailable', message: '目标平台销售记录服务不可用' };
    }

    return this.parsePageResponse(response, pageCount, pageSize, '成交记录');
  }

  parsePageResponse(response, pageCount, pageSize, label) {
    const payload = response && response.data ? response.data : {};
    const targetCode = String(payload.code || payload.status || '');
    if (targetCode === '401' || targetCode === '600' || isAuthFailure(payload)) {
      return { ok: false, httpStatus: 401, status: 'target_auth_expired', message: '目标平台登录已过期，请重新连接账号' };
    }
    if (!response || response.status !== 200) {
      return { ok: false, httpStatus: 502, status: 'upstream_error', message: `目标平台${label}服务返回异常状态` };
    }
    if (!isSuccess(payload)) {
      return {
        ok: false,
        httpStatus: 422,
        status: 'target_request_failed',
        message: payload.msg || payload.message || `目标平台拒绝了${label}请求`,
      };
    }

    const container = payload.data || {};
    const rows = Array.isArray(container.data) ? container.data : [];
    return {
      ok: true,
      rows,
      total: asInteger(container.dataCount) || 0,
      pageCount: asInteger(container.pageCount) || pageCount,
      pageSize: asInteger(container.pageSize) || pageSize,
    };
  }

  assetRightsCount(asset) {
    if (!asset) return null;
    let raw;
    try { raw = asset.rawJson ? JSON.parse(asset.rawJson) : null; } catch (error) { raw = null; }
    const memo = raw && (raw.tradeCodeMemo || raw.rightMemo);
    if (typeof memo === 'string') {
      const match = memo.match(/权益[^\d]{0,30}(\d+)\s*个/);
      if (match) return asInteger(match[1]);
    }
    return null;
  }

  rightsCount(row) {
    if (!Array.isArray(row.rightsList) || !row.rightsList.length) return null;
    const count = row.rightsList.reduce((total, right) => total + (asNumber(right.rightsCount) || 0), 0);
    return count || row.rightsList.length;
  }

  availableRightsCount(row) {
    if (!Array.isArray(row.rightsList) || !row.rightsList.length) return null;
    const count = row.rightsList
      .filter(right => asInteger(right.rightsStatus) === 1)
      .reduce((total, right) => total + (asNumber(right.rightsCount) || 0), 0);
    return count || null;
  }

  normalize(row, defaultTotalRightsCount = null) {
    const explicitTotalRightsCount = asInteger(row.totalRightsCount || row.totalAssetCount);
    const totalRightsCount = explicitTotalRightsCount || defaultTotalRightsCount || this.rightsCount(row);
    const remainingRightsCount = asInteger(row.availableCount) ?? this.availableRightsCount(row);
    const listedPrice = asNumber(row.listedPrice);
    const transactionPrice = asNumber(row.tradePrice ?? row.dealPrice ?? row.transactionPrice ?? row.price);
    const displayPrice = listedPrice ?? transactionPrice;
    return {
      id: asInteger(row.id),
      customerName: row.customerName || null,
      buyerName: row.buyerName || null,
      assetsName: row.assetsName || null,
      goodsName: row.goodsName || null,
      tokenId: row.tokenId || null,
      goodsChainId: asInteger(row.goodsChainId) || asInteger(row.id),
      listedPrice,
      transactionPrice,
      issuePrice: asNumber(row.issuePrice),
      lastTradePrice: asNumber(row.lastTradePrice),
      listedTime: row.listedTime || null,
      modifyTime: row.modifyTime || null,
      removeTime: row.removeTime || null,
      removeDays: asInteger(row.removeDays),
      listedStatus: asInteger(row.listedStatus),
      rightsStatus: asInteger(row.rightsStatus),
      availableCount: remainingRightsCount,
      totalRightsCount,
      remainingRightsCount,
      totalAssetCount: totalRightsCount,
      remainingAssetCount: remainingRightsCount,
      unitPrice: displayPrice !== null && remainingRightsCount > 0 ? displayPrice / remainingRightsCount : null,
      coverUrl: row.coverUrl || null,
      platformName: row.platformName || (row.issuePlatform && row.issuePlatform.name) || null,
      tradeBoard: asInteger(row.tradeBoard),
    };
  }

  async readCache(table, assetId, pageCount, pageSize) {
    return new Promise((resolve, reject) => {
      this.app.database.get(`SELECT total_count AS total, page_count AS pageCount,
        page_size AS pageSize, rows_json AS rowsJson, fetched_at AS fetchedAt
        FROM ${table}
        WHERE asset_id = ? AND page_count = ? AND page_size = ?`, [assetId, pageCount, pageSize], (error, row) => {
        if (error) return reject(error);
        if (!row) return resolve(null);
        let rows = [];
        try { rows = JSON.parse(row.rowsJson); } catch (parseError) { return resolve(null); }
        resolve({ ...row, rows });
      });
    });
  }

  async writeCache(table, assetId, result, now) {
    await new Promise((resolve, reject) => {
      this.app.database.run(`INSERT INTO ${table}
        (asset_id, page_count, page_size, total_count, rows_json, fetched_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(asset_id, page_count, page_size) DO UPDATE SET
          total_count = excluded.total_count, rows_json = excluded.rows_json,
          fetched_at = excluded.fetched_at, updated_at = excluded.updated_at`,
      [assetId, result.pageCount, result.pageSize, result.total, JSON.stringify(result.rows), now, now],
      error => error ? reject(error) : resolve());
    });
  }

  async listListings({ assetId, pageCount = 1, pageSize = 10, refresh = false, skipSessionCheck = false }) {
    return this.listByType('listing', { assetId, pageCount, pageSize, refresh, skipSessionCheck });
  }

  async listTransactions({ assetId, pageCount = 1, pageSize = 10, refresh = false, skipSessionCheck = false }) {
    return this.listByType('transaction', { assetId, pageCount, pageSize, refresh, skipSessionCheck });
  }

  async list({ assetId, pageCount = 1, pageSize = 10, refresh = false, skipSessionCheck = false }) {
    return this.listListings({ assetId, pageCount, pageSize, refresh, skipSessionCheck });
  }

  async listByType(type, { assetId, pageCount = 1, pageSize = 10, refresh = false, skipSessionCheck = false }) {
    const normalizedAssetId = Number(assetId);
    if (!Number.isInteger(normalizedAssetId) || normalizedAssetId < 1) {
      return { httpStatus: 400, body: { success: false, status: 'invalid_request', message: '资产 ID 不正确' } };
    }
    pageCount = Math.max(1, Math.min(MAX_PAGE_COUNT, Number(pageCount) || 1));
    pageSize = Math.max(1, Math.min(MAX_PAGE_SIZE, Number(pageSize) || 10));

    const asset = await this.findAsset(normalizedAssetId);
    if (!asset) return { httpStatus: 404, body: { success: false, status: 'not_found', message: '资产不存在' } };
    const table = type === 'listing' ? 'target_asset_listing_pages' : 'target_asset_transaction_pages';
    if (!refresh) {
      const cached = await this.readCache(table, normalizedAssetId, pageCount, pageSize);
      if (cached) {
        return {
          httpStatus: 200,
          body: {
            success: true, status: 'ok', type, cached: true, assetId: normalizedAssetId,
            pageCount: cached.pageCount, pageSize: cached.pageSize, total: cached.total,
            fetchedAt: cached.fetchedAt, rows: cached.rows,
          },
        };
      }
    }

    const credentials = await this.ctx.service.connectionStore.getCredentialsForRole('query');
    if (!credentials) {
      return { httpStatus: 401, body: { success: false, status: 'query_connection_required', message: '请指定一个状态正常的查询账号' } };
    }
    if (!skipSessionCheck) {
      const sessionCheck = await this.ctx.service.chinadepAuth.verifySession(credentials);
      if (!sessionCheck.ok) {
        if (sessionCheck.status === 'target_auth_expired' && this.ctx.service.connectionStore.markAuthExpired) await this.ctx.service.connectionStore.markAuthExpired(credentials.mobile, sessionCheck.message);
        return { httpStatus: sessionCheck.httpStatus, body: { success: false, status: sessionCheck.status, message: sessionCheck.message } };
      }
    }
    const result = type === 'listing'
      ? await this.fetchListingPage(credentials, asset.targetAssetId, pageCount, pageSize, asInteger(asset.tradeBoard) ?? 1)
      : await this.fetchPage(credentials, asset.targetAssetId, pageCount, pageSize);
    if (!result.ok && result.status === 'target_auth_expired' && credentials.mobile && this.ctx && this.ctx.service && this.ctx.service.connectionStore.markAuthExpired) {
      await this.ctx.service.connectionStore.markAuthExpired(credentials.mobile);
    }
    if (!result.ok) return { httpStatus: result.httpStatus, body: { success: false, status: result.status, message: result.message } };
    const now = new Date().toISOString();
    const normalized = { ...result, rows: result.rows.map(row => this.normalize(row, this.assetRightsCount(asset))) };
    await this.writeCache(table, normalizedAssetId, normalized, now);
    return {
      httpStatus: 200,
      body: {
        success: true, status: 'ok', type, cached: false, assetId: normalizedAssetId,
        pageCount: normalized.pageCount, pageSize: normalized.pageSize, total: normalized.total,
        fetchedAt: now, rows: normalized.rows,
      },
    };
  }

  async currentPrice(assetId) {
    const result = await this.currentPriceSnapshot(assetId);
    if (!result.ok) return result;
    return {
      ok: true,
      currentPrice: result.totalPrice,
      fetchedAt: result.fetchedAt,
    };
  }

  async currentPriceSnapshot(assetId, {
    pageSize = MAX_PAGE_SIZE,
    intervalMs = MONITOR_PAGE_INTERVAL_MS,
    targetGoodsName = null,
  } = {}) {
    const asset = await this.findAsset(assetId);
    if (!asset) return { ok: false, httpStatus: 404, status: 'not_found', message: '资产不存在' };
    const credentials = await this.ctx.service.connectionStore.getCredentialsForRole('query');
    if (!credentials) return { ok: false, httpStatus: 401, status: 'query_connection_required', message: '请指定一个状态正常的查询账号' };
    const sessionCheck = await this.ctx.service.chinadepAuth.verifySession(credentials);
    if (!sessionCheck.ok) {
      if (sessionCheck.status === 'target_auth_expired' && this.ctx.service.connectionStore.markAuthExpired) await this.ctx.service.connectionStore.markAuthExpired(credentials.mobile, sessionCheck.message);
      return sessionCheck;
    }
    const rows = [];
    const rowIds = new Set();
    let pageCount = 1;
    let total = null;
    let pages = 0;
    let fetchedAt = null;

    while (pageCount <= MAX_PAGE_COUNT) {
      const result = await this.listListings({ assetId, pageCount, pageSize, refresh: true, skipSessionCheck: true });
      if (result.httpStatus !== 200) {
        return { ok: false, httpStatus: result.httpStatus, message: result.body.message };
      }

      const body = result.body;
      const pageRows = Array.isArray(body.rows) ? body.rows : [];
      total = Number.isFinite(Number(body.total)) ? Number(body.total) : 0;
      fetchedAt = body.fetchedAt || fetchedAt;
      for (const row of pageRows) {
        const key = String(row.id ?? `${row.goodsChainId}-${row.tokenId}`);
        if (rowIds.has(key)) continue;
        rowIds.add(key);
        rows.push(row);
      }
      pages += 1;

      const returnedPageSize = Number(body.pageSize) || pageSize;
      if (!pageRows.length || rows.length >= total || pageRows.length < returnedPageSize) break;
      pageCount += 1;
      if (intervalMs > 0) await new Promise(resolve => setTimeout(resolve, intervalMs));
    }

    const filteredRows = rows.filter(row => matchesTargetGoodsName(targetGoodsName, row.goodsName));
    const totalPrices = filteredRows.map(row => row.listedPrice).filter(value => typeof value === 'number' && Number.isFinite(value));
    const unitPrices = filteredRows.map(row => row.unitPrice).filter(value => typeof value === 'number' && Number.isFinite(value));
    return {
      ok: true,
      targetGoodsName,
      totalPrice: totalPrices.length ? Math.min(...totalPrices) : null,
      unitPrice: unitPrices.length ? Math.min(...unitPrices) : null,
      listingCount: filteredRows.length,
      totalListings: total,
      pages,
      fetchedAt,
      listings: filteredRows,
    };
  }
}

module.exports = ChinadepSalesService;
