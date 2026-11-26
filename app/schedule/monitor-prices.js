'use strict';

const { Subscription } = require('egg');

class MonitorPrices extends Subscription {
  static get schedule() {
    return {
      type: 'worker',
      interval: '1m',
      immediate: true,
    };
  }

  async subscribe() {
    try {
      const results = await this.ctx.service.chinadepAssets.verifyAllConnections();
      const expired = results.filter(item => item.status === 'target_auth_expired').length;
      this.ctx.logger.info('[monitor-prices] checked %d connection(s), %d expired', results.length, expired);
    } catch (error) {
      this.ctx.logger.error('[monitor-prices] connection health check failed: %s', error.stack || error.message);
    }
    try {
      const result = await this.ctx.service.monitor.check();
      if (result.skipped || !result.checkedMonitorCount) return;
      this.ctx.logger.info('[monitor-prices] checked %d rule(s), %d failed', result.checkedMonitorCount, result.failedMonitorCount);
    } catch (error) {
      this.ctx.logger.error('[monitor-prices] background check failed: %s', error.stack || error.message);
    }
  }
}

module.exports = MonitorPrices;
