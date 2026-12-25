'use strict';

const { Service } = require('egg');
const { normalizeSchedule, isWithinWindow, localTimeParts } = require('../lib/market-window');

const SETTING_KEYS = {
  enabled: 'market_schedule.enabled',
  timezone: 'market_schedule.timezone',
  startTime: 'market_schedule.start_time',
  endTime: 'market_schedule.end_time',
};

class MarketScheduleService extends Service {
  defaults() {
    return this.app.config.marketSchedule || {};
  }

  async readStored() {
    const rows = await new Promise((resolve, reject) => {
      this.app.database.all('SELECT key, value FROM app_settings WHERE key LIKE ?',
        [ 'market_schedule.%' ], (error, result) => error ? reject(error) : resolve(result));
    });
    return new Map(rows.map(row => [ row.key, row.value ]));
  }

  async get() {
    const defaults = this.defaults();
    const stored = await this.readStored();
    return normalizeSchedule({
      enabled: stored.has(SETTING_KEYS.enabled)
        ? stored.get(SETTING_KEYS.enabled) !== 'false'
        : defaults.enabled !== false,
      timezone: stored.get(SETTING_KEYS.timezone) || defaults.timezone || 'Asia/Shanghai',
      startTime: stored.get(SETTING_KEYS.startTime) || defaults.startTime || '08:50',
      endTime: stored.get(SETTING_KEYS.endTime) || defaults.endTime || '18:10',
    });
  }

  async update(input) {
    const schedule = normalizeSchedule({
      enabled: input.enabled === undefined ? true : Boolean(input.enabled),
      timezone: input.timezone,
      startTime: input.startTime,
      endTime: input.endTime,
    });
    const now = new Date().toISOString();
    const entries = [
      [ SETTING_KEYS.enabled, String(schedule.enabled) ],
      [ SETTING_KEYS.timezone, schedule.timezone ],
      [ SETTING_KEYS.startTime, schedule.startTime ],
      [ SETTING_KEYS.endTime, schedule.endTime ],
    ];
    await new Promise((resolve, reject) => {
      this.app.database.run('BEGIN IMMEDIATE', error => error ? reject(error) : resolve());
    });
    try {
      for (const [ key, value ] of entries) {
        await new Promise((resolve, reject) => {
          this.app.database.run(`INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)
            ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
          [ key, value, now ], error => error ? reject(error) : resolve());
        });
      }
      await new Promise((resolve, reject) => {
        this.app.database.run('COMMIT', error => error ? reject(error) : resolve());
      });
    } catch (error) {
      try { await this.app.database.run('ROLLBACK', () => {}); } catch (rollbackError) { /* preserve the original error */ }
      throw error;
    }
    return schedule;
  }

  async status(now = new Date()) {
    const schedule = await this.get();
    return {
      ...schedule,
      localTime: localTimeParts(now, schedule.timezone).text,
      open: isWithinWindow(now, schedule),
    };
  }

  async isOpen(now = new Date()) {
    return isWithinWindow(now, await this.get());
  }
}

module.exports = MarketScheduleService;
