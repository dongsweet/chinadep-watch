'use strict';

const assert = require('assert');
const {
  normalizeSchedule,
  isWithinWindow,
  localTimeParts,
} = require('../../../app/lib/market-window');

const schedule = {
  enabled: true,
  timezone: 'Asia/Shanghai',
  startTime: '08:50',
  endTime: '18:10',
};

describe('market window', () => {
  it('opens at the exact start second and closes after the exact end second', () => {
    assert.equal(isWithinWindow(new Date('2026-12-02T00:49:59.000Z'), schedule), false);
    assert.equal(isWithinWindow(new Date('2026-12-02T00:50:00.000Z'), schedule), true);
    assert.equal(isWithinWindow(new Date('2026-12-02T10:10:00.000Z'), schedule), true);
    assert.equal(isWithinWindow(new Date('2026-12-02T10:10:01.000Z'), schedule), false);
  });

  it('uses the configured timezone rather than the server timezone', () => {
    const parts = localTimeParts(new Date('2026-12-02T00:55:00.000Z'), 'Asia/Shanghai');
    assert.equal(parts.text, '08:55');
  });

  it('treats a disabled schedule as always open', () => {
    assert.equal(isWithinWindow(new Date('2026-12-02T18:00:00.000Z'), { ...schedule, enabled: false }), true);
  });

  it('supports an overnight window and rejects equal endpoints', () => {
    assert.equal(isWithinWindow(new Date('2026-12-02T13:00:00.000Z'), {
      ...schedule, startTime: '20:00', endTime: '02:00',
    }), true);
    assert.throws(() => normalizeSchedule({ ...schedule, startTime: '09:00', endTime: '09:00' }), /不能相同/);
  });
});
