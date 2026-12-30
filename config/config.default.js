'use strict';

const path = require('path');

module.exports = appInfo => {
  const config = exports = {};

  config.keys = process.env.APP_KEYS || `${appInfo.name}_local_key`;

  config.middleware = [ 'sessionVersion' ];

  config.security = {
    csrf: {
      enable: false,
    },
  };

  config.bodyParser = {
    jsonLimit: '100kb',
    formLimit: '100kb',
  };

  config.logger = {
    dir: process.env.LOG_DIR || path.join(appInfo.baseDir, 'logs', appInfo.name),
    disableConsoleAfterReady: true,
  };

  config.logrotator = {
    filesRotateBySize: [
      'common-error.log',
      'egg-agent.log',
      'egg-web.log',
      'egg-schedule.log',
      `${appInfo.name}-web.log`,
    ],
    maxFileSize: 5 * 1024 * 1024,
    maxFiles: 3,
    rotateDuration: 10000,
    maxDays: 7,
  };

  const rawSessionDays = Number(process.env.SESSION_MAX_AGE_DAYS || 30);
  const sessionDays = Number.isFinite(rawSessionDays) && rawSessionDays >= 1
    ? Math.min(365, Math.floor(rawSessionDays))
    : 30;

  config.session = {
    key: 'chinadep.sid',
    maxAge: sessionDays * 24 * 60 * 60 * 1000,
    httpOnly: true,
    encrypt: true,
    renew: true,
    sameSite: 'lax',
    secure: process.env.COOKIE_SECURE === 'true',
  };

  config.static = {
    prefix: '/',
    maxAge: 0,
  };

  config.sqlite = {
    path: process.env.SQLITE_PATH || path.join(appInfo.baseDir, 'run', 'chinadep-watch.sqlite3'),
  };

  config.platformAuth = {
    username: process.env.ADMIN_USERNAME || 'admin',
    password: process.env.ADMIN_PASSWORD || 'admin123',
  };

  config.marketSchedule = {
    enabled: process.env.MARKET_SCAN_ENABLED !== 'false',
    timezone: process.env.MARKET_SCAN_TIMEZONE || 'Asia/Shanghai',
    startTime: process.env.MARKET_SCAN_START_TIME || '08:50',
    endTime: process.env.MARKET_SCAN_END_TIME || '18:10',
  };

  config.chinadep = {
    baseUrl: process.env.CHINADEP_BASE_URL || 'https://m-math.chinadep.com',
    captchaId: process.env.CHINADEP_CAPTCHA_ID || '2b9f754fbd9c48628e3b834c4fb519d2',
    requestTimeout: Number(process.env.CHINADEP_REQUEST_TIMEOUT || 15000),
    userAgent: process.env.CHINADEP_USER_AGENT || 'chinadep-watch/0.1',
    paymentBaseUrl: process.env.CHINADEP_PAYMENT_BASE_URL || 'https://math.chinadep.com',
    orderReturnUrl: process.env.CHINADEP_ORDER_RETURN_URL || 'https://m-math.chinadep.com/#/pages/collectionDetail/handPurchase',
    livingCheckReturnUrl: process.env.CHINADEP_LIVING_CHECK_RETURN_URL || '',
  };

  config.notification = {
    enabled: process.env.FEISHU_ENABLED !== 'false',
    publicBaseUrl: (process.env.PUBLIC_BASE_URL || '').replace(/\/+$/, ''),
    feishuWebhookUrl: process.env.FEISHU_WEBHOOK_URL || '',
    feishuSecret: process.env.FEISHU_SECRET || '',
    feishuPrefix: process.env.FEISHU_PREFIX === undefined ? '【CHINADEP】' : process.env.FEISHU_PREFIX,
    requestTimeout: Number(process.env.FEISHU_REQUEST_TIMEOUT || 10000),
  };

  return config;
};
