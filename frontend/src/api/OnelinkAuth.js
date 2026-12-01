import { apiGetSession } from './auth.js';
import {
  assertAuthSessionGeneration, changeCookieSession, getAuthSessionGeneration, notifyCookieRecheck, requestJson,
} from './request.js';
import {
  forgetOnelinkFlow, getActiveOnelinkFlow, getOwnedOnelinkFlow, onelinkReturnPath, rememberOnelinkFlow, requireOnelinkFlow,
} from '../utils/OnelinkLoginFlow.js';

const FLOW_LOCK = 'mio:onelink-flow';
const FLOW_LIFETIME = 10 * 60 * 1000;
let flowQueue = Promise.resolve();

function withFlowLock(operation, signal) {
  const locks = globalThis.navigator?.locks;
  if (locks) return locks.request(FLOW_LOCK, { mode: 'exclusive', signal }, operation);
  const pending = flowQueue.then(operation, operation);
  flowQueue = pending;
  return pending;
}

function post(action, body, options = {}) {
  return requestJson(`/api/auth/onelink/${action}`, {
    ...options, method: 'POST', body, authLibraryResponse: true,
  });
}

function authorizeUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error('万联授权地址配置有误，请联系管理员。');
  }
  const loopback = url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !loopback) || url.username || url.password || url.hash || !url.searchParams.get('enc')) {
    throw new Error('万联授权地址配置有误，请联系管理员。');
  }
  return value;
}

function authorizationInProgress(active) {
  return Object.assign(new Error('此浏览器已有进行中的万联授权。'), {
    code: 'ONELINK_FLOW_ACTIVE', flowId: active.id,
  });
}

let authorization;
export function startOnelinkLogin({ signal, intent = 'login', replaceFlowId } = {}) {
  if (authorization) return authorization;
  const generation = getAuthSessionGeneration();
  authorization = withFlowLock(async () => {
    signal?.throwIfAborted();
    assertAuthSessionGeneration(generation);
    const active = getActiveOnelinkFlow();
    if (active && replaceFlowId === active.id) {
      // The explicit restart is bound to the flow shown in the prompt.
      await post('cancel', {}, { sessionScoped: false });
      forgetOnelinkFlow(active.id);
      signal?.throwIfAborted();
      assertAuthSessionGeneration(generation);
    } else if (active) {
      if (replaceFlowId || !getOwnedOnelinkFlow() || active.intent !== intent) throw authorizationInProgress(active);
      window.location.assign(onelinkReturnPath(active.id));
      return { redirecting: true };
    }

    const flow = { id: crypto.randomUUID(), intent, expiresAt: Date.now() + FLOW_LIFETIME };
    // The server sets a single pending cookie for the browser. Keep the start
    // locked through the response before allowing a later flow to replace it.
    rememberOnelinkFlow(flow);
    try {
      const result = await post('start', { intent, returnPath: onelinkReturnPath(flow.id) }, { sessionScoped: false });
      signal?.throwIfAborted();
      assertAuthSessionGeneration(generation);
      window.location.assign(authorizeUrl(result.url));
      return { redirecting: true };
    } catch (error) {
      forgetOnelinkFlow(flow.id);
      throw error;
    }
  }, signal).catch(error => {
    authorization = undefined;
    throw error;
  });
  return authorization;
}

if (typeof window !== 'undefined') {
  window.addEventListener('pageshow', event => {
    if (event.persisted && authorization) window.location.reload();
  });
}

export async function apiGetOnelinkPending(flowId, { signal } = {}) {
  const flow = requireOnelinkFlow(flowId);
  const { status, intent, candidateToken, onelinkSubMasked, expiresAt } = await requestJson('/api/auth/onelink/pending', {
    signal, authLibraryResponse: true,
  });
  requireOnelinkFlow(flowId);
  if (intent !== flow.intent) throw new Error('万联授权用途已变化，请重新登录。');
  return { status, intent, candidateToken, onelinkSubMasked, expiresAt };
}

export function apiCancelOnelink(flowId, { signal } = {}) {
  return withFlowLock(async () => {
    signal?.throwIfAborted();
    requireOnelinkFlow(flowId);
    const result = await post('cancel', {}, { sessionScoped: false });
    forgetOnelinkFlow(flowId);
    return result;
  }, signal);
}

export function apiSendOnelinkExistingOtp(flowId, candidateToken, phoneNumber, { signal } = {}) {
  return withFlowLock(async () => {
    const current = await apiGetOnelinkPending(flowId, { signal });
    if (current.candidateToken !== candidateToken) throw new Error('本次万联候选已变化，请重新登录。');
    return post('existing/send-otp', { phoneNumber }, { signal, anonymous: true });
  }, signal);
}

export function verifyOnelinkCallbackSession(flowId, { signal } = {}) {
  return withFlowLock(async () => {
    const session = await apiGetSession({ signal });
    if (!session) throw new Error('尚未收到万联登录会话，可以重新检查登录状态。');
    const identity = await requestJson('/api/v1/me', { signal });
    if (identity.sessionId !== session.session.id) throw new Error('登录会话已变化，可以重新检查登录状态。');
    notifyCookieRecheck();
    if (flowId && getOwnedOnelinkFlow()?.id === flowId) forgetOnelinkFlow(flowId);
    return identity;
  }, signal);
}

function complete(flowId, body, { signal } = {}) {
  return withFlowLock(async () => {
    signal?.throwIfAborted();
    requireOnelinkFlow(flowId);
    if (body.action === 'bind_current') {
      const result = await post('complete', body, { signal });
      forgetOnelinkFlow(flowId);
      return result;
    }
    return changeCookieSession(async (scopedSignal, cookieChange) => {
      const result = await post('complete', body, { signal: scopedSignal, cookieChange });
      const identity = await requestJson('/api/v1/me', { signal: scopedSignal, cookieChange });
      if (identity.userId !== result.userId) throw new Error('登录会话已变化，请核对当前账号。');
      forgetOnelinkFlow(flowId);
      return result;
    }, signal);
  }, signal);
}

export function apiCreateOnelinkAccount(flowId, candidateToken, options) {
  return complete(flowId, { action: 'create', candidateToken }, options);
}

export function apiLinkOnelinkAccount(flowId, { candidateToken, phoneNumber, code }, options) {
  return complete(flowId, { action: 'link_existing', candidateToken, phoneNumber, code }, options);
}

export function apiLinkOnelinkRecentAccount(flowId, candidateToken, options) {
  return complete(flowId, { action: 'link_existing', candidateToken }, options);
}

export function apiBindCurrentOnelinkAccount(flowId, candidateToken, options) {
  return complete(flowId, { action: 'bind_current', candidateToken }, options);
}
