'use strict';

const { Subscription } = require('egg');

class MonitorPrices extends Subscription {
  static get schedule() {
    return {
      type: 'worker',
      interval: '1s',
      immediate: true,
    };
  }

  async subscribe() {
    const marketSchedule = await this.ctx.service.marketSchedule.status();
    if (!marketSchedule.open) {
      if (this.ctx.logger && this.ctx.logger.debug) {
        this.ctx.logger.debug('[monitor-prices] outside market hours (%s %s-%s), skipped', marketSchedule.localTime, marketSchedule.startTime, marketSchedule.endTime);
      }
      return;
    }
    try {
      const result = await this.ctx.service.monitor.check();
      if (!result.skipped && result.checkedMonitorCount) {
        this.ctx.logger.info('[monitor-prices] checked %d rule(s), %d failed', result.checkedMonitorCount, result.failedMonitorCount);
      }
    } catch (error) {
      this.ctx.logger.error('[monitor-prices] background check failed: %s', error.stack || error.message);
    }
    try {
      const result = await this.ctx.service.orderRule.check();
      if (!result.skipped && result.checkedRuleCount) {
        this.ctx.logger.info('[monitor-prices] checked %d order rule(s), %d matched', result.checkedRuleCount, result.matchedCount);
      }
    } catch (error) {
      this.ctx.logger.error('[monitor-prices] order-rule check failed: %s', error.stack || error.message);
    }
  }
}

module.exports = MonitorPrices;
