'use strict';

const WILDCARD_VALUES = new Set([ '', '*', '<任意>', 'ANY', 'any' ]);

function normalizeTargetGoodsName(value) {
  if (value === undefined || value === null) return null;
  const text = String(value).trim();
  if (WILDCARD_VALUES.has(text)) return null;
  if (text.length > 200) throw new Error('targetGoodsName is too long');
  return text;
}

function matchesTargetGoodsName(scope, actualName) {
  return scope === null || scope === undefined || String(scope) === String(actualName || '');
}

function targetGoodsNameLabel(value) {
  return value === null || value === undefined || value === '' ? '<任意>' : String(value);
}

module.exports = {
  normalizeTargetGoodsName,
  matchesTargetGoodsName,
  targetGoodsNameLabel,
};
