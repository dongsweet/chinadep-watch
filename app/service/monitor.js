'use strict';

const { Service } = require('egg');
const { normalizeTargetGoodsName } = require('../lib/variant-scope');

const DEFAULT_INTERVAL_SECONDS = 5;
const MIN_INTERVAL_SECONDS = 5;
// The scheduler ticks every second. A tolerance larger than the tick would let a
// 5-second rule fire noticeably early, so only absorb sub-tick clock drift.
const DUE_TOLERANCE_MS = 250;
const CHECK_LOCK_NAME = 'market_price_scan';
const CHECK_LOCK_TTL_MS = 15 * 60 * 1000;

function isDue(monitor, now, force, toleranceMs = DUE_TOLERANCE_MS) {
  if (force || !monitor.lastCheckedAt) return true;
  const lastCheckedAt = Date.parse(monitor.lastCheckedAt);
  if (!Number.isFinite(lastCheckedAt)) return true;
  const intervalSeconds = Number.isInteger(monitor.intervalSeconds) ? monitor.intervalSeconds : DEFAULT_INTERVAL_SECONDS;
  const dueAt = lastCheckedAt + intervalSeconds * 1000 - toleranceMs;
  return now >= dueAt;
}

function activeAlerts(monitors) {
  return monitors.filter(item => item.enabled && item.alertActive).map(item => ({
    id: item.id,
    assetId: item.assetId,
    assetName: item.assetName,
    targetGoodsName: item.targetGoodsName,
    priceMode: item.priceMode,
    currentPrice: item.currentPrice,
    thresholdPrice: item.thresholdPrice,
    lastAlertAt: item.lastAlertAt,
    monitorId: item.id,
    orderPriceMode: item.priceMode,
    orderThresholdPrice: item.thresholdPrice,
  }));
}

function latestCheckAt(monitors) {
  return monitors.reduce((latest, monitor) => {
    if (!monitor.lastCheckedAt || (latest && monitor.lastCheckedAt <= latest)) return latest;
    return monitor.lastCheckedAt;
  }, null);
}

class MonitorService extends Service {
  async list({ includeDisabled = true } = {}) {
    const params = [];
    const where = includeDisabled ? '' : 'WHERE m.enabled = 1';
    return new Promise((resolve, reject) => {
      this.app.database.all(`SELECT m.id, m.asset_id AS assetId, m.target_goods_name AS targetGoodsName,
        m.threshold_price AS thresholdPrice, m.price_mode AS priceMode,
        m.interval_seconds AS intervalSeconds,
        m.enabled, m.current_price AS currentPrice, m.last_checked_at AS lastCheckedAt,
        m.alert_active AS alertActive, m.last_alert_at AS lastAlertAt,
        m.created_at AS createdAt, m.updated_at AS updatedAt,
        a.target_asset_id AS targetAssetId, a.name AS assetName, a.cover_url AS coverUrl,
        a.trade_board AS tradeBoard, c.mobile AS connectionMobile
        FROM asset_monitors m JOIN target_assets a ON a.id = m.asset_id
        LEFT JOIN target_connections c ON c.id = a.target_connection_id
        ${where} ORDER BY m.enabled DESC, m.created_at DESC, m.id DESC`, params, (error, rows) => {
        if (error) return reject(error);
        resolve(rows.map(row => ({
          ...row,
          intervalSeconds: Number.isInteger(row.intervalSeconds) ? row.intervalSeconds : DEFAULT_INTERVAL_SECONDS,
          enabled: Boolean(row.enabled),
          alertActive: Boolean(row.alertActive),
        })));
      });
    });
  }

  async findAsset(assetId) {
    return new Promise((resolve, reject) => {
      this.app.database.get('SELECT id, name FROM target_assets WHERE id = ?', [assetId], (error, row) => error ? reject(error) : resolve(row));
    });
  }

  async validateVariant(assetId, targetGoodsName) {
    if (targetGoodsName === null) return true;
    return new Promise((resolve, reject) => {
      this.app.database.get('SELECT id FROM asset_variants WHERE asset_id = ? AND target_goods_name = ?',
        [assetId, targetGoodsName], (error, row) => error ? reject(error) : resolve(Boolean(row)));
    });
  }

  async create({ assetId, targetGoodsName, thresholdPrice, priceMode, intervalSeconds }) {
    const asset = await this.findAsset(assetId);
    if (!asset) return { httpStatus: 404, body: { success: false, status: 'not_found', message: '资产不存在' } };
    if (!await this.validateVariant(assetId, targetGoodsName)) {
      return { httpStatus: 400, body: { success: false, status: 'invalid_variant', message: '所选细类不存在，请重新同步商品目录' } };
    }
    const now = new Date().toISOString();
    try {
      await new Promise((resolve, reject) => {
        this.app.database.run(`INSERT INTO asset_monitors
          (asset_id, target_goods_name, threshold_price, price_mode, interval_seconds, enabled, current_price, alert_active, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, 1, NULL, 0, ?, ?)`,
        [assetId, targetGoodsName, thresholdPrice, priceMode, intervalSeconds, now, now], error => error ? reject(error) : resolve());
      });
    } catch (error) {
      if (String(error.message).includes('UNIQUE')) {
        return { httpStatus: 409, body: { success: false, status: 'already_exists', message: '该商品范围已经添加监控' } };
      }
      throw error;
    }
    const monitors = await this.list();
    return {
      httpStatus: 201,
      body: {
        success: true,
        status: 'created',
        monitor: monitors.find(item => item.assetId === assetId && item.targetGoodsName === targetGoodsName),
      },
    };
  }

  async update(id, { enabled, targetGoodsName, thresholdPrice, priceMode, intervalSeconds }) {
    const changes = [];
    const params = [];
    let refreshPrice = false;
    if (targetGoodsName !== undefined) {
      const current = await new Promise((resolve, reject) => {
        this.app.database.get('SELECT asset_id AS assetId FROM asset_monitors WHERE id = ?', [id],
          (error, row) => error ? reject(error) : resolve(row));
      });
      if (!current) return { httpStatus: 404, body: { success: false, status: 'not_found', message: '监控不存在' } };
      if (!await this.validateVariant(current.assetId, targetGoodsName)) {
        return { httpStatus: 400, body: { success: false, status: 'invalid_variant', message: '所选细类不存在' } };
      }
      changes.push('target_goods_name = ?');
      params.push(targetGoodsName);
      refreshPrice = true;
    }
    if (typeof enabled === 'boolean') { changes.push('enabled = ?'); params.push(enabled ? 1 : 0); }
    if (typeof thresholdPrice === 'number') {
      changes.push('threshold_price = ?');
      params.push(thresholdPrice);
      refreshPrice = true;
    }
    if (typeof priceMode === 'string') {
      changes.push('price_mode = ?');
      params.push(priceMode);
      refreshPrice = true;
    }
    if (typeof intervalSeconds === 'number') { changes.push('interval_seconds = ?'); params.push(intervalSeconds); }
    if (refreshPrice) changes.push('current_price = NULL', 'alert_active = 0', 'last_checked_at = NULL');
    if (!changes.length) return { httpStatus: 400, body: { success: false, status: 'invalid_request', message: '请提供 enabled、thresholdPrice、priceMode 或 intervalSeconds' } };
    changes.push('updated_at = ?'); params.push(new Date().toISOString(), id);
    const result = await new Promise((resolve, reject) => {
      this.app.database.run(`UPDATE asset_monitors SET ${changes.join(', ')} WHERE id = ?`, params, function(error) {
        if (error) return reject(error);
        resolve({ changes: this.changes });
      });
    });
    if (!result.changes) return { httpStatus: 404, body: { success: false, status: 'not_found', message: '监控不存在' } };
    const monitors = await this.list();
    return { httpStatus: 200, body: { success: true, status: 'updated', monitor: monitors.find(item => item.id === id) || null } };
  }

  async remove(id) {
    const result = await new Promise((resolve, reject) => {
      this.app.database.run('DELETE FROM asset_monitors WHERE id = ?', [id], function(error) {
        if (error) return reject(error);
        resolve({ changes: this.changes });
      });
    });
    if (!result.changes) return { httpStatus: 404, body: { success: false, status: 'not_found', message: '监控不存在' } };
    return { httpStatus: 200, body: { success: true, status: 'deleted' } };
  }

  async updateCheck(id, currentPrice, checkedAt, isBelow, lastAlertAt) {
    await new Promise((resolve, reject) => {
      this.app.database.run(`UPDATE asset_monitors SET current_price = ?, last_checked_at = ?,
        alert_active = ?, last_alert_at = ?, updated_at = ? WHERE id = ?`,
      [currentPrice, checkedAt, isBelow ? 1 : 0, lastAlertAt, checkedAt, id], error => error ? reject(error) : resolve());
    });
  }

  async updateCheckAttempt(id, checkedAt) {
    await new Promise((resolve, reject) => {
      this.app.database.run('UPDATE asset_monitors SET last_checked_at = ?, updated_at = ? WHERE id = ?',
        [checkedAt, checkedAt, id], error => error ? reject(error) : resolve());
    });
  }

  async acquireCheckLock(lockedAt) {
    const staleBefore = new Date(Date.parse(lockedAt) - CHECK_LOCK_TTL_MS).toISOString();
    const result = await new Promise((resolve, reject) => {
      this.app.database.run(`INSERT INTO monitor_check_locks (name, locked_at) VALUES (?, ?)
        ON CONFLICT(name) DO UPDATE SET locked_at = excluded.locked_at
        WHERE monitor_check_locks.locked_at < ?`,
      [CHECK_LOCK_NAME, lockedAt, staleBefore], function(error) {
        if (error) return reject(error);
        resolve({ changes: this.changes });
      });
    });
    return result.changes === 1;
  }

  async releaseCheckLock() {
    await new Promise((resolve, reject) => {
      this.app.database.run('DELETE FROM monitor_check_locks WHERE name = ?', [CHECK_LOCK_NAME],
        error => error ? reject(error) : resolve());
    });
  }

  async status() {
    const monitors = await this.list();
    return {
      monitors,
      alerts: activeAlerts(monitors),
      lastCheckedAt: latestCheckAt(monitors),
    };
  }

  async check({ force = false } = {}) {
    if (!force && this.ctx.service.marketSchedule
      && !await this.ctx.service.marketSchedule.isOpen()) {
      return {
        ...await this.status(),
        checkedAt: null,
        checkedMonitorCount: 0,
        failedMonitorCount: 0,
        skipped: true,
        outsideMarketHours: true,
      };
    }
    const checkedAt = new Date().toISOString();
    if (!await this.acquireCheckLock(checkedAt)) {
      return {
        ...await this.status(),
        checkedAt: null,
        checkedMonitorCount: 0,
        failedMonitorCount: 0,
        skipped: true,
      };
    }
    try {
      const monitors = await this.list({ includeDisabled: false });
      const checkedAtMs = Date.parse(checkedAt);
      const dueMonitors = monitors.filter(monitor => isDue(monitor, checkedAtMs, force));
      const assetIds = [ ...new Set(dueMonitors.map(monitor => monitor.assetId)) ];
      const marketSnapshots = new Map();
      for (const assetId of assetIds) {
        marketSnapshots.set(assetId, await this.ctx.service.market.refresh(assetId));
      }
      let failedMonitorCount = 0;
      for (const monitor of dueMonitors) {
        const marketSnapshot = marketSnapshots.get(monitor.assetId);
        if (!marketSnapshot || !marketSnapshot.ok) {
          failedMonitorCount += 1;
          if (marketSnapshot && marketSnapshot.status === 'target_auth_expired') {
            await this.updateCheck(monitor.id, null, checkedAt, false, null);
          } else {
            await this.updateCheckAttempt(monitor.id, checkedAt);
          }
          continue;
        }
        const snapshot = this.ctx.service.market.project(marketSnapshot, monitor.targetGoodsName, monitor.priceMode);
        const currentPrice = monitor.priceMode === 'unit' ? snapshot.unitPrice : snapshot.totalPrice;
        const isBelow = currentPrice !== null && currentPrice < monitor.thresholdPrice;
        const shouldNotify = isBelow && !monitor.alertActive;
        const lastAlertAt = isBelow && !monitor.alertActive ? checkedAt : monitor.lastAlertAt;
        await this.updateCheck(monitor.id, currentPrice, checkedAt, isBelow, lastAlertAt);
        if (shouldNotify && this.ctx.service.notification && this.ctx.service.notification.notifyMonitorAlert) {
          try {
            const notification = await this.ctx.service.notification.notifyMonitorAlert({
              monitorId: monitor.id,
              assetId: monitor.assetId,
              assetName: monitor.assetName,
              targetGoodsName: monitor.targetGoodsName,
              priceMode: monitor.priceMode,
              currentPrice,
              thresholdPrice: monitor.thresholdPrice,
            });
            if (notification && !notification.ok) {
              this.ctx.logger.warn('[monitor] notification was not sent: %s', notification.message || notification.status || 'unknown error');
            }
          } catch (error) {
            this.ctx.logger.warn('[monitor] notification failed: %s', error.message);
          }
        }
      }
      return {
        ...await this.status(),
        checkedAt: dueMonitors.length ? checkedAt : null,
        checkedMonitorCount: dueMonitors.length,
        failedMonitorCount,
        skipped: false,
      };
    } finally {
      await this.releaseCheckLock();
    }
  }
}

module.exports = MonitorService;
module.exports.isDue = isDue;
module.exports.DEFAULT_INTERVAL_SECONDS = DEFAULT_INTERVAL_SECONDS;
module.exports.MIN_INTERVAL_SECONDS = MIN_INTERVAL_SECONDS;
