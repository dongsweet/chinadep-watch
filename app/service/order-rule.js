'use strict';

const { Service } = require('egg');

const CHECK_LOCK_NAME = 'auto_order_scan';
const CHECK_LOCK_TTL_MS = 15 * 60 * 1000;
const SNAPSHOT_GRACE_SECONDS = 90;

function cents(value) {
  return Number.isFinite(value) ? Math.round(value * 100) : null;
}

function candidatePrice(row, priceMode) {
  return priceMode === 'unit' ? row.unitPrice : row.listedPrice;
}

class OrderRuleService extends Service {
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

  async list() {
    const rows = await this.queryAll(`SELECT r.id, r.asset_id AS assetId, r.target_goods_name AS targetGoodsName,
      r.price_mode AS priceMode, r.min_price AS minPrice, r.max_price AS maxPrice,
      r.order_connection_id AS orderConnectionId,
      r.enabled, r.dry_run AS dryRun, r.daily_limit AS dailyLimit,
      r.cooldown_seconds AS cooldownSeconds, r.current_price AS currentPrice,
      r.last_checked_at AS lastCheckedAt, r.last_matched_at AS lastMatchedAt,
      r.last_listing_id AS lastListingId, r.last_status AS lastStatus,
      r.last_fingerprint AS lastFingerprint, r.created_at AS createdAt, r.updated_at AS updatedAt,
      a.target_asset_id AS targetAssetId, a.name AS assetName, a.cover_url AS coverUrl,
      c.mobile AS orderConnectionMobile
      FROM order_rules r JOIN target_assets a ON a.id = r.asset_id
      LEFT JOIN target_connections c ON c.id = r.order_connection_id
      ORDER BY r.enabled DESC, r.updated_at DESC, r.id DESC`);
    const monitors = await this.queryAll(`SELECT id, asset_id AS assetId,
      target_goods_name AS targetGoodsName, interval_seconds AS intervalSeconds
      FROM asset_monitors WHERE enabled = 1 ORDER BY interval_seconds, id`);
    const snapshotTimes = new Map();
    return Promise.all(rows.map(async row => {
      const coverage = monitors.filter(monitor =>
        monitor.assetId === row.assetId
        && (row.targetGoodsName === null || monitor.targetGoodsName === null
          || monitor.targetGoodsName === row.targetGoodsName));
      if (!snapshotTimes.has(row.assetId)) {
        snapshotTimes.set(row.assetId, await this.ctx.service.market.snapshotState(row.assetId));
      }
      const market = snapshotTimes.get(row.assetId);
      return {
        ...row,
        enabled: Boolean(row.enabled),
        dryRun: Boolean(row.dryRun),
        dailyLimit: Number.isInteger(row.dailyLimit) ? row.dailyLimit : 1,
        cooldownSeconds: Number.isInteger(row.cooldownSeconds) ? row.cooldownSeconds : 300,
        marketMonitorCount: coverage.length,
        marketIntervalSeconds: coverage.length
          ? Math.min(...coverage.map(monitor => Number(monitor.intervalSeconds) || 120))
          : null,
        marketSnapshotAt: market.fetchedAt,
        marketSnapshotAgeSeconds: market.ageSeconds,
        marketSnapshotListings: market.listingCount,
      };
    }));
  }

  async findMonitorCoverage(assetId, targetGoodsName) {
    return this.queryAll(`SELECT id, interval_seconds AS intervalSeconds
      FROM asset_monitors WHERE enabled = 1 AND asset_id = ?
        AND (target_goods_name = ? OR target_goods_name IS NULL OR ? IS NULL)
      ORDER BY interval_seconds, id`, [assetId, targetGoodsName, targetGoodsName]);
  }

  async findAsset(assetId) {
    return this.queryOne('SELECT id, name FROM target_assets WHERE id = ?', [assetId]);
  }

  async validateVariant(assetId, targetGoodsName) {
    if (targetGoodsName === null) return true;
    return Boolean(await this.queryOne('SELECT id FROM asset_variants WHERE asset_id = ? AND target_goods_name = ?',
      [assetId, targetGoodsName]));
  }

  async findScopeConflict(assetId, targetGoodsName, excludeId = null) {
    const rules = await this.queryAll(`SELECT id, target_goods_name AS targetGoodsName FROM order_rules
      WHERE asset_id = ? AND enabled = 1 AND (? IS NULL OR id <> ?)`, [assetId, excludeId, excludeId]);
    return rules.find(rule => rule.targetGoodsName === null || targetGoodsName === null || rule.targetGoodsName === targetGoodsName) || null;
  }

  async create(input) {
    const asset = await this.findAsset(input.assetId);
    if (!asset) return { httpStatus: 404, body: { success: false, status: 'not_found', message: '资产不存在' } };
    if (!await this.validateVariant(input.assetId, input.targetGoodsName)) {
      return { httpStatus: 400, body: { success: false, status: 'invalid_variant', message: '所选细类不存在' } };
    }
    const coverage = await this.findMonitorCoverage(input.assetId, input.targetGoodsName);
    if (!coverage.length) {
      return { httpStatus: 422, body: { success: false, status: 'monitor_required', message: '该商品范围没有启用的价格监控，请先创建或启用对应监控' } };
    }
    if (input.enabled) {
      const conflict = await this.findScopeConflict(input.assetId, input.targetGoodsName);
      if (conflict) {
        return { httpStatus: 409, body: { success: false, status: 'scope_conflict', message: '该商品已有启用的下单规则，不能设置重叠的细类范围' } };
      }
    }
    const now = new Date().toISOString();
    try {
      const result = await this.run(`INSERT INTO order_rules
        (asset_id, target_goods_name, price_mode, min_price, max_price,
         order_connection_id, enabled, dry_run, daily_limit, cooldown_seconds, last_status, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
      [input.assetId, input.targetGoodsName, input.priceMode, input.minPrice, input.maxPrice,
        input.orderConnectionId, input.enabled ? 1 : 0,
        input.dryRun ? 1 : 0, input.dailyLimit, input.cooldownSeconds, now, now]);
      return { httpStatus: 201, body: { success: true, status: 'created', id: result.lastID } };
    } catch (error) {
      if (String(error.message).includes('UNIQUE')) {
        return { httpStatus: 409, body: { success: false, status: 'already_exists', message: '该商品范围的规则已存在' } };
      }
      throw error;
    }
  }

  async update(id, changes) {
    const current = await this.queryOne(`SELECT id, asset_id AS assetId, target_goods_name AS targetGoodsName,
      enabled FROM order_rules WHERE id = ?`, [id]);
    if (!current) return { httpStatus: 404, body: { success: false, status: 'not_found', message: '下单规则不存在' } };
    const assetId = changes.assetId === undefined ? current.assetId : changes.assetId;
    const targetGoodsName = changes.targetGoodsName === undefined ? current.targetGoodsName : changes.targetGoodsName;
    if (!await this.validateVariant(assetId, targetGoodsName)) {
      return { httpStatus: 400, body: { success: false, status: 'invalid_variant', message: '所选细类不存在' } };
    }
    const willBeEnabled = changes.enabled === undefined ? Boolean(current.enabled) : changes.enabled;
    if (willBeEnabled) {
      const coverage = await this.findMonitorCoverage(assetId, targetGoodsName);
      if (!coverage.length) {
        return { httpStatus: 422, body: { success: false, status: 'monitor_required', message: '该商品范围没有启用的价格监控，请先创建或启用对应监控' } };
      }
      const conflict = await this.findScopeConflict(assetId, targetGoodsName, id);
      if (conflict) {
        return { httpStatus: 409, body: { success: false, status: 'scope_conflict', message: '该商品已有启用的重叠下单规则' } };
      }
    }
    const columns = {
      assetId: 'asset_id', targetGoodsName: 'target_goods_name', priceMode: 'price_mode',
      minPrice: 'min_price', maxPrice: 'max_price',
      orderConnectionId: 'order_connection_id', enabled: 'enabled', dryRun: 'dry_run',
      dailyLimit: 'daily_limit', cooldownSeconds: 'cooldown_seconds',
    };
    const sets = [];
    const params = [];
    for (const [ key, column ] of Object.entries(columns)) {
      if (changes[key] === undefined) continue;
      sets.push(`${column} = ?`);
      params.push(typeof changes[key] === 'boolean' ? (changes[key] ? 1 : 0) : changes[key]);
    }
    if (!sets.length) return { httpStatus: 400, body: { success: false, status: 'invalid_request', message: '没有可更新的字段' } };
    sets.push('last_checked_at = NULL', 'last_status = ?', 'updated_at = ?');
    params.push('pending', new Date().toISOString(), id);
    await this.run(`UPDATE order_rules SET ${sets.join(', ')} WHERE id = ?`, params);
    return { httpStatus: 200, body: { success: true, status: 'updated', id } };
  }

  async remove(id) {
    await this.run('BEGIN IMMEDIATE');
    try {
      await this.run('DELETE FROM order_rule_events WHERE rule_id = ?', [id]);
      const result = await this.run('DELETE FROM order_rules WHERE id = ?', [id]);
      await this.run('COMMIT');
      if (!result.changes) return { httpStatus: 404, body: { success: false, status: 'not_found', message: '下单规则不存在' } };
      return { httpStatus: 200, body: { success: true, status: 'deleted' } };
    } catch (error) {
      try { await this.run('ROLLBACK'); } catch (rollbackError) { /* preserve the original delete error */ }
      throw error;
    }
  }

  async events(ruleId, limit = 20) {
    return this.queryAll(`SELECT id, rule_id AS ruleId, status, dry_run AS dryRun, asset_id AS assetId,
      target_goods_name AS targetGoodsName, listing_id AS listingId, token_id AS tokenId,
      price, price_mode AS priceMode, fingerprint, message, created_at AS createdAt
      FROM order_rule_events WHERE rule_id = ? ORDER BY id DESC LIMIT ?`, [ruleId, limit]);
  }

  async status() {
    return {
      rules: await this.list(),
      events: await this.queryAll(`SELECT id, rule_id AS ruleId, status, dry_run AS dryRun,
        target_goods_name AS targetGoodsName, listing_id AS listingId, token_id AS tokenId,
        price, price_mode AS priceMode, message, created_at AS createdAt
        FROM order_rule_events WHERE rule_id > 0 ORDER BY id DESC LIMIT 100`),
    };
  }

  async acquireLock(checkedAt) {
    const staleBefore = new Date(Date.parse(checkedAt) - CHECK_LOCK_TTL_MS).toISOString();
    const result = await this.run(`INSERT INTO monitor_check_locks (name, locked_at) VALUES (?, ?)
      ON CONFLICT(name) DO UPDATE SET locked_at = excluded.locked_at
      WHERE monitor_check_locks.locked_at < ?`, [CHECK_LOCK_NAME, checkedAt, staleBefore]);
    return result.changes === 1;
  }

  async releaseLock() {
    await this.run('DELETE FROM monitor_check_locks WHERE name = ?', [CHECK_LOCK_NAME]);
  }

  async updateState(ruleId, values) {
    const sets = [];
    const params = [];
    for (const [ key, value ] of Object.entries(values)) {
      sets.push(`${key} = ?`);
      params.push(value);
    }
    sets.push('updated_at = ?');
    params.push(new Date().toISOString(), ruleId);
    await this.run(`UPDATE order_rules SET ${sets.join(', ')} WHERE id = ?`, params);
  }

  async recordEvent(rule, candidate, status, message, fingerprint = null) {
    await this.run(`INSERT INTO order_rule_events
      (rule_id, status, dry_run, asset_id, target_goods_name, listing_id, token_id, price,
       price_mode, fingerprint, message, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [rule.id, status, rule.dryRun ? 1 : 0, rule.assetId, candidate?.goodsName || null,
      candidate?.goodsChainId || candidate?.id || null, candidate?.tokenId || null,
      candidate?.evaluatedPrice ?? null, rule.priceMode, fingerprint, message || null,
      new Date().toISOString()]);
  }

  async dailyMatchCount(ruleId) {
    const row = await this.queryOne(`SELECT COUNT(*) AS count FROM order_rule_events
      WHERE rule_id = ? AND status IN ('dry_run_match', 'live_order_not_available')
      AND created_at >= ?`, [ruleId, new Date(new Date().setUTCHours(0, 0, 0, 0)).toISOString()]);
    return Number(row?.count) || 0;
  }

  async check({ force = false } = {}) {
    if (!force && this.ctx.service.marketSchedule
      && !await this.ctx.service.marketSchedule.isOpen()) {
      return {
        checkedRuleCount: 0,
        matchedCount: 0,
        failedRuleCount: 0,
        skipped: true,
        outsideMarketHours: true,
      };
    }
    const checkedAt = new Date().toISOString();
    if (!await this.acquireLock(checkedAt)) {
      return { checkedRuleCount: 0, matchedCount: 0, failedRuleCount: 0, skipped: true };
    }
    try {
      const rules = (await this.list()).filter(rule => rule.enabled);
      let matchedCount = 0;
      let failedRuleCount = 0;
      const marketSnapshots = new Map();
      for (const rule of rules) {
        try {
          const orderCredentials = await this.ctx.service.connectionStore.getCredentialsForRole('order', rule.orderConnectionId);
          if (!orderCredentials) {
            await this.updateState(rule.id, { last_checked_at: checkedAt, last_status: 'order_connection_required' });
            continue;
          }
          if (!rule.marketMonitorCount) {
            await this.updateState(rule.id, { last_checked_at: checkedAt, last_status: 'monitor_required' });
            continue;
          }
          if (!marketSnapshots.has(rule.assetId)) {
            marketSnapshots.set(rule.assetId, await this.ctx.service.market.read(rule.assetId));
          }
          const marketSnapshot = marketSnapshots.get(rule.assetId);
          if (!marketSnapshot) {
            await this.updateState(rule.id, { last_checked_at: checkedAt, last_status: 'waiting_market_data' });
            continue;
          }
          const snapshotAge = Math.max(0, (Date.parse(checkedAt) - Date.parse(marketSnapshot.fetchedAt)) / 1000);
          const maxAge = rule.marketIntervalSeconds + SNAPSHOT_GRACE_SECONDS;
          if (!force && snapshotAge > maxAge) {
            await this.updateState(rule.id, { last_checked_at: checkedAt, last_status: 'market_snapshot_stale' });
            continue;
          }
          const snapshot = this.ctx.service.market.project(marketSnapshot, rule.targetGoodsName, rule.priceMode);
          const candidates = (snapshot.listings || []).map(row => ({ ...row, evaluatedPrice: candidatePrice(row, rule.priceMode) }))
            .filter(row => Number.isFinite(row.evaluatedPrice));
          const minCents = cents(rule.minPrice);
          const maxCents = cents(rule.maxPrice);
          const inRange = candidates.filter(row => {
            const value = cents(row.evaluatedPrice);
            return value !== null && value >= minCents && value <= maxCents;
          }).sort((a, b) => a.evaluatedPrice - b.evaluatedPrice);
          const candidate = inRange[0] || null;
          if (!candidate) {
            await this.updateState(rule.id, {
              last_checked_at: checkedAt, current_price: null, last_listing_id: null,
              last_status: 'no_match', last_fingerprint: null,
            });
            continue;
          }
          matchedCount += 1;
          const fingerprint = `${candidate.goodsChainId || candidate.id}:${candidate.goodsName}:${cents(candidate.evaluatedPrice)}`;
          const message = `预演命中：${rule.assetName} / ${candidate.goodsName}，${rule.priceMode === 'unit' ? '单价' : '总价'} ￥${candidate.evaluatedPrice}`;
          if (rule.dryRun) {
            const recent = rule.lastFingerprint === fingerprint
              && rule.lastMatchedAt
              && Date.parse(checkedAt) - Date.parse(rule.lastMatchedAt) < Math.max(0, rule.cooldownSeconds * 1000);
            const dailyCount = await this.dailyMatchCount(rule.id);
            if (!recent && dailyCount < rule.dailyLimit) {
              await this.recordEvent(rule, candidate, 'dry_run_match', message, fingerprint);
              if (this.ctx.service.notification && this.ctx.service.notification.notifyOrderPreview) {
                await this.ctx.service.notification.notifyOrderPreview({
                  assetName: rule.assetName,
                  targetGoodsName: candidate.goodsName,
                  priceMode: rule.priceMode,
                  currentPrice: candidate.evaluatedPrice,
                  minPrice: rule.minPrice,
                  maxPrice: rule.maxPrice,
                  listingId: candidate.goodsChainId || candidate.id,
                  tokenId: candidate.tokenId,
                });
              }
            }
            await this.updateState(rule.id, {
              last_checked_at: checkedAt, current_price: candidate.evaluatedPrice,
              last_matched_at: checkedAt, last_listing_id: candidate.goodsChainId || candidate.id,
              last_status: recent ? 'dry_run_cooldown' : (dailyCount >= rule.dailyLimit ? 'daily_limit_reached' : 'dry_run_match'),
              last_fingerprint: fingerprint,
            });
          } else {
            await this.recordEvent(rule, candidate, 'live_order_confirmation_required',
              '规则已命中，需要用户进入确认页完成邀请码和图形验证后才能创建订单', fingerprint);
            await this.updateState(rule.id, {
              last_checked_at: checkedAt, current_price: candidate.evaluatedPrice,
              last_matched_at: checkedAt, last_listing_id: candidate.goodsChainId || candidate.id,
              last_status: 'live_order_confirmation_required', last_fingerprint: fingerprint,
            });
          }
        } catch (error) {
          failedRuleCount += 1;
          await this.updateState(rule.id, { last_checked_at: checkedAt, last_status: 'failed' });
          if (this.app.logger) this.app.logger.warn('[order-rule] rule %s failed: %s', rule.id, error.message);
        }
      }
      return { checkedRuleCount: rules.length, matchedCount, failedRuleCount, skipped: false };
    } finally {
      await this.releaseLock();
    }
  }
}

module.exports = OrderRuleService;
