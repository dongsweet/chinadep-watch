'use strict';

const assert = require('assert');
const MarketService = require('../../../app/service/market');

describe('service.market', () => {
  it('refreshes one full asset snapshot and projects concrete or wildcard scopes', async () => {
    const listings = [
      { id: 1, goodsName: '骏曜星藏', listedPrice: 300, unitPrice: 150, remainingAssetCount: 2, listedStatus: 2 },
      { id: 2, goodsName: '骏泽云藏', listedPrice: 240, unitPrice: 120, remainingAssetCount: 2, listedStatus: 2 },
      { id: 3, goodsName: '骏耀星藏', listedPrice: 100, unitPrice: null, remainingAssetCount: 0, listedStatus: 2, tradeBoard: 0 },
      { id: 4, goodsName: '骏泽云藏', listedPrice: 110, unitPrice: 110, remainingAssetCount: 5, listedStatus: 3 },
    ];
    const service = new MarketService({ app: {} });
    let targetCalls = 0;
    service.ctx = {
      service: {
        chinadepSales: {
          async currentPriceSnapshot(assetId, options) {
            targetCalls += 1;
            assert.equal(assetId, 71);
            assert.equal(options.targetGoodsName, null);
            return {
              ok: true,
              fetchedAt: '2026-11-27T01:00:00.000Z',
              totalListings: 4,
              pages: 1,
              listings,
            };
          },
        },
      },
    };
    let saved;
    service.save = async (assetId, snapshot) => { saved = { assetId, snapshot }; };

    service.queryOne = async () => ({ tradeBoard: 0 });
    const full = await service.refresh(71);
    assert.equal(targetCalls, 1);
    assert.equal(saved.assetId, 71);
    assert.equal(full.listings.length, 4);
    assert(full.listings.every(listing => listing.tradeBoard === 0));

    const concrete = service.project(full, '骏曜星藏');
    assert.equal(concrete.listings.length, 1);
    assert.equal(concrete.totalPrice, 300);
    assert.equal(concrete.unitPrice, 150);

    const wildcard = service.project(full, null);
    assert.equal(wildcard.listings.length, 3);
    assert.equal(wildcard.totalPrice, 100);
    assert.equal(wildcard.unitPrice, 120);
  });

  it('treats zero-counter market listings as buyable while filtering special-board and frozen listings', async () => {
    const service = new MarketService({ app: {} });
    const snapshot = {
      ok: true,
      listings: [
        { id: 1, goodsName: '骏曜星藏', listedPrice: 3333, unitPrice: null, remainingAssetCount: 0, listedStatus: 2, tradeBoard: 0 },
        { id: 2, goodsName: '骏曜星藏', listedPrice: 2000, unitPrice: 100, remainingAssetCount: 20, listedStatus: 3, tradeBoard: 0 },
        { id: 3, goodsName: '骏曜星藏', listedPrice: 1000, unitPrice: 200, remainingAssetCount: 0, listedStatus: 2, tradeBoard: 1 },
        { id: 4, goodsName: '骏曜星藏', listedPrice: 3400, unitPrice: 200, remainingAssetCount: 17, listedStatus: 2, tradeBoard: 1 },
      ],
    };
    const projected = service.project(snapshot, '骏曜星藏', 'total');
    assert.deepStrictEqual(projected.listings.map(row => row.id), [ 1, 4 ]);
    assert.equal(projected.totalPrice, 3333);
    assert.equal(projected.unitPrice, 200);
  });

  it('decodes persisted snapshots and reports their age', async () => {
    const service = new MarketService({ app: {} });
    service.read = async () => service.decodeSnapshot({
      assetId: 71,
      fetchedAt: new Date(Date.now() - 5000).toISOString(),
      totalListings: 1,
      pages: 1,
      listingsJson: JSON.stringify([{ id: 1, goodsName: '骏曜星藏' }]),
    });
    const state = await service.snapshotState(71);
    assert.equal(state.available, true);
    assert.equal(state.listingCount, 1);
    assert(state.ageSeconds >= 4);
  });
});
