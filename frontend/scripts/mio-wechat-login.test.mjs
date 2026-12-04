import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { deferred, mockFetch, request } from './lib/mio-contract-harness.mjs';

const auth = await import('../src/api/auth.js');
const { startWechatQrFlow } = await import('../src/components/auth/WechatQrFlow.js');
const origin = 'https://wechat-offline.invalid';
const createUrl = '/api/auth/wechat/qr-session';
const qrcodeId = '42f7eb90-c792-4b9b-bc23-1f73489fc115';
const pollUrl = `${createUrl}/${qrcodeId}/poll`;
const sessionUrl = '/api/auth/get-session';
const candidateUrl = '/api/auth/wechat/pending';
const identity = { userId: 'existing-account', sessionId: 'authorized-session' };
const session = { session: { id: identity.sessionId }, user: { id: identity.userId } };
const otherIdentity = { userId: 'other-account', sessionId: 'other-session' };
const pollCall = ['GET', pollUrl];
const observation = [['GET', sessionUrl], pollCall];
const candidate = {
  status: 'candidate_ready', candidateToken: 'opaque-fixture', wechatNickname: '扫码测试',
  expiresAt: '2099-12-31T00:00:00.000Z',
};
const phoneNumber = '+8613800000000';
const code = '123456';
const cookieStamp = () => localStorage.getItem('mio:cookie-session-stamp');

function qrFixture(callbackOrigin = origin) {
  const url = new URL('https://open.weixin.qq.com/connect/qrconnect');
  url.searchParams.set('appid', 'test-only');
  url.searchParams.set('redirect_uri', `${callbackOrigin}/api/auth/callback/wechat`);
  url.searchParams.set('state', 'test-only');
  return { qrcode_id: qrcodeId, authorization_url: url.href, expire_seconds: 300 };
}

function checkCalls(calls, expected) {
  assert.equal(calls.length, expected.length);
  for (const [index, [method, url, body]] of expected.entries()) {
    const call = calls[index];
    assert.equal(call.url, url);
    assert.equal(call.options.method ?? 'GET', method);
    assert.equal(call.options.credentials, 'include');
    assert.equal(call.options.headers.has('Authorization'), false);
    if (body === undefined) assert.equal(call.options.body, undefined);
    else {
      assert.equal(call.options.headers.get('Content-Type'), 'application/json');
      assert.deepEqual(JSON.parse(call.options.body), body);
    }
  }
}

function errorResponse(status, code, message = '本地替身错误') {
  return Response.json({ error: { code, message, requestId: 'req-offline' } }, { status });
}

function observeQr(t) {
  window.location = { origin };
  globalThis.document = new EventTarget();
  document.hidden = false;
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const values = { qr: [], identities: [], candidates: [], statuses: [], rechecks: [] };
  const flow = startWechatQrFlow({
    onQr: value => values.qr.push(value), onCandidate: value => values.candidates.push(value),
    onSuccess: value => values.identities.push(value), onStatus: value => values.statuses.push(value),
    onRecheckSession: () => values.rechecks.push(true),
  });
  t.after(() => flow.stop());
  return { flow, ...values };
}

function requestCookieRecheck() {
  window.dispatchEvent(new CustomEvent(request.SHARED_COOKIE_SESSION_EVENT, { detail: request.WECHAT_COOKIE_RECHECK }));
}

function drain() {
  return new Promise(resolve => setImmediate(resolve));
}

async function tick(t, ms) {
  t.mock.timers.tick(ms);
  await drain();
}

test('扫码、候选、专用验证码和显式关联只发送 Mio 契约字段', async () => {
  const createResult = qrFixture();
  const confirmed = { status: true, action: 'create', userId: identity.userId };
  const linked = { ...confirmed, action: 'link_existing' };
  const calls = mockFetch([
    () => Response.json(createResult, { status: 201 }),
    { status: 'pending' }, candidate, { status: 'pending_confirm' }, { status: true, expiresIn: 300 },
    confirmed, identity, linked, identity, linked, identity,
  ]);
  assert.deepEqual(await auth.apiStartWechatQrSession({ origin }), createResult);
  assert.deepEqual(await auth.apiPollWechatQrSession(qrcodeId), { status: 'pending' });
  assert.deepEqual(await auth.apiGetWechatPendingForQr(qrcodeId), candidate);
  assert.deepEqual(await auth.apiSendWechatPendingOtp(phoneNumber), { status: true, expiresIn: 300 });
  assert.deepEqual(await auth.apiCreateWechatAccount(candidate.candidateToken), identity);
  assert.deepEqual(await auth.apiLinkWechatAccount({ candidateToken: candidate.candidateToken, phoneNumber, code, userId: 'ignored' }), identity);
  assert.deepEqual(await auth.apiLinkWechatRecentAccount(candidate.candidateToken), identity);
  checkCalls(calls, [
    ['POST', createUrl, {}], ['GET', pollUrl], ['GET', candidateUrl], ['GET', pollUrl],
    ['POST', `${candidateUrl}/send-otp`, { phoneNumber }],
    ['POST', `${candidateUrl}/confirm`, { action: 'create', candidateToken: candidate.candidateToken }],
    ['GET', '/api/v1/me'],
    ['POST', `${candidateUrl}/confirm`, { action: 'link_existing', candidateToken: candidate.candidateToken, phoneNumber, code }],
    ['GET', '/api/v1/me'],
    ['POST', `${candidateUrl}/confirm`, { action: 'link_existing', candidateToken: candidate.candidateToken }],
    ['GET', '/api/v1/me'],
  ]);
  assert.equal(localStorage.getItem('candidateToken'), null);
});

test('固定回调与当前页面异源时不把授权地址交给二维码组件', async () => {
  const calls = mockFetch([qrFixture('https://different.invalid')]);
  await assert.rejects(auth.apiStartWechatQrSession({ origin }), {
    code: 'WECHAT_CALLBACK_ORIGIN_MISMATCH',
    message: '微信回调与当前页面不同源。请使用已映射到本地服务的测试域打开页面。',
  });
  checkCalls(calls, [['POST', createUrl, {}]]);
});

test('关闭再打开时等旧创建响应结束才签发新二维码，旧响应不进入界面', async () => {
  const firstResponse = deferred();
  const calls = mockFetch([() => firstResponse.promise, qrFixture()]);
  const controller = new AbortController();
  const first = auth.apiStartWechatQrSession({ origin, signal: controller.signal });
  const retired = assert.rejects(first, { name: 'AbortError' });
  await drain();
  controller.abort();
  const second = auth.apiStartWechatQrSession({ origin });
  await drain();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].options.signal?.aborted, undefined);
  firstResponse.resolve(Response.json(qrFixture()));
  await retired;
  assert.deepEqual(await second, qrFixture());
  checkCalls(calls, [['POST', createUrl, {}], ['POST', createUrl, {}]]);
});

for (const reason of ['关闭', '切换账号']) {
  test(`${reason}时迟到的二维码轮询结果按会话隔离`, async () => {
    request.clearAuthSession();
    const response = deferred();
    const calls = mockFetch([() => response.promise]);
    const controller = new AbortController();
    const result = auth.apiPollWechatQrSession(qrcodeId, { signal: controller.signal });
    const aborted = assert.rejects(result, { name: 'AbortError' });
    await drain();
    if (reason === '关闭') controller.abort();
    else request.setAuthSession(identity);
    response.resolve(Response.json({ status: 'confirmed' }));
    await aborted;
    checkCalls(calls, [['GET', pollUrl]]);
    request.clearAuthSession();
  });
}

test('二维码显示后串行等待，401 仍广播并用同一个码复核，只有确认且读取 /me 后发布会话变更', async t => {
  request.clearAuthSession();
  const stamp = cookieStamp();
  const broadcasts = [];
  const onLogout = event => broadcasts.push(event.detail);
  window.addEventListener('auth:logout', onLogout);
  t.after(() => window.removeEventListener('auth:logout', onLogout));
  const pendingResponse = deferred();
  const read = deferred();
  const calls = mockFetch([
    qrFixture(), () => pendingResponse.promise,
    () => errorResponse(401, 'UNAUTHORIZED'),
    session, { status: 'confirmed' }, () => read.promise,
  ]);
  const flow = observeQr(t);
  await drain();
  assert.deepEqual(flow.qr, [qrFixture().authorization_url]);
  await tick(t, 1000);
  await tick(t, 9000);
  assert.equal(calls.length, 2);
  pendingResponse.resolve(Response.json({ status: 'pending' }));
  await drain();
  await tick(t, 1000);
  assert.equal(broadcasts.length, 1);
  assert.equal(broadcasts[0].code, 'UNAUTHORIZED');
  assert.equal(broadcasts[0].requestId, 'req-offline');
  assert.equal(flow.statuses.at(-1).kind, 'checking');
  assert.deepEqual(flow.identities, []);
  assert.equal(cookieStamp(), stamp);
  await tick(t, 1500);
  assert.equal(calls.length, 6);
  assert.deepEqual(flow.identities, []);
  assert.equal(cookieStamp(), stamp);
  read.resolve(Response.json(identity));
  await drain();
  assert.deepEqual(flow.identities, [identity]);
  assert.notEqual(cookieStamp(), stamp);
  await tick(t, 12000);
  checkCalls(calls, [['POST', createUrl, {}], pollCall, pollCall, ...observation, ['GET', '/api/v1/me']]);
});

test('普通等待 180 次只查询二维码，完成通知后同码可继续确认', async t => {
  const pending = { status: 'pending' };
  const calls = mockFetch([
    qrFixture(), ...Array(180).fill(pending), session, { status: 'confirmed' }, identity,
  ]);
  const flow = observeQr(t);
  await drain();
  for (let remaining = 180; remaining > 0; remaining--) await tick(t, 1000);
  checkCalls(calls, [['POST', createUrl, {}], ...Array(180).fill(pollCall)]);
  assert.deepEqual(flow.identities, []);

  requestCookieRecheck();
  await tick(t, 1000);
  assert.deepEqual(flow.identities, [identity]);
  checkCalls(calls, [
    ['POST', createUrl, {}], ...Array(180).fill(pollCall), ...observation, ['GET', '/api/v1/me'],
  ]);
});

test('原生完成通知迟于 confirmed 回执时，只触发当前 Cookie 复核', async t => {
  const calls = mockFetch([qrFixture(), { status: 'confirmed' }]);
  const flow = observeQr(t);
  await drain();
  await tick(t, 1000);
  assert.deepEqual(flow.identities, []);
  assert.deepEqual(flow.rechecks, [true]);
  checkCalls(calls, [['POST', createUrl, {}], pollCall]);
});

test('原生回调在已绑定二维码消费和读 /me 之间更换 Cookie，只复核当前会话', async t => {
  const calls = mockFetch([qrFixture(), session, { status: 'confirmed' }, otherIdentity]);
  const flow = observeQr(t);
  await drain();
  requestCookieRecheck();
  await tick(t, 1000);
  assert.deepEqual(flow.identities, []);
  assert.deepEqual(flow.rechecks, [true]);
  assert.match(flow.statuses.at(-1).message, /核对当前账号/);
  checkCalls(calls, [['POST', createUrl, {}], ...observation, ['GET', '/api/v1/me']]);
});

for (const next of [identity, otherIdentity]) {
  test(`已消费的二维码遇到临时读取失败，只复核原会话：${next.sessionId}`, async t => {
    const calls = mockFetch([
      qrFixture(), session, { status: 'confirmed' }, () => errorResponse(503, 'AUTH_UNAVAILABLE'), next,
    ]);
    const flow = observeQr(t);
    await drain();
    requestCookieRecheck();
    await tick(t, 1000);
    assert.deepEqual(flow.identities, []);
    await tick(t, 1500);
    const matched = next === identity;
    assert.deepEqual(flow.identities, matched ? [identity] : []);
    assert.deepEqual(flow.rechecks, matched ? [] : [true]);
    checkCalls(calls, [['POST', createUrl, {}], ...observation, ['GET', '/api/v1/me'], ['GET', '/api/v1/me']]);
  });
}

test('原生回调跨标签广播仅触发 Cookie 复核，不含用户身份', t => {
  request.setAuthSession(identity);
  const stamp = cookieStamp();
  request.notifyWechatCookieRecheck();
  const callbackStamp = cookieStamp();
  assert.notEqual(callbackStamp, stamp);
  assert.match(callbackStamp, /^wechat-callback:[0-9a-f-]{36}$/);
  assert.equal(request.getAuthSessionUserId(), identity.userId);
  const previousTab = Object.assign(new Event('storage'), { key: 'mio:cookie-session-stamp' });
  const received = [];
  const onRecheck = event => received.push(event.detail);
  window.addEventListener(request.SHARED_COOKIE_SESSION_EVENT, onRecheck);
  t.after(() => window.removeEventListener(request.SHARED_COOKIE_SESSION_EVENT, onRecheck));
  localStorage.setItem('mio:cookie-session-stamp', 'wechat-callback:other-window');
  window.dispatchEvent(previousTab);
  assert.deepEqual(received, [request.WECHAT_COOKIE_RECHECK]);
  assert.equal(request.getAuthSessionUserId(), null);
});

test('重复 401 暂停后可手动继续检查同一码，终态只报告过期', async t => {
  const fail = () => errorResponse(401, 'UNAUTHORIZED');
  const calls = mockFetch([qrFixture(), fail, null, fail, null, fail, null, { status: 'expired' }]);
  const flow = observeQr(t);
  await drain();
  await tick(t, 1000);
  await tick(t, 1500);
  await tick(t, 2250);
  assert.equal(flow.statuses.at(-1).kind, 'paused');
  await tick(t, 5000);
  assert.equal(calls.length, 6);
  flow.flow.retry();
  await tick(t, 1000);
  assert.deepEqual(flow.statuses.at(-1), { kind: 'refresh', message: '二维码已过期' });
  assert.deepEqual(flow.identities, []);
  checkCalls(calls, [['POST', createUrl, {}], pollCall, ...observation, ...observation, ...observation]);
});

test('首次扫码只加载候选，未选择账号就不建立或验证会话', async t => {
  const stamp = cookieStamp();
  const calls = mockFetch([qrFixture(), { status: 'pending_confirm' }, candidate, { status: 'pending_confirm' }]);
  const flow = observeQr(t);
  await drain();
  await tick(t, 1000);
  assert.deepEqual(flow.candidates, [{ ...candidate, qrcodeId }]);
  assert.deepEqual(flow.identities, []);
  assert.equal(cookieStamp(), stamp);
  await tick(t, 12000);
  checkCalls(calls, [['POST', createUrl, {}], pollCall, ['GET', candidateUrl], pollCall]);
});

test('A 首次轮询后 B 替换待处理 Cookie，A 弹窗不显示或确认 B 的候选', async t => {
  const candidateB = { ...candidate, candidateToken: 'candidate-b', wechatNickname: '微信 B' };
  const calls = mockFetch([
    qrFixture(), { status: 'pending_confirm' }, candidateB, () => errorResponse(401, 'UNAUTHORIZED'),
  ]);
  const flow = observeQr(t);
  await drain();
  await tick(t, 1000);
  assert.deepEqual(flow.candidates, []);
  assert.deepEqual(flow.identities, []);
  assert.deepEqual(flow.statuses.at(-1), { kind: 'refresh', message: '本次二维码的微信授权已变化，请重新扫码' });
  await tick(t, 12000);
  checkCalls(calls, [['POST', createUrl, {}], pollCall, ['GET', candidateUrl], pollCall]);
});

test('独立确认页凭原二维码复核当前候选 Cookie，先收到 B 时 A 复核失败', async () => {
  const candidateB = { ...candidate, candidateToken: 'candidate-b', wechatNickname: '微信 B' };
  const calls = mockFetch([
    candidateB, () => errorResponse(401, 'UNAUTHORIZED'),
    candidate, { status: 'pending_confirm' },
  ]);
  await assert.rejects(auth.apiGetWechatPendingForQr(qrcodeId), { status: 401, code: 'UNAUTHORIZED' });
  assert.deepEqual(await auth.apiGetWechatPendingForQr(qrcodeId), candidate);
  checkCalls(calls, [['GET', candidateUrl], ['GET', pollUrl], ['GET', candidateUrl], ['GET', pollUrl]]);
});

test('A 已验证并显示后 Cookie 被 B 替换，确认只发送界面上的 A 候选且不重试', async () => {
  const calls = mockFetch([
    candidate, { status: 'pending_confirm' }, () => errorResponse(400, 'WECHAT_PENDING_INVALID'),
  ]);
  const verifiedA = await auth.apiGetWechatPendingForQr(qrcodeId);
  await assert.rejects(auth.apiCreateWechatAccount(verifiedA.candidateToken), {
    status: 400, code: 'WECHAT_PENDING_INVALID',
  });
  checkCalls(calls, [
    ['GET', candidateUrl], ['GET', pollUrl],
    ['POST', `${candidateUrl}/confirm`, { action: 'create', candidateToken: candidate.candidateToken }],
  ]);
});

for (const [state, message] of [
  ['consumed', '本次授权结果已被读取，请重新获取二维码'],
  ['failed', '微信授权未完成，请重新扫码'],
  [404, '本地替身错误'],
]) {
  test(`二维码状态 ${state} 不会建立登录态`, async t => {
    const response = typeof state === 'number' ? () => errorResponse(state, 'NOT_FOUND') : { status: state };
    const calls = mockFetch([qrFixture(), response]);
    const flow = observeQr(t);
    await drain();
    await tick(t, 1000);
    assert.deepEqual(flow.identities, []);
    assert.deepEqual(flow.candidates, []);
    assert.deepEqual(flow.statuses.at(-1), { kind: 'refresh', message });
    checkCalls(calls, [['POST', createUrl, {}], pollCall]);
  });
}

test('候选近期会话 401 沿基座传播，不自动重放确认写入', async () => {
  const calls = mockFetch([() => Response.json({ code: 'SESSION_REQUIRED', message: 'No recent session' }, {
    status: 401, headers: { 'X-Request-Id': 'recent-required' },
  })]);
  await assert.rejects(auth.apiLinkWechatRecentAccount(candidate.candidateToken), {
    status: 401, code: 'SESSION_REQUIRED', requestId: 'recent-required',
  });
  checkCalls(calls, [['POST', `${candidateUrl}/confirm`, { action: 'link_existing', candidateToken: candidate.candidateToken }]]);
});

test('完成页不再次交换微信凭据，旧登录地址和改密入口已移除', async () => {
  const [app, home, authSource, profile, completion, login] = await Promise.all([
    '../src/App.jsx', '../src/pages/Home.jsx', '../src/api/auth.js', '../src/components/ProfileModal.jsx',
    '../src/components/auth/WechatQrComplete.jsx', '../src/components/LoginModal.jsx',
  ].map(path => readFile(new URL(path, import.meta.url), 'utf8')));
  assert.match(app, /pathname === '\/auth\/wechat\/qr-complete'/);
  assert.match(completion, /!failed && awaitingChoice && qrcodeId/);
  assert.match(completion, /!embedded \|\| failed \|\| awaitingChoice \|\| notified.current/);
  assert.match(completion, /notifyWechatCookieRecheck\(\)/);
  assert.match(home, /event.detail === WECHAT_COOKIE_RECHECK && wechatActive.current/);
  assert.match(completion, /apiGetWechatPendingForQr\(qrcodeId, \{ signal \}\)/);
  assert.match(completion, /if \(!signal.aborted\) setReadError\(error\)/);
  assert.match(completion, /readError\?\.name === 'AbortError'/);
  assert.match(completion, /\[qrcodeId, readVersion\]/);
  for (const source of [home, authSource, completion, login]) {
    assert.doesNotMatch(source, /apiCompleteWechatCallback|apiConfirmWechatLogin|wechat\/(?:qrcode|poll\/|callback\/complete|confirm)|postMessage\(/);
  }
  for (const source of [profile, authSource]) {
    assert.doesNotMatch(source, /修改密码|change-password|apiChangePassword|ChangePasswordDialog/);
  }
});
