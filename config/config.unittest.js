'use strict';

const path = require('path');
const os = require('os');

module.exports = {
  logger: {
    dir: path.join(os.tmpdir(), `chinadep-watch-test-logs-${process.pid}`),
    level: 'WARN',
    disableConsoleAfterReady: true,
  },
  sqlite: {
    path: path.join(os.tmpdir(), `chinadep-watch-test-${process.pid}.sqlite3`),
  },
};
