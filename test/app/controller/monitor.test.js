'use strict';

const assert = require('assert');
const vm = require('vm');
const { app } = require('egg-mock/bootstrap');

async function loginCookie() {
  const response = await app.httpRequest()
    .post('/api/auth/login')
    .send({ username: 'admin', password: 'admin123' })
    .expect(200);
  return response.headers['set-cookie'];
}

describe('monitor configuration', () => {
  it('validates interval range and monitoring mode', async () => {
    const cookie = await loginCookie();
    const invalidInterval = await app.httpRequest()
      .post('/api/monitors')
      .set('Cookie', cookie)
      .send({ assetId: 1, thresholdPrice: 100, intervalSeconds: 4, priceMode: 'total' })
      .expect(400);
    assert.equal(invalidInterval.body.status, 'invalid_request');
    assert(invalidInterval.body.message.includes('5–3600'));

    await app.httpRequest()
      .post('/api/monitors')
      .set('Cookie', cookie)
      .send({ assetId: 1, thresholdPrice: 100, intervalSeconds: 3601, priceMode: 'total' })
      .expect(400);

    await app.httpRequest()
      .post('/api/monitors')
      .set('Cookie', cookie)
      .send({ assetId: 1, thresholdPrice: 100, intervalSeconds: 60, priceMode: 'invalid' })
      .expect(400);

    const status = await app.httpRequest()
      .get('/api/monitors/status')
      .set('Cookie', cookie)
      .expect(200);
    assert.equal(status.body.status, 'ok');

    const page = await app.httpRequest().get('/monitoring.html').expect(200);
    assert(page.text.includes('min="5"'));
    assert(page.text.includes('value="5"'));
    assert(page.text.includes('DEFAULT_INTERVAL_SECONDS = 5'));
    assert(page.text.includes('后台每 1 秒检查一次是否到期'));
  });

  it('opens the same listing and transaction modal as the products page', async () => {
    const monitoring = await app.httpRequest().get('/monitoring.html').expect(200);
    const products = await app.httpRequest().get('/products.html').expect(200);
    const shared = await app.httpRequest().get('/sales-modal.js').expect(200);
    for (const page of [ monitoring, products ]) {
      assert(page.text.includes('/sales-modal.js'));
      assert(page.text.includes('id="salesModal"'));
      assert(page.text.includes('SalesModal.create'));
      assert(page.text.includes('sales-kind-tab'));
    }
    assert(monitoring.text.includes('class="btn btn-sm btn-outline-secondary view-asset"'));
    assert(monitoring.text.includes('salesModal.open({'));
    assert.equal(monitoring.text.includes('/products.html?assetId='), false);
    assert(monitoring.text.includes('tabulator-tables@6.4.0/dist/css/tabulator_bootstrap5.min.css'));
    assert(monitoring.text.includes('tabulator-tables@6.4.0/dist/js/tabulator.min.js'));
    assert(products.text.includes('tabulator-tables@6.4.0/dist/css/tabulator_bootstrap5.min.css'));
    assert(shared.text.includes("kind === 'transactions' ? 'transactions' : 'listings'"));
    assert(shared.text.includes('/api/assets/${state.assetId}/${endpoint}'));
    assert(shared.text.includes("title: '商品 / Token', field: 'tokenId', sorter: compareTokenIds"));
  });

  it('sorts the goods/token column by tokenId numerically with empty tokens last', async () => {
    const shared = await app.httpRequest().get('/sales-modal.js').expect(200);
    const sandbox = { window: {} };
    vm.runInNewContext(shared.text, sandbox);
    const { compareTokenIds } = sandbox.window.SalesModal;
    assert.equal(typeof compareTokenIds, 'function');

    const sortRows = (rows, dir) => rows.slice().sort((left, right) => {
      const aRow = { getData: () => left };
      const bRow = { getData: () => right };
      const result = compareTokenIds(left.tokenId, right.tokenId, aRow, bRow, null, dir);
      return dir === 'desc' ? -result : result;
    });

    const rows = [
      { id: 1, goodsName: '乙商品', tokenId: '1423' },
      { id: 2, goodsName: '甲商品', tokenId: '9' },
      { id: 3, goodsName: '丙商品', tokenId: null },
      { id: 4, goodsName: '丁商品', tokenId: '100' },
      { id: 5, goodsName: '戊商品', tokenId: '10' },
      { id: 6, goodsName: '己商品', tokenId: 0 },
      { id: 7, goodsName: '庚商品', tokenId: '' },
    ];

    assert.deepStrictEqual(
      sortRows(rows, 'asc').map(row => row.tokenId),
      [ 0, '9', '10', '100', '1423', null, '' ]
    );
    assert.deepStrictEqual(
      sortRows(rows, 'desc').map(row => row.tokenId),
      [ '1423', '100', '10', '9', 0, '', null ]
    );

    const tiedRows = [
      { id: 1, goodsName: '商品B', tokenId: '1423' },
      { id: 2, goodsName: '商品A', tokenId: '1423' },
    ];
    assert.deepStrictEqual(
      sortRows(tiedRows, 'asc').map(row => row.goodsName),
      [ '商品A', '商品B' ]
    );

    const alphaRows = [
      { id: 1, goodsName: '商品B', tokenId: 'T-10' },
      { id: 2, goodsName: '商品A', tokenId: 'T-2' },
    ];
    assert.deepStrictEqual(
      sortRows(alphaRows, 'asc').map(row => row.tokenId),
      [ 'T-2', 'T-10' ]
    );
  });
});
