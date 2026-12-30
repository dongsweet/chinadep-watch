'use strict';

const assert = require('assert');
const path = require('path');
const defaultConfig = require('../../config/config.default');
const prodConfig = require('../../config/config.prod');
const testConfig = require('../../config/config.unittest');

describe('runtime configuration', () => {
  it('keeps local logs inside the project and caps huge error files', () => {
    const baseDir = path.resolve('runtime-test-root');
    const config = defaultConfig({ name: 'chinadep-watch', baseDir, env: 'local' });
    assert.equal(config.logger.dir, path.join(baseDir, 'logs', 'chinadep-watch'));
    assert.equal(config.logger.disableConsoleAfterReady, true);
    assert.equal(config.logrotator.maxFileSize, 5 * 1024 * 1024);
    assert.equal(config.logrotator.maxFiles, 3);
    assert(config.logrotator.filesRotateBySize.includes('common-error.log'));
    assert(config.logrotator.filesRotateBySize.includes('egg-agent.log'));
    assert.equal(config.session.maxAge, 30 * 24 * 60 * 60 * 1000);
    assert.equal(config.session.renew, true);
  });

  it('keeps container logs on tmpfs while revalidating static pages', () => {
    assert.equal(prodConfig.logger.dir, '/tmp/chinadep-watch-logs');
    assert.equal(prodConfig.static.maxAge, 0);
  });

  it('uses an isolated log directory for tests', () => {
    assert.match(testConfig.logger.dir, /chinadep-watch-test-logs-/);
    assert.equal(testConfig.logger.disableConsoleAfterReady, true);
  });
});
