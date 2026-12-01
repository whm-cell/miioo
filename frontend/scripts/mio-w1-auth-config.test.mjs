import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { cache, deferred, mockFetch, request, storage } from './lib/mio-contract-harness.mjs';

const auth = await import('../src/api/auth.js');
const assets = await import('../src/api/assets.js');
const user = await import('../src/api/user.js');
const config = await import('../src/api/config.js');
const settings = await import('../src/api/settings.js');

const errorApi = await import('../src/api/error.js');

const providerUrl = '/api/v1/providers/onelink';
const profileUrl = '/api/v1/me/profile?view=display';
const identity = { userId: 'user-a', sessionId: 'session-a' };
const nextIdentity = { userId: 'user-b', sessionId: 'session-b' };
const profile = {
  userId: 'user-a', displayId: 'miioo_TEST01', name: '示例用户',
  avatarAssetId: null, avatarUrl: null, maskedPhoneNumber: '+86138****8000',
  phoneNumberVerified: true, wechatBound: false, wechatNickname: null, onelinkBound: false,
};
const providerView = {
  id: 'provider-a', type: 'onelink', enabled: true, hasKey: true, masked: '***sample',
  credentialVersion: 1, revision: 0, defaultImageWatermark: false, defaultVideoWatermark: false,
  catalog: { current: true, stale: false }, credentialAuthState: 'valid', lastAttempt: null, discovery: null,
};
const serviceError = (status, code, message, requestId = 'request-from-mock') =>
  () => Response.json({ error: { code, message, requestId } }, { status });
const phoneNumber = '13800138000';
const syntheticCode = '000001';

function assertJsonCall(call, method, url, body) {
  assert.equal(call.url, url);
  assert.equal(call.options.method, method);
  assert.equal(call.options.credentials, 'include');
  assert.equal(call.options.headers.has('authorization'), false);
  assert.equal(call.options.headers.get('content-type'), 'application/json');
  assert.deepEqual(JSON.parse(call.options.body), body);
}

test('已有浏览器只移除退役凭证，Cookie API 和原始请求均不发 Bearer', async () => {
  assert.equal(localStorage.getItem('token'), null);
  assert.equal(localStorage.getItem('refresh_token'), null);
  assert.equal(localStorage.getItem('preference'), 'keep');
  const calls = mockFetch([null, {}, {}, () => new Response(null, { status: 204 })]);
  assert.equal(await auth.apiGetSession(), null);
  await request.authFetch('/api/test-json', {
    method: 'PATCH', headers: { authorization: 'Bearer placeholder' }, body: JSON.stringify({ enabled: false }),
    credentials: 'omit',
  });
  const form = new FormData();
  form.set('sample', 'value');
  await request.authFetchForm('/api/test-form', { method: 'POST', body: form });
  await user.apiDeleteNotification('a/b');

  assert.equal(calls[0].options.credentials, 'include');
  assert.equal(calls[0].options.headers.has('authorization'), false);
  assertJsonCall(calls[1], 'PATCH', '/api/test-json', { enabled: false });
  assert.equal(calls[2].options.headers.has('content-type'), false);
  assert.equal(calls[2].options.body, form);
  assert.equal(calls[3].url, '/api/v1/notifications/a%2Fb');
  assert.equal(calls[3].options.method, 'DELETE');
  assert.equal(calls[3].options.body, undefined);
  assert.equal(calls[3].options.headers.has('content-type'), false);
});

test('401 清理缓存、推进会话代际、广播并抛出同一个 Mio 错误', async () => {
  request.setAuthSession(identity);
  for (const medium of ['memory', 'local', 'session']) cache.setCache('saved', 'user-a', { medium });
  const generation = request.getAuthSessionGeneration();
  const events = [];
  window.addEventListener('auth:session-changed', event => events.push(event.type), { once: true });
  window.addEventListener('auth:logout', event => events.push([event.type, event.detail]), { once: true });
  const calls = mockFetch([serviceError(401, 'SESSION_REQUIRED', '请重新登录后再操作')]);
  let received;
  await assert.rejects(auth.apiSendRebindPhoneCode(phoneNumber), error => {
    received = error;
    return error instanceof Error && error.status === 401 && error.code === 'SESSION_REQUIRED' &&
      error.message === '请重新登录后再操作' && error.requestId === 'request-from-mock';
  });
  assert.equal(request.getAuthSessionGeneration(), generation + 1);
  assert.equal(request.hasAuthSession(), false);
  assert.equal(request.getToken(), false);
  assert.deepEqual(events, ['auth:session-changed', ['auth:logout', received]]);
  assert.equal(calls.length, 1);
  for (const medium of ['memory', 'local', 'session']) assert.equal(cache.peekCache('saved', medium), undefined);
  assert.equal(localStorage.getItem('preference'), 'keep');
});

test('上一代会话迟到的成功和 401 都不会回写或退出当前会话', async () => {
  for (const makeResponse of [() => Response.json(profile), serviceError(401, 'UNAUTHORIZED', '旧会话已结束')]) {
    request.setAuthSession(identity);
    const oldResponse = deferred();
    mockFetch([() => oldResponse.promise]);
    const response = user.apiGetProfile();
    request.setAuthSession(nextIdentity);
    oldResponse.resolve(makeResponse());
    await assert.rejects(response, { name: 'AbortError' });
    assert.equal(request.getAuthSessionUserId(), nextIdentity.userId);
  }
});

test('同一 Cookie 会话复核保留缓存，新会话只采用 /me 的权威身份', async () => {
  request.setAuthSession(identity);
  cache.setCache('saved', 'stays', { medium: 'memory' });
  const generation = request.getAuthSessionGeneration();
  const calls = mockFetch([{ session: { id: 'stub' }, user: { id: 'stub' } }, identity, profile, { success: true }]);
  const verified = await auth.apiGetSessionIdentity();
  request.setAuthSession(verified);
  assert.equal(request.getAuthSessionGeneration(), generation);
  assert.equal(cache.peekCache('saved'), 'stays');
  assert.deepEqual(await user.apiGetProfile(), profile);
  assert.deepEqual(calls.slice(0, 3).map(({ url }) => url), ['/api/auth/get-session', '/api/v1/me', profileUrl]);
  await auth.apiLogout();
  assertJsonCall(calls[3], 'POST', '/api/auth/sign-out', {});
  assert.equal(request.hasAuthSession(), false);
  assert.equal(cache.peekCache('saved'), undefined);

  const anonymousCalls = mockFetch([null]);
  assert.equal(await auth.apiGetSessionIdentity(), null);
  assert.equal(anonymousCalls.length, 1);
});

test('公开站点展示可以在登录恢复完成后返回，取消仍终止读取', async () => {
  request.clearAuthSession();
  const site = deferred();
  const display = {
    banner: { imageUrl: 'https://media.invalid/banner.png', isEnabled: true },
    communityQr: { imageUrl: null, isEnabled: false },
  };
  const calls = mockFetch([() => site.promise]);
  const pending = settings.apiGetSiteDisplay();
  request.setAuthSession(identity);
  site.resolve(Response.json(display));
  assert.deepEqual(await pending, display);
  assert.equal(calls[0].url, '/api/v1/site-display');
  assert.equal(calls[0].options.credentials, 'include');

  const controller = new AbortController();
  const cancelled = deferred();
  mockFetch([() => cancelled.promise]);
  const cancelling = settings.apiGetSiteDisplay({ signal: controller.signal });
  controller.abort();
  cancelled.resolve(Response.json(display));
  await assert.rejects(cancelling, { name: 'AbortError' });
});

test('手机号三套接口、改密、资料和注销只发送各自契约字段', async () => {
  const calls = mockFetch(Array.from({ length: 11 }, () => ({ status: true })));
  await auth.sendVerificationCode(phoneNumber);
  await auth.loginWithPhone(phoneNumber, syntheticCode);
  await auth.apiSendPhoneBindingCode(phoneNumber);
  await auth.apiConfirmPhoneBinding(phoneNumber, syntheticCode);
  await auth.apiSendRebindPhoneCode(phoneNumber);
  await auth.apiRebindPhone(phoneNumber, syntheticCode);
  await auth.apiChangePassword({
    currentPassword: 'example-only-old', newPassword: 'example-only-new',
    revokeOtherSessions: false, extra: 1,
  });
  await user.apiUpdateProfile({ name: '新昵称', avatarAssetId: null, phoneNumber });
  await auth.apiSendAccountDeletionCode();
  await user.apiDeleteAccount(syntheticCode);
  await user.apiDeleteAccount();

  const cases = [
    ['POST', '/api/auth/phone-number/send-otp', { phoneNumber }],
    ['POST', '/api/auth/phone-number/verify', { phoneNumber, code: syntheticCode }],
    ['POST', '/api/auth/phone-binding/send-otp', { phoneNumber }],
    ['POST', '/api/auth/phone-binding/confirm', { phoneNumber, code: syntheticCode }],
    ['POST', '/api/auth/phone-rebind/send-otp', { phoneNumber }],
    ['POST', '/api/auth/phone-rebind/confirm', { phoneNumber, code: syntheticCode }],
    ['POST', '/api/auth/change-password', {
      currentPassword: 'example-only-old', newPassword: 'example-only-new', revokeOtherSessions: false,
    }],
    ['PATCH', profileUrl, { name: '新昵称', avatarAssetId: null }],
    ['POST', '/api/auth/account-deletion/send-otp', {}],
    ['DELETE', '/api/v1/me', { code: syntheticCode }],
    ['DELETE', '/api/v1/me', {}],
  ];
  cases.forEach((expected, index) => assertJsonCall(calls[index], ...expected));
  assert.throws(() => auth.apiChangePassword({ newPassword: 'short' }), /12–128/);
  assert.throws(() => auth.apiChangePassword({ newPassword: 'x'.repeat(129) }), /12–128/);
});

test('生产登录入口保留原渠道，邮箱登录与注册入口和请求已移除', async () => {
  const [authSource, loginSource, alternatives] = await Promise.all([
    readFile(new URL('../src/api/auth.js', import.meta.url), 'utf8'),
    readFile(new URL('../src/components/LoginModal.jsx', import.meta.url), 'utf8'),
    readFile(new URL('../src/components/LoginAlternatives.jsx', import.meta.url), 'utf8'),
  ]);
  for (const source of [authSource, loginSource, alternatives]) {
    assert.doesNotMatch(source, /sign-(?:in|up)\/email|apiSign(?:In|Up)Email|邮箱登录|邮箱注册|type=["']email/);
  }
  assert.match(loginSource, /<PhoneLoginView /);
  assert.match(loginSource, /<WechatView /);
  assert.match(alternatives, /startOnelinkLogin/);
});

test('私有 COS 直传保留所有签发头，GIF 先完成上传再归一化和绑定', async () => {
  const uploadHeaders = { 'x-cos-acl': 'private', 'x-cos-example': 'keep-exactly' };
  const uploadUrl = 'https://cos.invalid/path?signature=example';
  const asset = { assetId: 'source-gif', status: 'ready' };
  const saved = { ...profile, avatarAssetId: 'new-webp', avatarUrl: 'https://cos.invalid/avatar?temporary=example' };
  const file = new File(['GIF89a'], '示例.gif', { type: 'image/gif' });
  const controller = new AbortController();
  const calls = mockFetch([
    { assetId: 'source-gif', uploadUrl, uploadHeaders },
    () => new Response(null, { status: 200 }),
    asset,
    { avatarAssetId: 'new-webp' },
    saved,
  ]);
  const avatarAssetId = await user.apiPrepareAvatar(file, { signal: controller.signal });
  assert.deepEqual(await user.apiUpdateProfile({ avatarAssetId }, { signal: controller.signal }), saved);
  assertJsonCall(calls[0], 'POST', '/api/v1/assets/uploads', { filename: file.name, contentType: file.type, size: file.size });
  assert.equal(calls[1].url, uploadUrl);
  assert.equal(calls[1].options.method, 'PUT');
  assert.equal(calls[1].options.credentials, 'omit');
  assert.deepEqual(calls[1].options.headers, uploadHeaders);
  assert.equal(calls[1].options.body, file);
  assertJsonCall(calls[2], 'POST', '/api/v1/assets/source-gif/complete', {});
  assertJsonCall(calls[3], 'POST', '/api/v1/me/profile/avatar/normalize', { sourceAssetId: 'source-gif' });
  assertJsonCall(calls[4], 'PATCH', profileUrl, { avatarAssetId: 'new-webp' });
  controller.abort();
  assert.ok(calls.every(call => call.options.signal.aborted));
  assert.equal(localStorage.getItem('avatarUrl'), null);
});

test('普通头像使用登记资产，上传失败、取消或换号后不进入完成步骤', async () => {
  const file = new File(['png'], 'avatar.png', { type: 'image/png' });
  const grant = { assetId: 'png', uploadUrl: 'https://cos.invalid/user-png' };
  let calls = mockFetch([grant, () => new Response(null, { status: 200 }), { assetId: 'png', status: 'ready' }]);
  assert.equal(await user.apiPrepareAvatar(file), 'png');
  assert.equal(calls.length, 3);

  calls = mockFetch([grant, () => new Response(null, { status: 403 })]);
  await assert.rejects(assets.uploadAssetToCos(file), { status: 403 });
  assert.equal(calls.length, 2);

  for (const boundary of ['cancel', 'account']) {
    request.setAuthSession(identity);
    const pendingPut = deferred();
    const enteredPut = deferred();
    const signal = new AbortController();
    calls = mockFetch([grant, () => { enteredPut.resolve(); return pendingPut.promise; }]);
    const pending = assets.uploadAssetToCos(file, { signal: signal.signal });
    await enteredPut.promise;
    if (boundary === 'cancel') signal.abort();
    else request.setAuthSession(nextIdentity);
    pendingPut.resolve(new Response(null, { status: 200 }));
    await assert.rejects(pending, { name: 'AbortError' });
    assert.equal(calls.length, 2);
  }
});

test('OneLink 六接口保留合法的 0、false、null 和空字符串，完整目录保留未分类', async () => {
  const classifiedImage = {
    modelRef: 'image-ref', modelId: 'image-id', category: 'image', runnable: false, unavailableReason: 'ADAPTER_PENDING',
    image: { runnable: true, unavailableReason: null },
  };
  const uncategorized = { modelRef: 'unknown-ref', modelId: 'unknown-id', category: null, runnable: false, unavailableReason: 'ADAPTER_PENDING' };
  const emptySuccess = { status: 'connected', ids: [] };
  const failure = { status: 'failed', ids: [], error: 'UPSTREAM_AUTH_REJECTED' };
  const video = { video: { runnable: true, unavailableReason: null }, runnable: false };
  const videoPending = { video: { runnable: false, unavailableReason: 'ADAPTER_PENDING' }, runnable: true };
  assert.equal(config.getModelAvailability(video, 'video').runnable, true);
  assert.equal(config.getModelAvailability(videoPending, 'video').unavailableReason, 'ADAPTER_PENDING');
  const calls = mockFetch([
    null, providerView, providerView, emptySuccess, failure,
    { provider: providerView, items: [classifiedImage, uncategorized], defaults: [] },
    { provider: providerView, items: [classifiedImage], defaults: [] },
    providerView, providerView,
  ]);
  assert.equal(await config.apiGetProvider(), null);
  await config.apiSaveProviderCredential({ apiKey: 'fixture-only', expectedRevision: 0, owner: 'discard' });
  await settings.apiUpdateWatermarkSettings({ expectedRevision: 0, defaultImageWatermark: false, defaultVideoWatermark: true });
  assert.deepEqual(await config.apiTestConnection(), emptySuccess);
  assert.deepEqual(await config.apiTestConnection(), failure);
  const { items } = await config.apiGetProviderModels();
  assert.equal(items[1].category, null);
  assert.equal(items[1].unavailableReason, 'ADAPTER_PENDING');
  assert.equal(config.getModelAvailability(items[0], 'image').runnable, true);
  assert.equal(config.getModelAvailability(items[0], 'chat').runnable, false);
  assert.deepEqual(await config.apiListModels({ category: 'image' }), [classifiedImage]);
  await config.apiUpdateProviderModel({ modelRef: 'unknown-ref', expectedRevision: 0, name: null, description: '', extra: 'discard' });
  await config.apiUpdateProviderModel({ modelRef: 'chat-ref', expectedRevision: 0, usage: 'chat', enabled: false, isDefault: false });

  assertJsonCall(calls[1], 'PUT', providerUrl + '/credential', { apiKey: 'fixture-only', expectedRevision: 0 });
  assertJsonCall(calls[2], 'PATCH', providerUrl, { expectedRevision: 0, defaultImageWatermark: false, defaultVideoWatermark: true });
  assertJsonCall(calls[3], 'POST', providerUrl + '/test', {});
  assert.equal(calls[5].url, providerUrl + '/models');
  assert.equal(calls[6].url, providerUrl + '/models?category=image');
  assertJsonCall(calls[7], 'PATCH', providerUrl + '/models', { modelRef: 'unknown-ref', expectedRevision: 0, name: null, description: '' });
  assertJsonCall(calls[8], 'PATCH', providerUrl + '/models', { modelRef: 'chat-ref', expectedRevision: 0, usage: 'chat', enabled: false, isDefault: false });
});

test('409 只回读当前修订，用户确认后仍须主动再次提交', async () => {
  const latest = { ...providerView, revision: 11, enabled: false };
  const calls = mockFetch([serviceError(409, 'PROVIDER_REVISION_CONFLICT', '已经更新'), latest, latest]);
  let conflict;
  await assert.rejects(config.apiSaveProviderCredential({ apiKey: 'fixture-only', expectedRevision: 0 }), error => {
    conflict = error;
    return error instanceof Error && error.status === 409 && error.code === 'PROVIDER_REVISION_CONFLICT' &&
      error.requestId === 'request-from-mock' && error.message === '已经更新';
  });
  assert.deepEqual(conflict.currentProvider, latest);
  assert.deepEqual(calls.map(call => [call.options.method ?? 'GET', call.url]), [
    ['PUT', providerUrl + '/credential'], ['GET', providerUrl],
  ]);

  const source = await readFile(new URL('../src/components/ApiConfigModal.jsx', import.meta.url), 'utf8');
  const body = source.slice(source.indexOf('  const resolveConflict ='), source.indexOf('\n  const close ='));
  let draft = 'fixture-only';
  let confirmed;
  const confirm = new Function('conflict', 'setApiKey', 'setTestStatus', 'applyProvider', 'setConflict',
    body + '\nreturn resolveConflict;')(conflict, value => { draft = value; }, () => {}, value => { confirmed = value; }, () => {});
  confirm(true, conflict.currentProvider);
  assert.equal(confirmed.revision, 11);
  assert.equal(draft, 'fixture-only');
  assert.equal(calls.length, 2);
  await config.apiSaveProviderCredential({ apiKey: draft, expectedRevision: confirmed.revision });
  assertJsonCall(calls[2], 'PUT', providerUrl + '/credential', { apiKey: draft, expectedRevision: 11 });
});

test('创作日志续页透传游标，计数与全部已读保留 0', async () => {
  const cursor = 'opaque cursor/+';
  const calls = mockFetch([
    { items: [], page: 1, pageSize: 10, hasMore: true, nextCursor: cursor },
    { items: [], page: 2, pageSize: 10, hasMore: false, nextCursor: null },
    { unreadCount: 0 }, { ok: true }, { updatedCount: 0 },
  ]);
  const first = await user.apiGetNotifications();
  await user.apiGetNotifications({ page: 2, cursor: first.nextCursor });
  assert.throws(() => user.apiGetNotifications({ page: 2 }), /游标/);
  assert.deepEqual(await user.apiGetUnreadCount(), { unreadCount: 0 });
  await user.apiMarkNotificationRead('sample');
  assert.deepEqual(await user.apiMarkAllNotificationsRead(), { updatedCount: 0 });

  const firstQuery = new URL(calls[0].url, 'https://app.invalid').searchParams;
  const secondQuery = new URL(calls[1].url, 'https://app.invalid').searchParams;
  assert.deepEqual(Object.fromEntries(firstQuery), { type: 'creation_log', page: '1', pageSize: '10' });
  assert.deepEqual(Object.fromEntries(secondQuery), { type: 'creation_log', page: '2', pageSize: '10', cursor });
  assert.equal(calls[2].url, '/api/v1/notifications/unread-count?type=creation_log');
  assertJsonCall(calls[3], 'PATCH', '/api/v1/notifications/sample/read', {});
  assertJsonCall(calls[4], 'POST', '/api/v1/notifications/read-all', { type: 'creation_log' });
});

test('跨标签换号后，休眠标签的旧写入与旧回执失效，重新校验后才恢复', async () => {
  const code = (await readFile(new URL('../src/api/request.js', import.meta.url), 'utf8'))
    .replace(/^import .*;$/gm, '').replace(/^export /gm, '');
  const createTab = new Function('window', 'localStorage', 'fetch', 'readMioResponseError', 'clearAllCache',
    code + '\nreturn { SHARED_COOKIE_SESSION_EVENT, requestJson, setAuthSession, changeCookieSession, getAuthSessionUserId };');
  const sharedStorage = storage();
  const requests = [];
  let cookieOwner = identity;
  const oldRead = deferred();
  const sender = (url, options) => {
    requests.push({ url, options, cookieOwner });
    if (url === profileUrl && options.method === undefined) return oldRead.promise;
    return Promise.resolve(Response.json(cookieOwner));
  };
  const eventsA = new EventTarget();
  const a = createTab(eventsA, sharedStorage, sender, errorApi.readMioResponseError, () => {});
  const b = createTab(new EventTarget(), sharedStorage, sender, errorApi.readMioResponseError, () => {});
  let events = 0;
  eventsA.addEventListener(a.SHARED_COOKIE_SESSION_EVENT, () => events++);
  a.setAuthSession(identity);
  b.setAuthSession(identity);

  const earlier = a.requestJson(profileUrl);
  const oldRequest = requests[0];

  await assert.rejects(b.changeCookieSession(() => { throw Object.assign(new Error('输入有误'), { status: 400 }); }));
  assert.equal(sharedStorage.getItem('mio:cookie-session-stamp'), null);

  const switching = deferred();
  const startedSwitch = deferred();
  const switchRequest = b.changeCookieSession(async () => {
    startedSwitch.resolve();
    await switching.promise;
    cookieOwner = nextIdentity;
  });

  await startedSwitch.promise;
  // The sleeping tab has not received the storage event and still shows A's draft.
  const oldDraft = a.requestJson(profileUrl, { method: 'PATCH', body: { name: 'previous owner draft' } });
  assert.equal(requests.length, 1);
  switching.resolve();
  await switchRequest;
  await assert.rejects(oldDraft, { name: 'AbortError' });
  assert.equal(oldRequest.options.signal.aborted, true);
  oldRead.resolve(Response.json(profile));
  await assert.rejects(earlier, { name: 'AbortError' });
  assert.equal(events, 1);
  assert.equal(a.getAuthSessionUserId(), null);
  await assert.rejects(a.requestJson(providerUrl, { method: 'PATCH', body: { enabled: false } }), { name: 'AbortError' });
  assert.equal(requests.length, 1);

  const verified = await a.requestJson('/api/v1/me');
  assert.deepEqual(verified, nextIdentity);
  a.setAuthSession(verified);
  await a.requestJson(profileUrl, { method: 'PATCH', body: { name: 'current owner draft' } });
  assert.deepEqual(JSON.parse(requests.at(-1).options.body), { name: 'current owner draft' });
  assert.equal(requests.at(-1).cookieOwner.userId, nextIdentity.userId);
  assert.match(sharedStorage.getItem('mio:cookie-session-stamp'), /^[0-9a-f-]{36}$/i);
});

test('共享退出 API 只触发一次本标签注销事件', async () => {
  request.setAuthSession(identity);
  let notifications = 0;
  const notified = () => notifications++;
  window.addEventListener('auth:logout', notified);
  try {
    const calls = mockFetch([{ success: true }]);
    await auth.apiLogout();
    auth.clearTokens();
    assert.equal(notifications, 1);
    assert.equal(request.hasAuthSession(), false);
    assertJsonCall(calls[0], 'POST', '/api/auth/sign-out', {});
  } finally {
    window.removeEventListener('auth:logout', notified);
  }
});

test('冲突首次回读失败时保留原 409，只重试读取后才有确认所需快照', async () => {
  const latest = { ...providerView, revision: 12, enabled: false };
  const calls = mockFetch([
    serviceError(409, 'PROVIDER_REVISION_CONFLICT', '已经更新', 'conflict-id'),
    serviceError(503, 'PROVIDER_UNAVAILABLE', '暂时读不到', 'read-id'),
    latest,
  ]);
  let conflict;
  await assert.rejects(config.apiUpdateProvider({ expectedRevision: 0, enabled: true }), error => {
    conflict = error;
    return error.code === 'PROVIDER_REVISION_CONFLICT' && error.requestId === 'conflict-id';
  });
  assert.equal(conflict.currentProvider, undefined);
  assert.equal(conflict.providerReadError.requestId, 'read-id');
  const source = await readFile(new URL('../src/components/apiConfig/ProviderRevisionDialog.jsx', import.meta.url), 'utf8');
  const body = source.slice(source.indexOf('  const retryRead ='), source.indexOf('\n  return ('));
  let readError = conflict.providerReadError.message;
  let currentProvider;
  const retry = new Function('request', 'setLoading', 'setProvider', 'setReadError', 'apiGetProvider',
    body + '\nreturn retryRead;')({ current: null }, () => {}, value => { currentProvider = value; },
    value => { readError = value; }, config.apiGetProvider);
  await retry();
  assert.deepEqual(currentProvider, latest);
  assert.equal(readError, undefined);
  assert.deepEqual(calls.map(call => [call.options.method ?? 'GET', call.url]), [
    ['PATCH', providerUrl], ['GET', providerUrl], ['GET', providerUrl],
  ]);
});

test('抽屉关闭后通知写入仍更新首页未读数，乱序回执或换号不会覆盖', async () => {
  const source = await readFile(new URL('../src/pages/Home.jsx', import.meta.url), 'utf8');
  const a = source.indexOf('  const readUnreadCount =');
  const b = source.indexOf('\n  }, [showToast]);', a) + '\n  }, [showToast]);'.length;
  const countRead = source.slice(a, b);
  const observerStart = source.indexOf('    const onMutation = ({ detail })');
  const observerEnd = source.indexOf('\n  }, [currentUser.userId, readUnreadCount]);', observerStart);
  const observer = source.slice(observerStart, observerEnd);
  assert.ok(a >= 0 && observerStart >= 0);

  request.setAuthSession(identity);
  let unreadCount;
  const readUnreadCount = new Function('useCallback', 'hasAuthSession', 'unreadCountRead', 'apiGetUnreadCount', 'setUnreadCount',
    'showToast', countRead + '\nreturn readUnreadCount;')(fn => fn, request.hasAuthSession, { current: 0 },
    user.apiGetUnreadCount, value => { unreadCount = value; }, () => {});
  const unmountHome = new Function('currentUser', 'getAuthSessionGeneration', 'CREATION_NOTIFICATIONS_CHANGED', 'readUnreadCount',
    observer)(identity, request.getAuthSessionGeneration, user.CREATION_NOTIFICATIONS_CHANGED, readUnreadCount);
  let drawerUpdated = false;
  const refreshDrawer = () => { drawerUpdated = true; };
  window.addEventListener(user.CREATION_NOTIFICATIONS_CHANGED, refreshDrawer);
  try {
    const earlierCount = deferred();
    const write = deferred();
    const enteredWrite = deferred();
    const refreshed = deferred();
    const calls = mockFetch([
      () => earlierCount.promise,
      () => { enteredWrite.resolve(); return write.promise; },
      () => { refreshed.resolve(); return Response.json({ unreadCount: 0 }); },
    ]);
    const earlier = readUnreadCount();
    const mutation = user.apiMarkAllNotificationsRead();
    await enteredWrite.promise;
    window.removeEventListener(user.CREATION_NOTIFICATIONS_CHANGED, refreshDrawer);
    write.resolve(Response.json({ updatedCount: 4 }));
    await mutation;
    await refreshed.promise;
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(drawerUpdated, false);
    assert.equal(unreadCount, 0);
    earlierCount.resolve(Response.json({ unreadCount: 4 }));
    await earlier;
    const reopenedDrawer = { unreadCount };
    assert.equal(reopenedDrawer.unreadCount, 0);
    assert.equal(calls.length, 3);

    const oldMutationResponse = deferred();
    const oldMutationEntered = deferred();
    const oldCalls = mockFetch([() => { oldMutationEntered.resolve(); return oldMutationResponse.promise; }]);
    const oldMutation = user.apiMarkNotificationRead('old-notification');
    await oldMutationEntered.promise;
    request.setAuthSession(nextIdentity);
    oldMutationResponse.resolve(Response.json({ ok: true }));
    await assert.rejects(oldMutation, { name: 'AbortError' });
    assert.equal(oldCalls.length, 1);
  } finally {
    window.removeEventListener(user.CREATION_NOTIFICATIONS_CHANGED, refreshDrawer);
    unmountHome();
  }
});

test('账户菜单头像失效只回读一次，同账号可采用新的临时地址', async () => {
  const source = await readFile(new URL('../src/components/AccountMenu.jsx', import.meta.url), 'utf8');
  const body = source.slice(source.indexOf('  const handleAvatarError'), source.indexOf('  const [open,', source.indexOf('  const handleAvatarError')));
  const original = 'https://cos.invalid/avatar?expired=example';
  const renewed = 'https://cos.invalid/avatar?fresh=example';
  const avatarAssetId = 'asset-a';
  const refresh = { current: null };
  const view = nextIdentity;
  let displayed;
  const makeErrorHandler = refreshed => new Function('refresh', 'refreshed', 'avatarUrl', 'avatarAssetId',
    'setAvatarRefresh', 'apiGetProfile', 'getAuthSessionGeneration', 'getAuthSessionUserId',
    body + '\nreturn handleAvatarError;')(refresh, refreshed, original, avatarAssetId, value => { displayed = value.url; },
    user.apiGetProfile, request.getAuthSessionGeneration, request.getAuthSessionUserId);
  request.setAuthSession(view);
  const calls = mockFetch([{ ...profile, userId: view.userId, avatarAssetId, avatarUrl: renewed }]);
  const initialError = makeErrorHandler(false);
  initialError();
  initialError();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(displayed, renewed);
  assert.equal(calls.length, 1);
  makeErrorHandler(true)();
  assert.equal(displayed, null);
  assert.equal(calls.length, 1);
});

test('已发出的登出收到响应头但正文丢失，同一标签重读会话并且不会重放', async () => {
  request.setAuthSession(identity);
  let events = 0;
  const hydrated = deferred();
  const reconcile = () => {
    events++;
    auth.apiGetSessionIdentity().then(hydrated.resolve, hydrated.reject);
  };
  window.addEventListener(request.SHARED_COOKIE_SESSION_EVENT, reconcile);
  try {
    const calls = mockFetch([() => new Response('', { headers: { 'Content-Type': 'application/json' } }), null]);
    await assert.rejects(auth.apiLogout(), SyntaxError);
    assert.equal(await hydrated.promise, null);
    assert.deepEqual(calls.map(({ url }) => url), ['/api/auth/sign-out', '/api/auth/get-session']);
    assert.equal(events, 1);
    assert.equal(request.hasAuthSession(), false);
  } finally {
    window.removeEventListener(request.SHARED_COOKIE_SESSION_EVENT, reconcile);
  }
});

test('登录响应头到达后取消正文读取，仍复核本窗口实际 Cookie', async () => {
  request.setAuthSession(identity);
  let events = 0;
  const hydrated = deferred();
  const enteredBody = deferred();
  const stoppedBody = deferred();
  const abort = new AbortController();
  const reconcile = () => {
    events++;
    auth.apiGetSessionIdentity().then(verified => {
      request.setAuthSession(verified);
      hydrated.resolve(verified);
    }, hydrated.reject);
  };
  window.addEventListener(request.SHARED_COOKIE_SESSION_EVENT, reconcile);
  try {
    const calls = mockFetch([
      () => ({
        ok: true, status: 200,
        json() { enteredBody.resolve(); return stoppedBody.promise; },
      }),
      { session: { id: nextIdentity.sessionId } },
      nextIdentity,
    ]);
    const pending = auth.loginWithPhone(phoneNumber, syntheticCode, { signal: abort.signal });
    await enteredBody.promise;
    abort.abort();
    stoppedBody.reject(abort.signal.reason);
    await assert.rejects(pending, { name: 'AbortError' });
    assert.deepEqual(await hydrated.promise, nextIdentity);
    assert.equal(request.getAuthSessionUserId(), nextIdentity.userId);
    assert.equal(events, 1);
    assert.deepEqual(calls.map(({ url }) => url), ['/api/auth/phone-number/verify', '/api/auth/get-session', '/api/v1/me']);
  } finally {
    window.removeEventListener(request.SHARED_COOKIE_SESSION_EVENT, reconcile);
  }
});

test('请求发送前取消及明确 400 都保留身份、草稿和共享标记', async () => {
  request.setAuthSession(identity);
  cache.setCache('draft-fixture', 'keep');
  const stamp = localStorage.getItem('mio:cookie-session-stamp');
  const generation = request.getAuthSessionGeneration();
  const abort = new AbortController();
  abort.abort();
  const calls = mockFetch([serviceError(400, 'INVALID_OTP', '验证码错误')]);
  await assert.rejects(auth.loginWithPhone(phoneNumber, syntheticCode, { signal: abort.signal }), { name: 'AbortError' });
  assert.equal(calls.length, 0);
  await assert.rejects(auth.loginWithPhone(phoneNumber, syntheticCode), { status: 400, code: 'INVALID_OTP' });
  assert.equal(calls.length, 1);
  assert.equal(localStorage.getItem('mio:cookie-session-stamp'), stamp);
  assert.equal(request.getAuthSessionGeneration(), generation);
  assert.equal(request.getAuthSessionUserId(), identity.userId);
  assert.equal(cache.peekCache('draft-fixture'), 'keep');
});
