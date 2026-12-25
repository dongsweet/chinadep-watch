'use strict';

const { Controller } = require('egg');

const MOBILE_PATTERN = /^1[3-9]\d{9}$/;
const MASKED_MOBILE_PATTERN = /^1[3-9]\d{2,3}\*+\d{2}$/;
const VALID_ROLES = new Set([ 'query', 'order' ]);

function livingCheckCallbackBase(configuredUrl) {
  const value = String(configuredUrl || '').trim();
  if (!value) return '';
  try {
    const url = new URL(value);
    url.pathname = '/living-check-callback.html';
    url.search = '';
    url.hash = '';
    return url.toString().replace(/\?$/, '');
  } catch (error) {
    return '';
  }
}

function makeLivingCheckCallbackUrl(configuredUrl, state) {
  const base = livingCheckCallbackBase(configuredUrl);
  if (!base) return '';
  const url = new URL(base);
  url.searchParams.set('state', state);
  return url.toString();
}

function parseRequestedRoles(value) {
  if (value === undefined || value === null) return { roles: undefined };
  if (!Array.isArray(value)) return { error: '账号角色格式不正确' };
  const roles = [ ...new Set(value) ];
  if (roles.some(role => !VALID_ROLES.has(role))) return { error: '账号角色格式不正确' };
  return { roles: roles.length ? roles : undefined };
}

class ConnectionController extends Controller {
  async list() {
    if (!this.ctx.session.platformUser) return this.unauthorized();
    this.ctx.body = {
      success: true,
      connections: await this.ctx.service.connectionStore.list(),
    };
  }

  async check() {
    if (!this.ctx.session.platformUser) return this.unauthorized();
    const results = await this.ctx.service.chinadepAssets.verifyAllConnections();
    this.ctx.body = {
      success: true,
      status: 'checked',
      results,
      connections: await this.ctx.service.connectionStore.list(),
    };
  }

  async loginInfo() {
    if (!this.ctx.session.platformUser) return this.unauthorized();
    const id = Number(this.ctx.params.id);
    if (!Number.isInteger(id) || id < 1) {
      this.ctx.status = 400;
      this.ctx.body = { success: false, status: 'invalid_request', message: '账号 ID 不正确' };
      return;
    }
    const mobile = await this.ctx.service.connectionStore.getLoginMobile(id);
    if (!mobile) {
      this.ctx.status = 404;
      this.ctx.body = { success: false, status: 'not_found', message: '账号不存在' };
      return;
    }
    this.ctx.body = { success: true, mobile };
  }

  async setRoles() {
    if (!this.ctx.session.platformUser) return this.unauthorized();
    const id = Number.parseInt(this.ctx.params.id, 10);
    if (!Number.isInteger(id) || id < 1 || !Array.isArray(this.ctx.request.body?.roles)) {
      this.ctx.status = 400;
      this.ctx.body = { success: false, status: 'invalid_request', message: '账号 ID 或角色不正确' };
      return;
    }
    const result = await this.ctx.service.connectionStore.setRoles(id, this.ctx.request.body.roles);
    this.ctx.status = result.httpStatus;
    this.ctx.body = result.body;
  }

  async logout() {
    if (!this.ctx.session.platformUser) return this.unauthorized();
    const id = Number.parseInt(this.ctx.params.id, 10);
    if (!Number.isInteger(id) || id < 1) {
      this.ctx.status = 400;
      this.ctx.body = { success: false, status: 'invalid_request', message: '账号 ID 不正确' };
      return;
    }
    const result = await this.ctx.service.connectionStore.logout(id);
    this.ctx.status = result.httpStatus;
    this.ctx.body = result.body;
  }

  async remove() {
    if (!this.ctx.session.platformUser) return this.unauthorized();
    const id = Number.parseInt(this.ctx.params.id, 10);
    if (!Number.isInteger(id) || id < 1) {
      this.ctx.status = 400;
      this.ctx.body = { success: false, status: 'invalid_request', message: '账号 ID 不正确' };
      return;
    }
    const result = await this.ctx.service.connectionStore.remove(id);
    this.ctx.status = result.httpStatus;
    this.ctx.body = result.body;
  }

  async login() {
    const { ctx } = this;
    if (!ctx.session.platformUser) return this.unauthorized();
    const body = ctx.request.body || {};
    const mobile = typeof body.mobile === 'string' ? body.mobile.trim() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    const deviceToken = typeof body.deviceToken === 'string' ? body.deviceToken.trim() : '';
    const previousMobile = typeof body.previousMobile === 'string' ? body.previousMobile.trim() : '';
    const requestedRoles = parseRequestedRoles(body.requestedRoles);
    const sessionVersion = body.sessionVersion === undefined ? undefined : Number(body.sessionVersion);
    if (requestedRoles.error) {
      ctx.status = 400;
      ctx.body = { success: false, status: 'invalid_request', message: requestedRoles.error };
      return;
    }

    if (!MOBILE_PATTERN.test(mobile)) {
      ctx.status = 400;
      ctx.body = {
        success: false,
        status: 'invalid_request',
        message: 'mobile must be a valid mainland China mobile number',
      };
      return;
    }

    if (password.length < 1 || password.length > 128) {
      ctx.status = 400;
      ctx.body = {
        success: false,
        status: 'invalid_request',
        message: 'password must contain 1 to 128 characters',
      };
      return;
    }

    if (deviceToken.length > 2048) {
      ctx.status = 400;
      ctx.body = {
        success: false,
        status: 'invalid_request',
        message: 'deviceToken is too long',
      };
      return;
    }

    const callback = await ctx.service.loginCallback.create({
      mobile,
      previousMobile,
      previousMobileInferred: !MASKED_MOBILE_PATTERN.test(previousMobile) && Boolean(previousMobile),
      requestedRoles: requestedRoles.roles,
      sessionVersion,
      deviceToken: deviceToken || undefined,
    });
    const callbackUrl = makeLivingCheckCallbackUrl(ctx.app.config.chinadep.livingCheckReturnUrl, callback.state);
    const result = await ctx.service.chinadepAuth.loginByPassword({
      mobile,
      password,
      livingCheckReturnUrl: callbackUrl,
      deviceToken: deviceToken || undefined,
    });
    if (result.body.status === 'challenge_required') {
      result.body.callbackState = callback.state;
      result.body.callbackUrl = callbackUrl;
    } else {
      await ctx.service.loginCallback.remove(callback.state);
    }

    if (result.body.status === 'authenticated') {
      let connection;
      try {
        connection = await ctx.service.connectionStore.saveAuthenticated({
          session: result.body.session,
          deviceToken: deviceToken || undefined,
          mobile,
          previousMobile: MASKED_MOBILE_PATTERN.test(previousMobile) ? previousMobile : undefined,
          requestedRoles: requestedRoles.roles,
          sessionVersion,
        });
      } catch (error) {
        ctx.app.logger.error('[connection] failed to persist password login: %s', error.message);
        ctx.status = 500;
        ctx.body = { success: false, status: 'connection_store_failed', message: '监控平台已登录，但连接信息保存失败，请重试' };
        return;
      }
      result.body = { success: true, status: 'authenticated', connection };
    }

    ctx.status = result.httpStatus;
    ctx.body = result.body;
  }

  async sendSms() {
    const { ctx } = this;
    if (!ctx.session.platformUser) return this.unauthorized();
    const body = ctx.request.body || {};
    const mobile = typeof body.mobile === 'string' ? body.mobile.trim() : '';
    const validate = typeof body.validate === 'string' ? body.validate.trim() : '';
    const deviceToken = typeof body.deviceToken === 'string' ? body.deviceToken.trim() : '';

    if (!MOBILE_PATTERN.test(mobile)) {
      ctx.status = 400;
      ctx.body = { success: false, status: 'invalid_request', message: 'mobile must be a valid mainland China mobile number' };
      return;
    }
    if (!validate || validate.length > 4096) {
      ctx.status = 400;
      ctx.body = { success: false, status: 'invalid_request', message: '请先完成图形验证' };
      return;
    }
    if (deviceToken.length > 2048) {
      ctx.status = 400;
      ctx.body = { success: false, status: 'invalid_request', message: 'deviceToken is too long' };
      return;
    }

    const result = await ctx.service.chinadepAuth.sendLoginSms({
      mobile,
      validate,
      deviceToken: deviceToken || undefined,
    });
    ctx.status = result.httpStatus;
    ctx.body = result.body;
  }

  async completeLivingCheck() {
    const { ctx } = this;
    if (!ctx.session.platformUser) return this.unauthorized();
    const body = ctx.request.body || {};
    const state = typeof body.state === 'string' ? body.state.trim() : '';
    const token = typeof body.token === 'string' ? body.token.trim() : '';
    if (!token || token.length > 4096) {
      ctx.status = 400;
      ctx.body = { success: false, status: 'verification_token_required', message: '目标平台没有返回有效的验证 token' };
      return;
    }
    const callback = await ctx.service.loginCallback.claim(state);
    if (!callback) {
      const existing = await ctx.service.loginCallback.get(state);
      if (existing && existing.status === 'authenticated') {
        ctx.body = { success: true, status: 'authenticated', connectionId: existing.connectionId || null };
      } else if (existing && existing.status === 'processing') {
        ctx.status = 409;
        ctx.body = { success: false, status: 'processing', message: '活体验证结果正在处理中' };
      } else if (existing && existing.status === 'failed') {
        ctx.status = existing.httpStatus || 409;
        ctx.body = { success: false, status: 'failed', message: existing.message || '活体验证未通过' };
      } else {
        ctx.status = 410;
        ctx.body = { success: false, status: 'callback_expired', message: '活体验证会话不存在或已过期，请重新登录' };
      }
      return;
    }
    const result = await ctx.service.chinadepAuth.verifyLivingCheck({
      token,
      mobile: callback.mobile,
      deviceToken: callback.deviceToken,
    });
    if (result.body.status === 'challenge_required') {
      await ctx.service.loginCallback.update(state, {
        status: 'awaiting_verification',
        message: '目标平台仍要求继续完成活体验证',
      });
      ctx.status = 202;
      ctx.body = {
        ...result.body,
        callbackState: state,
        callbackUrl: makeLivingCheckCallbackUrl(ctx.app.config.chinadep.livingCheckReturnUrl, state),
      };
      return;
    }
    if (result.body.status !== 'authenticated') {
      await ctx.service.loginCallback.update(state, {
        status: 'failed',
        message: result.body.message || '目标平台活体验证未通过',
      });
      ctx.status = result.httpStatus;
      ctx.body = result.body;
      return;
    }
    try {
      const connection = await ctx.service.connectionStore.saveAuthenticated({
        session: result.body.session,
        deviceToken: callback.deviceToken,
        mobile: callback.mobile,
        previousMobile: callback.previousMobile,
        previousMobileInferred: callback.previousMobileInferred,
        requestedRoles: callback.requestedRoles,
        sessionVersion: callback.sessionVersion,
      });
      await ctx.service.loginCallback.finish(state, {
        mobile: callback.mobile,
        status: 'authenticated',
        connectionId: connection.id,
        message: '目标账号登录成功',
      });
      ctx.body = { success: true, status: 'authenticated', connection };
    } catch (error) {
      ctx.app.logger.error('[connection] failed to persist living-check login: %s', error.message);
      await ctx.service.loginCallback.update(state, {
        status: 'failed',
        message: '目标平台验证成功，但连接信息保存失败',
      });
      ctx.status = 500;
      ctx.body = { success: false, status: 'connection_store_failed', message: '目标平台验证成功，但连接信息保存失败' };
    }
  }

  async livingCheckCallbackStatus() {
    if (!this.ctx.session.platformUser) return this.unauthorized();
    const state = typeof this.ctx.params.state === 'string' ? this.ctx.params.state.trim() : '';
    const result = await this.ctx.service.loginCallback.publicResult(state);
    this.ctx.status = result.status === 'not_found' ? 404 : 200;
    this.ctx.body = result;
  }

  async loginBySms() {
    const { ctx } = this;
    if (!ctx.session.platformUser) return this.unauthorized();
    const body = ctx.request.body || {};
    const mobile = typeof body.mobile === 'string' ? body.mobile.trim() : '';
    const code = typeof body.code === 'string' ? body.code.trim() : '';
    const deviceToken = typeof body.deviceToken === 'string' ? body.deviceToken.trim() : '';
    const previousMobile = typeof body.previousMobile === 'string' ? body.previousMobile.trim() : '';
    const requestedRoles = parseRequestedRoles(body.requestedRoles);
    const sessionVersion = body.sessionVersion === undefined ? undefined : Number(body.sessionVersion);
    if (requestedRoles.error) {
      ctx.status = 400;
      ctx.body = { success: false, status: 'invalid_request', message: requestedRoles.error };
      return;
    }

    if (!MOBILE_PATTERN.test(mobile)) {
      ctx.status = 400;
      ctx.body = { success: false, status: 'invalid_request', message: 'mobile must be a valid mainland China mobile number' };
      return;
    }
    if (!/^\d{4,8}$/.test(code)) {
      ctx.status = 400;
      ctx.body = { success: false, status: 'invalid_request', message: '验证码格式不正确' };
      return;
    }
    if (deviceToken.length > 2048) {
      ctx.status = 400;
      ctx.body = { success: false, status: 'invalid_request', message: '请求参数过长' };
      return;
    }

    const callback = await ctx.service.loginCallback.create({
      mobile,
      previousMobile,
      previousMobileInferred: !MASKED_MOBILE_PATTERN.test(previousMobile) && Boolean(previousMobile),
      requestedRoles: requestedRoles.roles,
      sessionVersion,
      deviceToken: deviceToken || undefined,
    });
    const callbackUrl = makeLivingCheckCallbackUrl(ctx.app.config.chinadep.livingCheckReturnUrl, callback.state);
    const result = await ctx.service.chinadepAuth.loginBySms({
      mobile,
      code,
      livingCheckReturnUrl: callbackUrl,
      deviceToken: deviceToken || undefined,
    });
    if (result.body.status === 'challenge_required') {
      result.body.callbackState = callback.state;
      result.body.callbackUrl = callbackUrl;
    } else {
      await ctx.service.loginCallback.remove(callback.state);
    }
    if (result.body.status === 'authenticated') {
      let connection;
      try {
        connection = await ctx.service.connectionStore.saveAuthenticated({
          session: result.body.session,
          deviceToken: deviceToken || undefined,
          mobile,
          previousMobile: MASKED_MOBILE_PATTERN.test(previousMobile) ? previousMobile : undefined,
          requestedRoles: requestedRoles.roles,
          sessionVersion,
        });
      } catch (error) {
        ctx.app.logger.error('[connection] failed to persist SMS login: %s', error.message);
        ctx.status = 500;
        ctx.body = { success: false, status: 'connection_store_failed', message: '监控平台已登录，但连接信息保存失败，请重试' };
        return;
      }
      result.body = { success: true, status: 'authenticated', connection };
    }
    ctx.status = result.httpStatus;
    ctx.body = result.body;
  }

  unauthorized() {
    this.ctx.status = 401;
    this.ctx.body = { success: false, message: '请先登录监控平台' };
  }
}

module.exports = ConnectionController;
