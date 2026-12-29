'use strict';

const { Service } = require('egg');
const crypto = require('crypto');
const { matchesTargetGoodsName } = require('../lib/variant-scope');
const { isBuyableListing } = require('../lib/listing-state');

const ATTEMPT_TTL_MS = 10 * 60 * 1000;

function cents(value) {
  return Number.isFinite(value) ? Math.round(value * 100) : null;
}

class OrderExecutionService extends Service {
  queryOne(sql, params = []) {
    return new Promise((resolve, reject) => {
      this.app.database.get(sql, params, (error, row) => error ? reject(error) : resolve(row));
    });
  }

  queryAll(sql, params = []) {
    return new Promise((resolve, reject) => {
      this.app.database.all(sql, params, (error, rows) => error ? reject(error) : resolve(rows));
    });
  }

  run(sql, params = []) {
    return new Promise((resolve, reject) => {
      this.app.database.run(sql, params, function(error) {
        if (error) return reject(error);
        resolve({ changes: this.changes, lastID: this.lastID });
      });
    });
  }

  async findRule(ruleId) {
    return this.queryOne(`SELECT r.id, r.asset_id AS assetId, r.target_goods_name AS targetGoodsName,
      r.price_mode AS priceMode, r.min_price AS minPrice, r.max_price AS maxPrice,
      r.order_connection_id AS orderConnectionId, r.enabled, r.last_listing_id AS lastListingId,
      a.target_asset_id AS targetAssetId, a.name AS assetName, a.trade_board AS tradeBoard
      FROM order_rules r JOIN target_assets a ON a.id = r.asset_id WHERE r.id = ?`, [ruleId]);
  }

  async findAsset(assetId) {
    return this.queryOne(`SELECT id, target_asset_id AS targetAssetId, name AS assetName,
      trade_board AS tradeBoard FROM target_assets WHERE id = ?`, [assetId]);
  }

  async findMonitorSource({ monitorId, assetId, targetGoodsName, priceMode, maxPrice }) {
    const monitor = await this.queryOne(`SELECT m.id, m.asset_id AS assetId,
      m.target_goods_name AS targetGoodsName, m.price_mode AS priceMode,
      m.threshold_price AS thresholdPrice, m.enabled, m.alert_active AS alertActive,
      a.target_asset_id AS targetAssetId, a.name AS assetName, a.trade_board AS tradeBoard
      FROM asset_monitors m JOIN target_assets a ON a.id = m.asset_id
      WHERE m.id = ?`, [monitorId]);
    if (!monitor || !monitor.enabled || !monitor.alertActive
      || monitor.assetId !== assetId || monitor.priceMode !== priceMode
      || monitor.targetGoodsName !== targetGoodsName
      || cents(monitor.thresholdPrice) !== cents(maxPrice)) {
      return null;
    }
    return monitor;
  }

  async findProductSource({ assetId, targetGoodsName, priceMode, maxPrice, listingId }) {
    const asset = await this.findAsset(assetId);
    if (!asset || !Number.isInteger(Number(listingId)) || Number(listingId) < 1) return null;
    if (targetGoodsName !== null) {
      const variant = await this.queryOne('SELECT id FROM asset_variants WHERE asset_id = ? AND target_goods_name = ?',
        [assetId, targetGoodsName]);
      if (!variant) return null;
    }
    return {
      id: 0,
      assetId,
      assetName: asset.assetName,
      targetAssetId: asset.targetAssetId,
      tradeBoard: asset.tradeBoard,
      targetGoodsName,
      orderConnectionId: null,
      priceMode,
      minPrice: 0,
      maxPrice,
      enabled: true,
      lastListingId: Number(listingId),
      productSnapshot: true,
    };
  }

  monitorRule(monitor) {
    return {
      id: 0,
      assetId: monitor.assetId,
      assetName: monitor.assetName,
      targetAssetId: monitor.targetAssetId,
      tradeBoard: monitor.tradeBoard,
      targetGoodsName: monitor.targetGoodsName,
      orderConnectionId: null,
      priceMode: monitor.priceMode,
      minPrice: 0,
      maxPrice: monitor.thresholdPrice,
      enabled: true,
      lastListingId: null,
      alertSnapshot: true,
    };
  }

  async findMonitorForAttempt(attempt) {
    const monitors = await this.queryAll(`SELECT m.id, m.asset_id AS assetId,
      m.target_goods_name AS targetGoodsName, m.price_mode AS priceMode,
      m.threshold_price AS thresholdPrice, m.enabled,
      a.target_asset_id AS targetAssetId, a.name AS assetName, a.trade_board AS tradeBoard
      FROM asset_monitors m JOIN target_assets a ON a.id = m.asset_id
      WHERE m.asset_id = ? AND m.price_mode = ?
        AND ((m.target_goods_name IS NULL AND ? IS NULL) OR m.target_goods_name = ?)
      ORDER BY m.enabled DESC, m.id DESC`,
    [attempt.assetId, attempt.priceMode, attempt.targetGoodsName, attempt.targetGoodsName]);
    const monitor = monitors.find(candidate =>
      candidate.enabled && cents(candidate.thresholdPrice) === cents(attempt.maxPrice));
    return monitor ? this.monitorRule(monitor) : null;
  }

  candidatePrice(row, priceMode) {
    return priceMode === 'unit' ? row.unitPrice : row.listedPrice;
  }

  selectCandidate(rule, snapshot) {
    const listings = (snapshot.listings || [])
      .filter(row => matchesTargetGoodsName(rule.targetGoodsName, row.goodsName))
      .filter(row => isBuyableListing(row, rule.priceMode))
      .map(row => ({ ...row, evaluatedPrice: this.candidatePrice(row, rule.priceMode) }))
      .filter(row => Number.isFinite(row.evaluatedPrice))
      .filter(row => cents(row.evaluatedPrice) >= cents(rule.minPrice)
        && cents(row.evaluatedPrice) <= cents(rule.maxPrice));
    return listings.find(row => Number(row.goodsChainId || row.id) === Number(rule.lastListingId))
      || listings.sort((left, right) => left.evaluatedPrice - right.evaluatedPrice)[0]
      || null;
  }

  async findCurrentListing(rule, credentials, listingId, pageSize = 100) {
    const tradeBoard = rule.tradeBoard === null || rule.tradeBoard === undefined ? 1 : Number(rule.tradeBoard);
    let pageCount = 1;
    while (pageCount <= 20) {
      const result = await this.ctx.service.chinadepSales.fetchListingPage(
        credentials, rule.targetAssetId, pageCount, pageSize, tradeBoard);
      if (!result.ok) return result;
      const row = result.rows.find(item => Number(item.id || item.goodsChainId) === Number(listingId));
      if (row) return { ok: true, listing: this.ctx.service.chinadepSales.normalize(row) };
      const returnedPageSize = Number(result.pageSize) || pageSize;
      if (!result.rows.length || result.rows.length < returnedPageSize
        || pageCount * returnedPageSize >= Number(result.total || 0)) break;
      pageCount += 1;
    }
    return { ok: false, httpStatus: 409, status: 'listing_not_available', message: '该具体挂牌已售出、冻结或已从在售列表移除' };
  }

  async verifyExactListing(rule, credentials, listingId) {
    const result = await this.findCurrentListing(rule, credentials, listingId);
    if (!result.ok) return result;
    const listing = result.listing;
    if (Number(listing.goodsChainId || listing.id) !== Number(listingId)) {
      return { ok: false, httpStatus: 409, status: 'listing_changed', message: '具体挂牌标识已变化，请重新预演' };
    }
    if (Number(listing.listedStatus) === 3 || Number(listing.listedStatus) === 4) {
      return { ok: false, httpStatus: 409, status: 'listing_unavailable', message: '该挂牌正在交易中、冻结或已售出' };
    }
    if (!matchesTargetGoodsName(rule.targetGoodsName, listing.goodsName)) {
      return { ok: false, httpStatus: 409, status: 'variant_changed', message: '具体挂牌细类已变化，请重新预演' };
    }
    const evaluatedPrice = this.candidatePrice(listing, rule.priceMode);
    if (!Number.isFinite(evaluatedPrice)) {
      return { ok: false, httpStatus: 409, status: 'price_missing', message: '目标平台未返回可校验的挂牌价格' };
    }
    if (cents(evaluatedPrice) < cents(rule.minPrice) || cents(evaluatedPrice) > cents(rule.maxPrice)) {
      return {
        ok: false, httpStatus: 409, status: 'price_out_of_range',
        message: `挂牌价格已变为 ￥${evaluatedPrice}，超出规则区间`,
        listing,
        evaluatedPrice,
      };
    }
    if (!isBuyableListing(listing, rule.priceMode)) {
      return { ok: false, httpStatus: 409, status: 'listing_unavailable', message: '该挂牌已不可购买或没有可核销权益' };
    }
    return { ok: true, listing, evaluatedPrice };
  }

  async prepare(source) {
    let rule;
    if (source.ruleId) {
      rule = await this.findRule(source.ruleId);
      if (!rule || !rule.enabled) {
        return { httpStatus: 409, body: { success: false, status: 'rule_unavailable', message: '下单规则不存在或已停用' } };
      }
    } else if (source.source === 'product') {
      rule = await this.findProductSource(source);
      if (!rule) {
        return { httpStatus: 409, body: { success: false, status: 'product_changed', message: '商品或细类已变化，请刷新商品页后重试' } };
      }
    } else {
      const monitor = await this.findMonitorSource(source);
      if (!monitor) {
        return { httpStatus: 409, body: { success: false, status: 'monitor_changed', message: '价格监控提醒已变更或停用，请刷新监控页面后重试' } };
      }
      rule = this.monitorRule(monitor);
    }
    const credentials = await this.ctx.service.connectionStore.getCredentialsForRole('order',
      rule.orderConnectionId || null);
    if (!credentials) {
      return { httpStatus: 409, body: { success: false, status: 'order_connection_required', message: '请先指定状态正常的下单账号' } };
    }
    const snapshot = await this.ctx.service.market.read(rule.assetId);
    if (!snapshot) {
      return { httpStatus: 409, body: { success: false, status: 'waiting_market_data', message: '尚未采集该商品行情，请先在价格监控中刷新' } };
    }
    const candidate = this.selectCandidate(rule, this.ctx.service.market.project(snapshot, rule.targetGoodsName, rule.priceMode));
    if (!candidate) {
      return { httpStatus: 409, body: { success: false, status: 'no_match', message: '当前监控行情中没有符合价格区间的挂牌' } };
    }
    const listingId = Number(candidate.goodsChainId || candidate.id);
    if (rule.productSnapshot && Number(rule.lastListingId) !== listingId) {
      return { httpStatus: 409, body: { success: false, status: 'listing_unavailable', message: '该具体挂牌已售出、冻结或已从在售列表移除' } };
    }
    // The monitor snapshot already enforces variant, buyability and the price
    // bounds, so build the attempt from it instead of re-reading the target
    // listing feed on every page load.
    const verified = {
      ok: true,
      listing: candidate,
      evaluatedPrice: this.candidatePrice(candidate, rule.priceMode),
    };
    const invite = await this.ctx.service.chinadepOrders.inviteStatus(credentials, rule.targetAssetId);
    if (!invite.ok && invite.status === 'target_auth_expired') {
      await this.ctx.service.connectionStore.markAuthExpired(credentials.mobile, invite.message);
      return { httpStatus: 401, body: { success: false, ...invite } };
    }

    const now = new Date();
    const expiresAt = new Date(now.getTime() + ATTEMPT_TTL_MS).toISOString();
    const attemptId = crypto.randomUUID();
    await this.run(`UPDATE order_attempts SET status = 'expired', updated_at = ?
      WHERE rule_id = ? AND asset_id = ? AND target_goods_name IS ?
        AND status = 'prepared'`,
    [now.toISOString(), rule.id, rule.assetId, verified.listing.goodsName]);
    await this.run(`INSERT INTO order_attempts
      (id, rule_id, order_connection_id, asset_id, target_goods_name, listing_id, token_id,
       seller_name, total_price, unit_price, remaining_count, price_mode, min_price, max_price,
       status, invite_bound, expires_at, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'prepared', ?, ?, ?, ?)`,
    [attemptId, rule.id, credentials.id, rule.assetId, verified.listing.goodsName,
      listingId, verified.listing.tokenId || null, verified.listing.customerName || null,
      verified.listing.listedPrice, verified.listing.unitPrice,
      verified.listing.remainingAssetCount, rule.priceMode, rule.minPrice, rule.maxPrice,
      invite.ok && invite.bound ? 1 : 0, expiresAt, now.toISOString(), now.toISOString()]);

    return {
      httpStatus: 200,
      body: {
        success: true,
        status: 'prepared',
        attempt: {
          id: attemptId,
          sourceType: source.ruleId ? 'rule' : 'alert',
          expiresAt,
          priceMode: rule.priceMode,
          currentPrice: verified.evaluatedPrice,
          minPrice: rule.minPrice,
          maxPrice: rule.maxPrice,
          orderConnectionMobile: credentials.mobile,
          assetName: rule.assetName,
          targetGoodsName: verified.listing.goodsName,
          listingId,
          tokenId: verified.listing.tokenId || null,
          sellerName: verified.listing.customerName || null,
          totalPrice: verified.listing.listedPrice,
          unitPrice: verified.listing.unitPrice,
          remainingCount: verified.listing.remainingAssetCount,
        },
        invite: invite.ok
          ? { known: true, bound: invite.bound }
          : { known: false, bound: false, message: invite.message },
      },
    };
  }

  async findAttempt(id) {
    return this.queryOne(`SELECT id, rule_id AS ruleId, order_connection_id AS orderConnectionId,
      asset_id AS assetId, target_goods_name AS targetGoodsName, listing_id AS listingId,
      token_id AS tokenId, seller_name AS sellerName, total_price AS totalPrice,
      unit_price AS unitPrice, remaining_count AS remainingCount, price_mode AS priceMode,
      min_price AS minPrice, max_price AS maxPrice, status, invite_bound AS inviteBound,
      target_order_id AS targetOrderId, pay_no AS payNo, payment_url AS paymentUrl,
      error_code AS errorCode, error_message AS errorMessage, expires_at AS expiresAt,
      submitted_at AS submittedAt, created_at AS createdAt, updated_at AS updatedAt
      FROM order_attempts WHERE id = ?`, [id]);
  }

  async updateAttempt(id, values) {
    const columns = {
      status: 'status', inviteBound: 'invite_bound', targetOrderId: 'target_order_id',
      payNo: 'pay_no', paymentUrl: 'payment_url', errorCode: 'error_code',
      errorMessage: 'error_message', submittedAt: 'submitted_at',
    };
    const sets = [];
    const params = [];
    for (const [ key, column ] of Object.entries(columns)) {
      if (values[key] === undefined) continue;
      sets.push(`${column} = ?`);
      params.push(values[key]);
    }
    sets.push('updated_at = ?');
    params.push(new Date().toISOString(), id);
    await this.run(`UPDATE order_attempts SET ${sets.join(', ')} WHERE id = ?`, params);
  }

  async activeAttempt(id, { allowSubmitting = false } = {}) {
    const attempt = await this.findAttempt(id);
    if (!attempt) return { error: { httpStatus: 404, body: { success: false, status: 'not_found', message: '待确认订单不存在' } } };
    const allowedStatus = attempt.status === 'prepared'
      || (allowSubmitting && attempt.status === 'submitting');
    if (!allowedStatus || Date.parse(attempt.expiresAt) <= Date.now()) {
      return { error: { httpStatus: 409, body: { success: false, status: 'attempt_expired', message: '确认订单已失效，请重新预演' } } };
    }
    const rule = Number(attempt.ruleId) > 0
      ? await this.findRule(attempt.ruleId)
      : (await this.findMonitorForAttempt(attempt)
        || await this.findProductSource({
          assetId: attempt.assetId,
          targetGoodsName: attempt.targetGoodsName,
          priceMode: attempt.priceMode,
          maxPrice: attempt.maxPrice,
          listingId: attempt.listingId,
        }));
    if (!rule || !rule.enabled) {
      return {
        error: {
          httpStatus: 409,
          body: {
            success: false,
            status: 'confirmation_source_unavailable',
            message: '下单规则或价格监控提醒已停用，请重新确认',
          },
        },
      };
    }
    const credentials = await this.ctx.service.connectionStore.getCredentialsForRole('order', attempt.orderConnectionId);
    if (!credentials) {
      return { error: { httpStatus: 409, body: { success: false, status: 'order_connection_required', message: '下单账号状态不可用' } } };
    }
    return { attempt, rule, credentials };
  }

  async sendInvite(id, validate) {
    const active = await this.activeAttempt(id);
    if (active.error) return active.error;
    const result = await this.ctx.service.chinadepOrders.sendInviteCode(
      active.credentials, active.rule.targetAssetId, validate);
    if (!result.ok) {
      if (result.status === 'target_auth_expired') {
        await this.ctx.service.connectionStore.markAuthExpired(active.credentials.mobile, result.message);
      }
      return { httpStatus: result.httpStatus || 422, body: { success: false, ...result } };
    }
    return { httpStatus: 200, body: { success: true, ...result } };
  }

  async bindInvite(id, tradeCode) {
    const active = await this.activeAttempt(id);
    if (active.error) return active.error;
    const result = await this.ctx.service.chinadepOrders.bindInviteCode(
      active.credentials, active.rule.targetAssetId, tradeCode);
    if (!result.ok) {
      if (result.status === 'target_auth_expired') {
        await this.ctx.service.connectionStore.markAuthExpired(active.credentials.mobile, result.message);
      }
      return { httpStatus: result.httpStatus || 422, body: { success: false, ...result } };
    }
    await this.updateAttempt(id, { inviteBound: 1 });
    return { httpStatus: 200, body: { success: true, ...result } };
  }

  scheduleRegistry() {
    if (!(this.app.orderExecutionSchedules instanceof Map)) this.app.orderExecutionSchedules = new Map();
    return this.app.orderExecutionSchedules;
  }

  async completeOrder(active, validate) {
    // The listing and price were verified when this short-lived attempt was
    // prepared. Submit immediately so another market-list request does not
    // delay a time-sensitive order. The cashier remains the final amount check.
    const result = await this.ctx.service.chinadepOrders.createOrder(
      active.credentials, active.attempt.listingId, validate);
    if (!result.ok) {
      const uncertain = result.status === 'upstream_unavailable' || result.status === 'uncertain_order_result';
      await this.updateAttempt(active.attempt.id, {
        status: uncertain ? 'result_unknown' : 'failed',
        errorCode: result.status,
        errorMessage: result.message,
      });
      await this.recordEvent(active.rule, active.attempt, uncertain ? 'order_result_unknown' : 'order_failed', result.message);
      return { httpStatus: result.httpStatus || 502, body: { success: false, ...result } };
    }

    let payment = { ok: false, status: 'payment_link_failed', message: '订单已创建，但收银台链接生成失败' };
    try {
      payment = await this.ctx.service.chinadepOrders.paymentUrl(
        active.credentials, result.orderId, result.payNo, active.attempt.listingId, result.payChannelId);
    } catch (error) {
      this.app.logger.warn('[order-execution] payment link failed after order creation: %s', error.message);
    }
    await this.updateAttempt(active.attempt.id, {
      status: payment.ok ? 'created' : 'created_payment_link_failed',
      targetOrderId: String(result.orderId),
      payNo: String(result.payNo),
      paymentUrl: payment.ok ? payment.url : null,
      errorCode: payment.ok ? null : payment.status,
      errorMessage: payment.ok ? null : payment.message,
    });
    await this.recordEvent(active.rule, active.attempt, 'order_created',
      payment.ok ? '订单已创建，等待用户支付' : '订单已创建，但收银台链接生成失败');
    const payChannelId = payment.ok
      ? (payment.payChannelId ?? result.payChannelId ?? null)
      : (result.payChannelId ?? null);
    const payChannelName = payment.ok && payment.payChannelName
      ? payment.payChannelName
      : (Number(payChannelId) === 5 ? '汇付支付' : (payChannelId ? '杉德支付' : null));
    return {
      httpStatus: 200,
      body: {
        success: true,
        status: payment.ok ? 'order_created' : 'order_created_payment_link_failed',
        orderId: result.orderId,
        payNo: result.payNo,
        payChannelId,
        payChannelName,
        paymentUrl: payment.ok ? payment.url : null,
        message: payment.ok ? `订单已创建，请前往${payChannelName || '收银台'}支付` : payment.message,
      },
    };
  }

  async submit(id, validate) {
    if (this.scheduleRegistry().has(id)) {
      return { httpStatus: 409, body: { success: false, status: 'already_scheduled', message: '该订单已有定时下单预约，请先取消预约' } };
    }
    const claimed = await this.run(`UPDATE order_attempts SET status = 'submitting', submitted_at = ?, updated_at = ?
      WHERE id = ? AND status = 'prepared' AND expires_at > ?`,
    [new Date().toISOString(), new Date().toISOString(), id, new Date().toISOString()]);
    if (claimed.changes !== 1) {
      return { httpStatus: 409, body: { success: false, status: 'attempt_not_submittable', message: '订单已提交或确认已失效，请不要重复操作' } };
    }
    const active = await this.activeAttempt(id, { allowSubmitting: true });
    if (active.error) {
      await this.updateAttempt(id, { status: 'invalidated', errorMessage: active.error.body.message });
      return active.error;
    }
    return this.completeOrder(active, validate);
  }

  async schedule(id, validate, scheduledAt, captchaValidUntil) {
    const scheduledMs = Date.parse(scheduledAt);
    const validUntilMs = Date.parse(captchaValidUntil);
    const now = Date.now();
    if (!Number.isFinite(scheduledMs) || !Number.isFinite(validUntilMs)) {
      return { httpStatus: 400, body: { success: false, status: 'invalid_request', message: '定时下单时间格式不正确' } };
    }
    if (scheduledMs < now + 1000) {
      return { httpStatus: 400, body: { success: false, status: 'schedule_too_soon', message: '定时下单时间至少需要晚于当前时间 1 秒' } };
    }
    if (validUntilMs <= scheduledMs) {
      return { httpStatus: 400, body: { success: false, status: 'captcha_expiry_invalid', message: '验证码有效期必须覆盖定时下单时刻' } };
    }
    if (validUntilMs > now + 10 * 60 * 1000) {
      return { httpStatus: 400, body: { success: false, status: 'captcha_expiry_too_long', message: '验证码有效期最长只能设置为 10 分钟' } };
    }
    const active = await this.activeAttempt(id);
    if (active.error) return active.error;
    if (!active.attempt.inviteBound) {
      return { httpStatus: 409, body: { success: false, status: 'invite_required', message: '请先绑定交易邀请码再预约下单' } };
    }
    if (scheduledMs > Date.parse(active.attempt.expiresAt)) {
      return { httpStatus: 409, body: { success: false, status: 'schedule_exceeds_attempt', message: '预约时间超出当前确认页有效期，请重新打开确认页' } };
    }
    const registry = this.scheduleRegistry();
    if (registry.has(id)) {
      return { httpStatus: 409, body: { success: false, status: 'already_scheduled', message: '该订单已经设置定时下单' } };
    }
    const entry = {
      validate,
      scheduledAt: new Date(scheduledMs).toISOString(),
      captchaValidUntil: new Date(validUntilMs).toISOString(),
      timer: null,
    };
    const timer = setTimeout(async () => {
      try {
        const ctx = typeof this.app.createAnonymousContext === 'function'
          ? this.app.createAnonymousContext()
          : this.ctx;
        await ctx.service.orderExecution.executeScheduled(id, entry);
      } catch (error) {
        this.app.logger.warn('[order-execution] scheduled order %s failed: %s', id, error.message);
      }
    }, Math.max(0, scheduledMs - now) + 10);
    if (typeof timer.unref === 'function') timer.unref();
    entry.timer = timer;
    registry.set(id, entry);
    return {
      httpStatus: 200,
      body: {
        success: true,
        status: 'scheduled',
        scheduledAt: entry.scheduledAt,
        captchaValidUntil: entry.captchaValidUntil,
        memoryOnly: true,
        message: '定时下单已预约；验证码和预约只在当前服务内存中保留',
      },
    };
  }

  async scheduleStatus(id) {
    const entry = this.scheduleRegistry().get(id);
    const attempt = await this.findAttempt(id);
    if (!attempt) {
      return { httpStatus: 404, body: { success: false, status: 'not_found', message: '待确认订单不存在' } };
    }
    return {
      httpStatus: 200,
      body: {
        success: true,
        scheduled: Boolean(entry),
        scheduledAt: entry ? entry.scheduledAt : null,
        captchaValidUntil: entry ? entry.captchaValidUntil : null,
        memoryOnly: true,
        attemptStatus: attempt.status,
        targetOrderId: attempt.targetOrderId || null,
        payNo: attempt.payNo || null,
        paymentUrl: attempt.paymentUrl || null,
        errorCode: attempt.errorCode || null,
        errorMessage: attempt.errorMessage || null,
      },
    };
  }

  async cancelSchedule(id) {
    const registry = this.scheduleRegistry();
    const entry = registry.get(id);
    if (!entry) {
      return { httpStatus: 409, body: { success: false, status: 'not_scheduled', message: '该订单没有定时下单预约' } };
    }
    clearTimeout(entry.timer);
    registry.delete(id);
    return { httpStatus: 200, body: { success: true, status: 'schedule_cancelled' } };
  }

  async executeScheduled(id, entry) {
    const registry = this.scheduleRegistry();
    if (registry.get(id) !== entry) {
      return { httpStatus: 409, body: { success: false, status: 'not_scheduled', message: '定时订单已取消或已被替换' } };
    }
    registry.delete(id);
    const attempt = await this.findAttempt(id);
    if (!attempt || attempt.status !== 'prepared') {
      return { httpStatus: 409, body: { success: false, status: 'not_scheduled', message: '定时订单不存在或已提交' } };
    }
    const now = new Date();
    if (now.getTime() < Date.parse(entry.scheduledAt)) {
      return { httpStatus: 409, body: { success: false, status: 'schedule_not_due', message: '定时下单时间尚未到达' } };
    }
    if (!entry.validate || now.getTime() > Date.parse(entry.captchaValidUntil)) {
      await this.updateAttempt(id, {
        status: 'failed', errorCode: 'captcha_expired',
        errorMessage: '预约时保存的图形验证码已超过有效期',
      });
      return { httpStatus: 409, body: { success: false, status: 'captcha_expired', message: '图形验证码已超过有效期，请重新验证并预约' } };
    }
    const claimed = await this.run(`UPDATE order_attempts SET status = 'submitting', submitted_at = ?, updated_at = ?
      WHERE id = ? AND status = 'prepared' AND expires_at > ?`,
    [now.toISOString(), now.toISOString(), id, now.toISOString()]);
    if (claimed.changes !== 1) {
      return { httpStatus: 409, body: { success: false, status: 'attempt_not_submittable', message: '定时订单已执行、被取消或确认已失效' } };
    }
    const active = await this.activeAttempt(id, { allowSubmitting: true });
    if (active.error) {
      await this.updateAttempt(id, { status: 'invalidated', errorMessage: active.error.body.message });
      return active.error;
    }
    return this.completeOrder(active, entry.validate);
  }

  async recordEvent(rule, attempt, status, message, price = null) {
    const evaluatedPrice = Number.isFinite(price)
      ? price
      : (rule.priceMode === 'unit' ? attempt.unitPrice : attempt.totalPrice);
    await this.run(`INSERT INTO order_rule_events
      (rule_id, status, dry_run, asset_id, target_goods_name, listing_id, token_id, price,
       price_mode, fingerprint, message, created_at)
      VALUES (?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [rule.id, status, rule.assetId, attempt.targetGoodsName, attempt.listingId,
      attempt.tokenId, evaluatedPrice, rule.priceMode,
      `${attempt.listingId}:${cents(evaluatedPrice)}`, message, new Date().toISOString()]);
  }
}

module.exports = OrderExecutionService;
