import {
  assertAuthSessionGeneration, changeCookieSession, clearAuthSession, getAuthSessionGeneration, requestJson,
} from './request.js';

// The canvas still imports this name for local session cleanup.
export { clearAuthSession as clearTokens } from './request.js';

function postAuth(action, body, { signal, cookieChange, anonymous } = {}, authLibraryResponse = false) {
  return requestJson(`/api/auth/${action}`, { method: 'POST', body, signal, authLibraryResponse, cookieChange, anonymous });
}

export function apiGetSession({ signal } = {}) {
  return requestJson('/api/auth/get-session', { signal, authLibraryResponse: true, cookieRead: true });
}

export async function apiGetSessionIdentity({ signal } = {}) {
  const session = await apiGetSession({ signal });
  if (session === null) return null;
  return requestJson('/api/v1/me', { signal });
}

export function apiLogout() {
  return changeCookieSession(async (signal, cookieChange) => {
    const result = await postAuth('sign-out', {}, { signal, cookieChange }, true);
    clearAuthSession({ notify: true });
    return result;
  });
}

export function apiChangePassword({ currentPassword, newPassword, revokeOtherSessions }, options) {
  if (newPassword.length < 12 || newPassword.length > 128) {
    throw new RangeError('新密码长度须为 12–128 个字符');
  }
  return changeCookieSession((signal, cookieChange) => postAuth('change-password',
    { currentPassword, newPassword, revokeOtherSessions }, { signal, cookieChange }, true), options?.signal);
}

export function sendVerificationCode(phoneNumber, options) {
  return postAuth('phone-number/send-otp', { phoneNumber }, { ...options, anonymous: true });
}

export function loginWithPhone(phoneNumber, code, { signal } = {}) {
  return changeCookieSession(async (scopedSignal, cookieChange) => {
    const result = await postAuth('phone-number/verify', { phoneNumber, code }, { signal: scopedSignal, cookieChange });
    clearAuthSession();
    return result;
  }, signal);
}

// The existing OneLink callback shares the phone-code entry.
export const apiSendCode = sendVerificationCode;

export function apiSendPhoneBindingCode(phoneNumber, options) {
  return postAuth('phone-binding/send-otp', { phoneNumber }, options);
}

export function apiConfirmPhoneBinding(phoneNumber, code, options) {
  return postAuth('phone-binding/confirm', { phoneNumber, code }, options);
}

export function apiSendRebindPhoneCode(phoneNumber, options) {
  return postAuth('phone-rebind/send-otp', { phoneNumber }, options);
}

export function apiRebindPhone(phoneNumber, code, options) {
  return postAuth('phone-rebind/confirm', { phoneNumber, code }, options);
}

export function apiSendAccountDeletionCode(options) {
  return postAuth('account-deletion/send-otp', {}, options);
}

// 微信扫码入口由 W2 切换 HTTP 契约。
export async function apiGetWechatQrCode() {
  if (import.meta.env.VITE_USE_MOCK === 'true') {
    return {
      qrcode_id: 'mock-qr-001',
      raw_qr_code_value: 'https://open.weixin.qq.com/connect/qrconnect?appid=wx2a38a6d71c1b6b72&redirect_uri=https%3A%2F%2Fmiiooai.com%2F&response_type=code&scope=snsapi_login&state=mock-state-001&#wechat_redirect',
      expire_seconds: 120,
    };
  }
  const data = await requestJson('/api/auth/wechat/qrcode');
  const result = {
    qrcode_id: data.qrcode_id || data.session_id,
    raw_qr_code_value: data.raw_qr_code_value || data.qr_code_value,
    expire_seconds: data.expire_seconds || data.expires_in,
  };
  if (!result.qrcode_id || !result.raw_qr_code_value) {
    throw new Error('获取微信二维码失败：接口返回数据不完整');
  }
  return result;
}

async function requestWechat(path, { body, isCurrent }) {
  const generation = getAuthSessionGeneration();
  const check = () => {
    assertAuthSessionGeneration(generation);
    if (!isCurrent()) throw new DOMException('登录流程已失效', 'AbortError');
  };
  check();
  const result = await requestJson(`/api/auth/wechat/${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    body,
    anonymous: true,
  });
  check();
  return result;
}

export function apiPollWechatQrCodeStatus(qrcodeId, { isCurrent = () => true } = {}) {
  if (import.meta.env.VITE_USE_MOCK === 'true') return Promise.resolve({ status: 'pending' });
  return requestWechat(`poll/${encodeURIComponent(qrcodeId)}`, { isCurrent });
}

export function apiCompleteWechatCallback({ code, state }, { isCurrent = () => true } = {}) {
  if (import.meta.env.VITE_USE_MOCK === 'true') return Promise.resolve({ status: 'confirmed' });
  return requestWechat('callback/complete', { body: { code, state }, isCurrent });
}

export function apiConfirmWechatLogin({ session_id, phone, sms_code }, { isCurrent = () => true } = {}) {
  if (import.meta.env.VITE_USE_MOCK === 'true') return Promise.resolve({ status: 'confirmed' });
  return requestWechat('confirm', { body: { session_id, phone, sms_code }, isCurrent });
}
