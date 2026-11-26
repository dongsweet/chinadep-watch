'use strict';

const { Subscription } = require('egg');

class ConnectionHealth extends Subscription {
  static get schedule() {
    return {
      type: 'worker',
      interval: '10m',
      immediate: true,
    };
  }

  async subscribe() {
    try {
      const results = await this.ctx.service.chinadepAssets.verifyAllConnections();
      const expired = results.filter(item => item.status === 'target_auth_expired').length;
      this.ctx.logger.info('[connection-health] checked %d connection(s), %d expired', results.length, expired);
    } catch (error) {
      this.ctx.logger.error('[connection-health] background check failed: %s', error.stack || error.message);
    }
  }
}

module.exports = ConnectionHealth;
