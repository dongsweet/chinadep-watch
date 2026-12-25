'use strict';

const { Service } = require('egg');

function isSuccess(payload) {
  return payload && (payload.code === 1 || payload.status === 1 || payload.status === '0000' || payload.success === true);
}

function isAuthFailure(payload) {
  if (!payload) return false;
  const code = String(payload.code || payload.status || '').toLowerCase();
  if (code === '401' || code === '600' || code === 'unauthorized' || code === 'unauthenticated') return true;
  const message = String(payload.msg || payload.message || '').toLowerCase();
  return /(登录|登入|认证|授权|token|令牌|session).*(过期|失效|超时|无效|失败|不存在)|未(登录|授权|认证)|请先(登录|登入)/i.test(message);
}

class ChinadepAuthService extends Service {
  getHeaders(deviceToken, token) {
    const { chinadep } = this.app.config;
    const headers = {
      accept: 'application/json, text/plain, */*',
      'content-type': 'application/json;charset=UTF-8',
      'user-agent': chinadep.userAgent,
      referer: `${chinadep.baseUrl}/`,
    };
    if (deviceToken) headers['Tencent-DeviceToken'] = deviceToken;
    if (token) headers.Authorization = token;
    return headers;
  }

  async request(url, data, deviceToken, method = 'POST', token) {
    const { app } = this;
    const { chinadep } = app.config;
    try {
      return await app.curl(url, {
        method,
        dataType: 'json',
        ...(method === 'POST' ? { contentType: 'json' } : {}),
        data,
        headers: this.getHeaders(deviceToken, token),
        timeout: chinadep.requestTimeout,
        followRedirect: false,
      });
    } catch (error) {
      app.logger.warn('[chinadep-auth] upstream request failed: %s', error.message);
      return null;
    }
  }

  async verifySession(credentials) {
    const { chinadep } = this.app.config;
    const response = await this.request(`${chinadep.baseUrl}/sm/api/customer/myInfo`, {}, credentials.deviceToken, 'GET', credentials.token);
    const payload = response && response.data ? response.data : {};
    const targetCode = String(payload.code || payload.status || '');
    if (!response) return { ok: false, httpStatus: 502, status: 'upstream_unavailable', message: '目标登录状态服务不可用' };
    if (targetCode === '401' || targetCode === '600') {
      return { ok: false, httpStatus: 401, status: 'target_auth_expired', message: '目标平台登录已过期，请重新连接账号' };
    }
    if (isAuthFailure(payload)) {
      return { ok: false, httpStatus: 401, status: 'target_auth_expired', message: payload.msg || payload.message || '目标平台登录已过期，请重新连接账号' };
    }
    if (response.status !== 200) return { ok: false, httpStatus: 502, status: 'upstream_error', message: '目标登录状态服务返回异常状态' };
    if (!isSuccess(payload)) {
      return { ok: false, httpStatus: 422, status: 'target_request_failed', message: payload.msg || payload.message || '目标平台拒绝了登录状态请求' };
    }
    return { ok: true, status: 'authenticated' };
  }

  normalizeLoginResponse(response, mobile) {
    const payload = response && response.data ? response.data : {};
    if (!response) {
      return {
        httpStatus: 502,
        body: { success: false, status: 'upstream_unavailable', message: 'target login service is unavailable' },
      };
    }
    if (response.status !== 200) {
      return {
        httpStatus: 502,
        body: { success: false, status: 'upstream_error', message: 'target login service returned an unexpected status' },
      };
    }

    const data = payload.data || {};
    if (data.livingCheckUrl || payload.livingCheckUrl) {
      return {
        httpStatus: 202,
        body: {
          success: false,
          status: 'challenge_required',
          challengeType: 'living_check',
          challengeUrl: data.livingCheckUrl || payload.livingCheckUrl,
          message: 'complete the target site verification before continuing',
        },
      };
    }

    if (payload.code === 1 || payload.success === true) {
      const token = data.token || data.accessToken || data.access_token;
      if (!token) {
        return {
          httpStatus: 502,
          body: { success: false, status: 'invalid_upstream_response', message: 'target login response did not contain a session token' },
        };
      }

      return {
        httpStatus: 200,
        body: {
          success: true,
          status: 'authenticated',
          session: {
            token,
            userId: data.id || data.userId || null,
            mobile: data.mobile || mobile,
            nickName: data.nickName || data.nickname || null,
            isVerified: Boolean(data.isVerified),
            isBindWallet: Boolean(data.isBindWallet),
          },
        },
      };
    }

    return {
      httpStatus: 401,
      body: {
        success: false,
        status: 'authentication_failed',
        message: payload.msg || payload.message || 'target site rejected the credentials',
        code: payload.status || payload.code || null,
      },
    };
  }

  async sendLoginSms({ mobile, validate, deviceToken }) {
    const { chinadep } = this.app.config;
    const url = `${chinadep.baseUrl}/sm/api/customer/anonymous/sendLoginSms`;
    const response = await this.request(url, {
      captchaId: chinadep.captchaId,
      mobile,
      validate,
    }, deviceToken, 'GET');
    const payload = response && response.data ? response.data : {};
    if (!response) {
      return { httpStatus: 502, body: { success: false, status: 'upstream_unavailable', message: 'target SMS service is unavailable' } };
    }
    if (response.status !== 200) {
      return { httpStatus: 502, body: { success: false, status: 'upstream_error', message: 'target SMS service returned an unexpected status' } };
    }
    if (payload.code === 1 || payload.success === true) {
      return {
        httpStatus: 200,
        body: {
          success: true,
          status: 'sms_sent',
          message: payload.msg || payload.message || '短信验证码已发送',
          requestId: payload.requestId || null,
        },
      };
    }
    return {
      httpStatus: 422,
      body: {
        success: false,
        status: 'sms_send_failed',
        message: payload.msg || payload.message || '短信验证码发送失败',
        code: payload.status || payload.code || null,
      },
    };
  }

  async loginBySms({ mobile, code, livingCheckReturnUrl, deviceToken }) {
    const { chinadep } = this.app.config;
    const url = `${chinadep.baseUrl}/sm/api/customer/anonymous/registerOrLoginByMobile`;
    const data = { mobile, code };
    const returnUrl = livingCheckReturnUrl || chinadep.livingCheckReturnUrl;
    if (returnUrl) data.livingCheckReturnUrl = returnUrl;
    return this.normalizeLoginResponse(await this.request(url, data, deviceToken), mobile);
  }

  async loginByPassword({ mobile, password, livingCheckReturnUrl, deviceToken }) {
    const { app } = this;
    const { chinadep } = app.config;
    const url = `${chinadep.baseUrl}/sm/api/api/auth/customerUser/loginByPassword`;
    const data = { mobile, password };
    const returnUrl = livingCheckReturnUrl || chinadep.livingCheckReturnUrl;
    if (returnUrl) data.livingCheckReturnUrl = returnUrl;
    return this.normalizeLoginResponse(await this.request(url, data, deviceToken), mobile);
  }

  async verifyLivingCheck({ token, mobile, deviceToken }) {
    const { chinadep } = this.app.config;
    const url = `${chinadep.baseUrl}/sm/api/customer/anonymous/verifyLivingCheck`;
    return this.normalizeLoginResponse(await this.request(url, { token }, deviceToken, 'GET'), mobile);
  }
}

module.exports = ChinadepAuthService;
