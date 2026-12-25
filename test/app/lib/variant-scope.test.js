'use strict';

const assert = require('assert');
const {
  normalizeTargetGoodsName,
  matchesTargetGoodsName,
  targetGoodsNameLabel,
} = require('../../../app/lib/variant-scope');

describe('variant scope', () => {
  it('normalizes every wildcard spelling to null', () => {
    for (const value of [ undefined, null, '', ' ', '*', '<任意>', 'ANY' ]) {
      assert.strictEqual(normalizeTargetGoodsName(value), null);
    }
  });

  it('preserves a concrete variant and trims surrounding whitespace', () => {
    assert.strictEqual(normalizeTargetGoodsName('  骏曜星藏  '), '骏曜星藏');
  });

  it('matches all variants for null and only the exact variant otherwise', () => {
    assert.strictEqual(matchesTargetGoodsName(null, '骏曜星藏'), true);
    assert.strictEqual(matchesTargetGoodsName('骏曜星藏', '骏曜星藏'), true);
    assert.strictEqual(matchesTargetGoodsName('骏曜星藏', '骏泽云藏'), false);
  });

  it('uses the canonical display label for the wildcard', () => {
    assert.strictEqual(targetGoodsNameLabel(null), '<任意>');
    assert.strictEqual(targetGoodsNameLabel('骏曜星藏'), '骏曜星藏');
  });
});
