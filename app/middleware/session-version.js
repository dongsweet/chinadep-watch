'use strict';

module.exports = () => async (ctx, next) => {
  const sessionUser = ctx.session && ctx.session.platformUser;
  if (!sessionUser) return next();

  const current = await new Promise((resolve, reject) => {
    ctx.app.database.get('SELECT id, username, display_name, session_version FROM platform_users WHERE id = ?',
      [sessionUser.id], (error, row) => error ? reject(error) : resolve(row));
  });
  if (!current || Number(sessionUser.sessionVersion) !== Number(current.session_version)) {
    ctx.session = null;
    if (ctx.path.startsWith('/api/')) {
      ctx.status = 401;
      ctx.body = { success: false, message: '登录状态已失效，请重新登录' };
      return;
    }
    return next();
  }

  ctx.session.platformUser = {
    id: current.id,
    username: current.username,
    displayName: current.display_name,
    sessionVersion: current.session_version,
  };
  await next();
};
