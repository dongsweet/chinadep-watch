'use strict';

module.exports = {
  logger: {
    dir: process.env.LOG_DIR || '/tmp/chinadep-watch-logs',
  },
  static: {
    maxAge: 0,
  },
};
