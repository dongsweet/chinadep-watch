'use strict';

const { Service } = require('egg');
const { matchesTargetGoodsName } = require('../lib/variant-scope');
const { isBuyableListing } = require('../lib/listing-state');

class MarketService extends Service {
  queryOne(sql, params = []) {
    return new Promise((resolve, reject) => {
      this.app.database.get(sql, params, (error, row) => error ? reject(error) : resolve(row));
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

  decodeSnapshot(row) {
    if (!row) return null;
    let listings = [];
    try { listings = JSON.parse(row.listingsJson || '[]'); } catch (error) { listings = []; }
    return {
      ok: true,
      assetId: row.assetId,
      fetchedAt: row.fetchedAt,
      totalListings: Number(row.totalListings) || 0,
      pages: Number(row.pages) || 0,
      listings,
    };
  }

  async read(assetId) {
    const row = await this.queryOne(`SELECT asset_id AS assetId, fetched_at AS fetchedAt,
      total_listings AS totalListings, pages, listings_json AS listingsJson
      FROM market_snapshots WHERE asset_id = ?`, [assetId]);
    return this.decodeSnapshot(row);
  }

  async save(assetId, snapshot) {
    const now = new Date().toISOString();
    await this.run(`INSERT INTO market_snapshots
      (asset_id, fetched_at, total_listings, pages, listings_json, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(asset_id) DO UPDATE SET
        fetched_at = excluded.fetched_at,
        total_listings = excluded.total_listings,
        pages = excluded.pages,
        listings_json = excluded.listings_json,
        updated_at = excluded.updated_at`,
    [assetId, snapshot.fetchedAt || now, snapshot.totalListings || 0, snapshot.pages || 0,
      JSON.stringify(snapshot.listings || []), now]);
  }

  async refresh(assetId) {
    const snapshot = await this.ctx.service.chinadepSales.currentPriceSnapshot(assetId, {
      targetGoodsName: null,
    });
    if (!snapshot.ok) return snapshot;
    const asset = await this.queryOne('SELECT trade_board AS tradeBoard FROM target_assets WHERE id = ?', [assetId]);
    const tradeBoard = asset && asset.tradeBoard !== null ? Number(asset.tradeBoard) : null;
    const normalized = {
      ...snapshot,
      assetId,
      totalListings: snapshot.totalListings || snapshot.listingCount || 0,
      listings: (snapshot.listings || []).map(listing => ({ ...listing, tradeBoard })),
    };
    await this.save(assetId, normalized);
    return normalized;
  }

  project(snapshot, targetGoodsName, priceMode = 'total') {
    if (!snapshot || !snapshot.ok) return snapshot;
    const listings = (snapshot.listings || []).filter(row =>
      matchesTargetGoodsName(targetGoodsName, row.goodsName) && isBuyableListing(row, priceMode));
    const totalPrices = listings.map(row => row.listedPrice)
      .filter(value => typeof value === 'number' && Number.isFinite(value));
    const unitPrices = listings.map(row => row.unitPrice)
      .filter(value => typeof value === 'number' && Number.isFinite(value));
    return {
      ...snapshot,
      targetGoodsName,
      listings,
      totalPrice: totalPrices.length ? Math.min(...totalPrices) : null,
      unitPrice: unitPrices.length ? Math.min(...unitPrices) : null,
      listingCount: listings.length,
    };
  }

  async snapshotState(assetId) {
    const snapshot = await this.read(assetId);
    if (!snapshot) return {
      available: false,
      fetchedAt: null,
      ageSeconds: null,
      listingCount: 0,
    };
    return {
      available: true,
      fetchedAt: snapshot.fetchedAt,
      ageSeconds: Math.max(0, Math.floor((Date.now() - Date.parse(snapshot.fetchedAt)) / 1000)),
      listingCount: snapshot.listings.length,
    };
  }
}

module.exports = MarketService;
