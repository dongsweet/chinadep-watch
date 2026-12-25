'use strict';

function isBuyableListing(listing, priceMode = 'total') {
  if (!listing) return false;
  const status = Number(listing.listedStatus);
  if (status === 3 || status === 4) return false;
  const remaining = Number(listing.remainingAssetCount ?? listing.availableCount);
  // Market listings can be bought even when the rights counter is zero.
  // Only special-board listings and unit-price calculations require positive quantity.
  if (Number(listing.tradeBoard) === 1 || priceMode === 'unit') {
    return Number.isFinite(remaining) && remaining > 0;
  }
  return true;
}

module.exports = { isBuyableListing };
