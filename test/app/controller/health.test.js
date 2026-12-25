'use strict';

const { app } = require('egg-mock/bootstrap');
const assert = require('assert');

describe('GET /health', () => {
  it('returns a healthy response', async () => {
    const response = await app.httpRequest().get('/health').expect(200);

    assert.deepStrictEqual(response.body, {
      ok: true,
      service: 'chinadep-watch',
    });
  });
});

describe('console static assets', () => {
  it('revalidates HTML after deployment instead of caching it for a year', async () => {
    const response = await app.httpRequest().get('/accounts.html').expect(200);
    assert.match(response.headers['cache-control'], /max-age=0/);
  });

  it('overrides the long production static cache inherited from egg-static', () => {
    const prodConfig = require('../../../config/config.prod');
    assert.equal(prodConfig.static.maxAge, 0);
  });
});
