import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { hookFixture, flush } from './lib/workbench-hook-harness.mjs';
import * as flow from '../src/utils/OnelinkLoginFlow.js';
import { deferred, mockFetch, storage } from './lib/mio-contract-harness.mjs';

const { captureOnelinkCallback, getActiveOnelinkFlow, onelinkReturnPath, rememberOnelinkFlow } = flow;

const origin = 'https://mio-sso.invalid';
const apiBase = '/api/auth/onelink';
const callbackPath = '/onelink/callback';
const providerUrl = 'https://issuer.invalid/custom-authorize?enc=opaque%2B%2F%3D&theme=dark';
const flowA = { id: '42f7eb90-c792-4b9b-bc23-1f73489fc115', intent: 'login', expiresAt: Date.now() + 600000 };
const flowB = { id: '30f15507-c71f-4b92-8c46-febc11f3cec9', intent: 'login', expiresAt: Date.now() + 600000 };
const fixture = {
  status: 'candidate_ready', intent: 'login', candidateToken: 'opaque-fixture', onelinkSubMasked: 'su***01',
  expiresAt: '2099-12-31T00:00:00Z',
};
const pending = { ...fixture, onelinkSub: 'subject-001', clientId: 'client-fixture' };
const identity = { userId: 'account-fixture', sessionId: 'current-session' };
const session = { session: { id: identity.sessionId }, user: { id: identity.userId } };
const profile = { userId: identity.userId, onelinkBound: true };
const profilePath = '/api/v1/me/profile?view=display';
const phoneNumber = '+8613800000000';
const code = '123456';

let imported = 0;
async function setup(path = '/', { owns = null, sharedStorage = storage() } = {}) {
  const navigation = [];
  globalThis.window = Object.assign(new EventTarget(), {
    localStorage: sharedStorage,
    sessionStorage: storage(),
    location: {
      href: origin + path,
      assign: url => navigation.push(url),
      replace: url => navigation.push(url),
    },
    history: {
      replaceState: (_state, _title, url) => { window.location.href = origin + url; },
    },
  });
  if (owns) rememberOnelinkFlow(owns);
  const api = await import(`../src/api/OnelinkAuth.js?fixture=${++imported}`);
  return { api, navigation };
}

function checkCalls(calls, expected) {
  assert.equal(calls.length, expected.length);
  for (const [index, [method, url, body]] of expected.entries()) {
    const { url: sent, options } = calls[index];
    assert.equal(sent, url);
    assert.equal(options.method ?? 'GET', method);
    assert.equal(options.credentials, 'include');
    assert.equal(options.headers.has('Authorization'), false);
    if (body === undefined) assert.equal(options.body, undefined);
    else {
      assert.equal(options.headers.get('Content-Type'), 'application/json');
      assert.deepEqual(JSON.parse(options.body), body);
    }
  }
}

function apiError(status, code) {
  return Response.json({ error: { code, message: '本地替身错误', requestId: 'req-onelink-test' } }, { status });
}

test('点击原万联入口直接使用服务端原样 URL，发起不重复且只保存非凭证流程编号', async () => {
  const { api, navigation } = await setup();
  const calls = mockFetch([{ url: providerUrl }]);
  const first = api.startOnelinkLogin();
  assert.equal(api.startOnelinkLogin(), first);
  await first;
  await api.startOnelinkLogin();
  const flow = getActiveOnelinkFlow();
  assert.deepEqual(navigation, [providerUrl]);
  checkCalls(calls, [['POST', `${apiBase}/start`, { intent: 'login', returnPath: onelinkReturnPath(flow.id) }]]);
  assert.deepEqual(Object.keys(flow).sort(), ['expiresAt', 'id', 'intent']);
  assert.equal(window.sessionStorage.getItem('mio:onelink-flow'), flow.id);
  assert.equal(window.localStorage.getItem('mio:onelink-flow').includes('enc='), false);
});

test('浏览器后退后回原来的待处理流程，另一标签的发起不能覆盖 cookie', async () => {
  const sharedStorage = storage();
  const { api, navigation } = await setup('/', { owns: flowA, sharedStorage });
  const calls = mockFetch([]);
  await api.startOnelinkLogin();
  assert.deepEqual(navigation, [onelinkReturnPath(flowA.id)]);
  const foreign = await setup('/', { sharedStorage });
  await assert.rejects(foreign.api.startOnelinkLogin(), { code: 'ONELINK_FLOW_ACTIVE' });
  assert.deepEqual(foreign.navigation, []);
  checkCalls(calls, []);
});

test('原标签关闭后可按提示在当前标签明确重新开始，隔离旧页面', async () => {
  const sharedStorage = storage();
  await setup('/', { owns: flowA, sharedStorage });
  const next = await setup('/', { sharedStorage });
  const calls = mockFetch([{ ok: true }, { url: providerUrl }]);
  await assert.rejects(next.api.startOnelinkLogin(), { code: 'ONELINK_FLOW_ACTIVE', flowId: flowA.id });
  assert.equal(calls.length, 0);
  await next.api.startOnelinkLogin({ replaceFlowId: flowA.id });
  assert.deepEqual(next.navigation, [providerUrl]);
  const active = getActiveOnelinkFlow();
  assert.notEqual(active.id, flowA.id);
  checkCalls(calls, [
    ['POST', `${apiBase}/cancel`, {}],
    ['POST', `${apiBase}/start`, { intent: 'login', returnPath: onelinkReturnPath(active.id) }],
  ]);
  await assert.rejects(next.api.apiCancelOnelink(flowA.id), { code: 'ONELINK_FLOW_CHANGED' });
  assert.equal(getActiveOnelinkFlow().id, active.id);
});

test('旧重开提示不能取消后来另起的流程，取消失败也不发起替代授权', async () => {
  const sharedStorage = storage();
  await setup('/', { owns: flowA, sharedStorage });
  const { api, navigation } = await setup('/', { sharedStorage });
  const calls = mockFetch([() => apiError(503, 'AUTH_UNAVAILABLE')]);
  await assert.rejects(api.startOnelinkLogin(), { code: 'ONELINK_FLOW_ACTIVE', flowId: flowA.id });
  window.localStorage.setItem('mio:onelink-flow', JSON.stringify(flowB));
  await assert.rejects(api.startOnelinkLogin({ replaceFlowId: flowA.id }), { code: 'ONELINK_FLOW_ACTIVE', flowId: flowB.id });
  assert.equal(calls.length, 0);
  await assert.rejects(api.startOnelinkLogin({ replaceFlowId: flowB.id }), { status: 503, code: 'AUTH_UNAVAILABLE' });
  assert.deepEqual(navigation, []);
  assert.equal(getActiveOnelinkFlow().id, flowB.id);
  checkCalls(calls, [['POST', `${apiBase}/cancel`, {}]]);
});

test('取消组件期间仍等一次 start 传输结束，旧响应不会触发导航或留下浏览器锁', async () => {
  const { api, navigation } = await setup();
  const sent = deferred();
  const response = deferred();
  const calls = mockFetch([
    () => { sent.resolve(); return response.promise; },
    { url: providerUrl },
  ]);
  const controller = new AbortController();
  const first = api.startOnelinkLogin({ signal: controller.signal });
  await sent.promise;
  controller.abort();
  const canceled = assert.rejects(first, { name: 'AbortError' });
  assert.equal(calls[0].options.signal?.aborted, undefined);
  response.resolve(Response.json({ url: providerUrl }));
  await canceled;
  assert.deepEqual(navigation, []);
  assert.equal(getActiveOnelinkFlow(), null);
  await api.startOnelinkLogin();
  assert.deepEqual(navigation, [providerUrl]);
  assert.equal(calls.length, 2);
});

test('服务端关停错误保留原码和请求编号，非法旧响应不会跳转', async () => {
  const { api, navigation } = await setup();
  const calls = mockFetch([
    () => apiError(503, 'ONELINK_UNAVAILABLE'),
    { authorizeUrl: providerUrl, payload: {} },
    { url: 'javascript:alert(1)' },
  ]);
  await assert.rejects(api.startOnelinkLogin(), { status: 503, code: 'ONELINK_UNAVAILABLE', requestId: 'req-onelink-test' });
  await assert.rejects(api.startOnelinkLogin(), /万联授权地址配置有误/);
  await assert.rejects(api.startOnelinkLogin(), /万联授权地址配置有误/);
  assert.deepEqual(navigation, []);
  assert.equal(getActiveOnelinkFlow(), null);
  assert.equal(calls.length, 3);
});

test('回调只保留可重读的状态和非凭证编号，旧令牌/重复信号被清除', async () => {
  const path = onelinkReturnPath(flowA.id);
  await setup(path + '&onelink_result=choose_account', { owns: flowA });
  assert.deepEqual(captureOnelinkCallback(window), { flowId: flowA.id, result: 'choose_account', intent: 'login' });
  assert.equal(window.location.href, origin + path + '&onelink_result=choose_account');
  assert.deepEqual(captureOnelinkCallback(window), { flowId: flowA.id, result: 'choose_account', intent: 'login' });

  for (const query of ['onelink_result=choose_account&access_token=fake', 'onelink_result=choose_account&unrelated=ignore', 'onelink_result=logged_in&onelink_result=choose_account']) {
    window.location.href = origin + path + '&' + query;
    assert.deepEqual(captureOnelinkCallback(window), { result: 'invalid_state' });
    assert.equal(window.location.href, origin + callbackPath);
  }
  window.location.href = origin + '/?onelink_result=invalid_state';
  assert.deepEqual(captureOnelinkCallback(window), { flowId: flowA.id, result: 'invalid_state', intent: 'login' });
  await setup('/?onelink_result=invalid_state');
  assert.deepEqual(captureOnelinkCallback(window), { result: 'invalid_state' });
  assert.equal(window.location.href, origin + callbackPath);
  window.location.href = origin + '/?nav=home';
  assert.equal(captureOnelinkCallback(window), null);
});

test('晚到的 invalid_state 仅恢复拥有的待处理候选，不提交、不取消、不替换 Cookie', async () => {
  const { api } = await setup(onelinkReturnPath(flowA.id) + '&onelink_result=invalid_state', { owns: flowA });
  const capture = captureOnelinkCallback(window);
  const calls = mockFetch([pending]);
  assert.deepEqual(await api.apiGetOnelinkPending(capture.flowId), { ...fixture, autoPhoneEligible: false, phoneMasked: null });
  checkCalls(calls, [['GET', `${apiBase}/pending`]]);
  assert.equal(getActiveOnelinkFlow().id, flowA.id);
});

test('冷启动收到已有账号回调时仅用实际会话验证，即使回跳到同源新标签', async () => {
  const { api } = await setup(onelinkReturnPath(flowA.id) + '&onelink_result=logged_in');
  const capture = captureOnelinkCallback(window);
  assert.deepEqual(capture, { result: 'logged_in' });
  const stamp = localStorage.getItem('mio:cookie-session-stamp');
  const calls = mockFetch([null, session, identity, profile]);
  await assert.rejects(api.verifyOnelinkCallbackSession(capture.flowId), /尚未收到万联登录会话/);
  assert.equal(localStorage.getItem('mio:cookie-session-stamp'), stamp);
  assert.deepEqual(await api.verifyOnelinkCallbackSession(capture.flowId), identity);
  assert.notEqual(localStorage.getItem('mio:cookie-session-stamp'), stamp);
  checkCalls(calls, [
    ['GET', '/api/auth/get-session'], ['GET', '/api/auth/get-session'], ['GET', '/api/v1/me'], ['GET', profilePath],
  ]);
});

test('已在另一标签替换的候选和只读结果不能被旧标签采用、确认或取消', async () => {
  const { api } = await setup(onelinkReturnPath(flowA.id) + '&onelink_result=choose_account', { owns: flowA });
  const response = deferred();
  const calls = mockFetch([() => response.promise]);
  const read = api.apiGetOnelinkPending(flowA.id);
  window.localStorage.setItem('mio:onelink-flow', JSON.stringify(flowB));
  response.resolve(Response.json(pending));
  await assert.rejects(read, { code: 'ONELINK_FLOW_CHANGED' });
  for (const request of [
    api.apiCreateOnelinkAccount(flowA.id, pending.candidateToken),
    api.apiAutoPhoneOnelinkAccount(flowA.id, pending.candidateToken),
    api.apiCancelOnelink(flowA.id),
    api.apiSendOnelinkExistingOtp(flowA.id, pending.candidateToken, phoneNumber),
  ]) await assert.rejects(request, { code: 'ONELINK_FLOW_CHANGED' });
  checkCalls(calls, [['GET', `${apiBase}/pending`]]);
  assert.equal(getActiveOnelinkFlow().id, flowB.id);
  assert.deepEqual(captureOnelinkCallback(window), { result: 'invalid_state' });
});

test('专属发码只发 phoneNumber，核对候选后不调用通用登录短信且取消只发空对象', async () => {
  const { api } = await setup('/', { owns: flowA });
  const calls = mockFetch([
    { ...pending, candidateToken: 'other-candidate' }, pending, { status: true }, { ok: true },
  ]);
  await assert.rejects(api.apiSendOnelinkExistingOtp(flowA.id, fixture.candidateToken, phoneNumber), /候选已变化/);
  await api.apiSendOnelinkExistingOtp(flowA.id, fixture.candidateToken, phoneNumber);
  assert.deepEqual(await api.apiCancelOnelink(flowA.id), { ok: true });
  assert.equal(getActiveOnelinkFlow(), null);
  checkCalls(calls, [
    ['GET', `${apiBase}/pending`], ['GET', `${apiBase}/pending`],
    ['POST', `${apiBase}/existing/send-otp`, { phoneNumber }], ['POST', `${apiBase}/cancel`, {}],
  ]);
});

for (const variant of ['create', 'phone', 'recent', 'bind_current']) {
  test(`显式确认 ${variant} 只提交 Mio 白名单字段`, async () => {
    const { api } = await setup('/', { owns: { ...flowA, intent: variant === 'bind_current' ? 'bind' : 'login' } });
    const { candidateToken } = fixture;
    const action = ['phone', 'recent'].includes(variant) ? 'link_existing' : variant;
    const result = { status: true, action, userId: identity.userId };
    const verify = variant === 'bind_current' ? [] : [['GET', '/api/v1/me']];
    const calls = mockFetch(variant === 'bind_current' ? [result] : [result, identity]);
    const bodies = { action, candidateToken };
    let received;
    if (variant === 'create') received = await api.apiCreateOnelinkAccount(flowA.id, candidateToken);
    else if (variant === 'recent') received = await api.apiLinkOnelinkRecentAccount(flowA.id, candidateToken);
    else if (variant === 'bind_current') received = await api.apiBindCurrentOnelinkAccount(flowA.id, candidateToken);
    else {
      Object.assign(bodies, { phoneNumber, code });
      received = await api.apiLinkOnelinkAccount(flowA.id, { candidateToken, phoneNumber, code, userId: 'discarded' });
    }
    assert.deepEqual(received, result);
    checkCalls(calls, [['POST', `${apiBase}/complete`, bodies], ...verify]);
    assert.equal(getActiveOnelinkFlow(), null);
  });
}

test('错误验证码、完成回执丢失均不重放提交，浏览器会话单独复核', async () => {
  const { api } = await setup('/', { owns: flowA });
  const calls = mockFetch([
    () => apiError(400, 'INVALID_OTP'),
    () => new Response('broken-response', { status: 200 }),
    session, identity, profile,
  ]);
  const { candidateToken } = fixture;
  await assert.rejects(api.apiLinkOnelinkAccount(flowA.id, { candidateToken, phoneNumber, code }), {
    code: 'INVALID_OTP', status: 400, requestId: 'req-onelink-test',
  });
  await assert.rejects(api.apiCreateOnelinkAccount(flowA.id, candidateToken), { name: 'SyntaxError' });
  assert.equal(getActiveOnelinkFlow().id, flowA.id);
  assert.deepEqual(await api.verifyOnelinkCallbackSession(flowA.id), identity);
  checkCalls(calls, [
    ['POST', `${apiBase}/complete`, { action: 'link_existing', candidateToken, phoneNumber, code }],
    ['POST', `${apiBase}/complete`, { action: 'create', candidateToken }],
    ['GET', '/api/auth/get-session'], ['GET', '/api/v1/me'], ['GET', profilePath],
  ]);
  assert.equal(getActiveOnelinkFlow(), null);
});

test('完成后刷新且已清候选，只允许核对实际会话，不重发完成请求', async () => {
  const path = onelinkReturnPath(flowA.id) + '&onelink_result=choose_account';
  const { api } = await setup(path, { owns: flowA });
  const capture = captureOnelinkCallback(window);
  const calls = mockFetch([() => apiError(404, 'ONELINK_PENDING_NOT_FOUND'), session, identity, profile]);
  await assert.rejects(api.apiGetOnelinkPending(capture.flowId), { code: 'ONELINK_PENDING_NOT_FOUND' });
  checkCalls(calls, [['GET', `${apiBase}/pending`]]);
  assert.equal(getActiveOnelinkFlow().id, flowA.id);
  assert.deepEqual(await api.verifyOnelinkCallbackSession(capture.flowId), identity);
  checkCalls(calls, [
    ['GET', `${apiBase}/pending`], ['GET', '/api/auth/get-session'], ['GET', '/api/v1/me'], ['GET', profilePath],
  ]);
  assert.equal(getActiveOnelinkFlow(), null);
});

test('前端生产入口已移除客户端加密、第三方凭据和旧完成载荷', async () => {
  const sources = await Promise.all([
    '../src/api/OnelinkAuth.js', '../src/components/LoginAlternatives.jsx', '../src/components/auth/OnelinkCallback.jsx',
  ].map(path => readFile(new URL(path, import.meta.url), 'utf8')));
  for (const source of sources) {
    assert.doesNotMatch(source, /VITE_DECRYPTION_KEY|VITE_ONELINK_AUTHORIZE_ORIGIN|crypto\.subtle|scenic\.wanlian|https:\/\/onelinkai\.cloud|phone_bound|smsCode|apiSendCode/);
  }
  assert.match(sources[1], /startOnelinkLogin/);
  assert.match(sources[1], /在此重新开始/);
  assert.match(sources[2], /apiSendOnelinkExistingOtp/);
  assert.match(sources[2], /readPending && error\?\.code === 'ONELINK_PENDING_NOT_FOUND'/);
});

test('首次账号选择沿用原有标题、文案及两个可选动作', async () => {
  const source = await readFile(new URL('../src/components/auth/OnelinkCallback.jsx', import.meta.url), 'utf8');
  const start = source.indexOf("{screen === 'choice' && (");
  const end = source.indexOf("{screen === 'confirmBind'", start);
  const choice = source.slice(start, end);
  assert.notEqual(start, -1);
  assert.notEqual(end, -1);
  assert.match(source, /首次使用 onelinkai 登录/);
  assert.match(choice, /已有 miioo 账号请选择关联，以继续使用原有项目。/);
  assert.deepEqual([...choice.matchAll(/>([^<>]+)<\/Button>/g)].map(match => match[1]), ['创建新账号', '关联已有账号']);
  assert.match(choice, /onClick=\{\(\) => finish\(options => apiCreateOnelinkAccount/);
  assert.match(choice, /onClick=\{chooseExistingAccount\}/);
  assert.match(source, /setScreen\(target \? 'confirmBind' : 'link'\)/);
  assert.doesNotMatch(choice, /onelinkSubMasked|新标签页|近期会话|取消授权/);
});

test('手机号关联使用旧版两项底部操作和错误追踪编号', async () => {
  const [callback, panel] = await Promise.all([
    readFile(new URL('../src/components/auth/OnelinkCallback.jsx', import.meta.url), 'utf8'),
    readFile(new URL('../src/components/auth/OnelinkPhonePanel.jsx', import.meta.url), 'utf8'),
  ]);
  const footer = panel.slice(panel.indexOf('className="flex shrink-0 flex-col gap-[16px] p-[32px]"'));
  const phoneField = panel.match(/<TextField label="手机号"[\s\S]*?\/>/)?.[0];
  assert.match(phoneField, /placeholder="请输入11位数字手机号"/);
  assert.doesNotMatch(phoneField, /maxLength|onPaste/);
  assert.match(callback, /\.replace\(\/\^\\\+86\/, ''\)\.slice\(0, 11\)/);
  assert.match(panel, /问题追踪编号：\{requestId\}/);
  assert.match(panel, /\/\^\\d\{4,6\}\$\/\.test\(code\)/);
  assert.match(callback, /if \(!\/\^\\d\{6\}\$\/\.test\(code\)\) \{\s*setError\(new Error\('请输入6位短信验证码。'\)\);\s*return;/);
  assert.match(footer, /onClick=\{onSubmit\}[^>]+>验证并关联<\/Button>/);
  assert.match(footer, /onClick=\{onBack\}[^>]+>返回账号选择<\/button>/);
  assert.doesNotMatch(panel, /<details|<summary|核对当前登录状态|新标签页|关联已登录账号/);
  assert.match(callback, /apiLinkOnelinkRecentAccount\(flowId, candidate.candidateToken, \{ \.\.\.options, expectedIdentity: recentTarget \}\)/);
});

const eligible = { ...pending, autoPhoneEligible: true, phoneMasked: '138****0000' };
const autoBody = { action: 'auto_phone', candidateToken: fixture.candidateToken };
const autoResult = { status: true, action: 'auto_phone', userId: identity.userId, accountAction: 'merged', phoneBound: true };
const autoRequests = [['GET', `${apiBase}/pending`], ['POST', `${apiBase}/complete`, autoBody]];

async function openCallback(t, input, ...responses) {
  const result = input.intent === 'bind' ? 'confirm_bind' : 'choose_account';
  const { api, navigation } = await setup(onelinkReturnPath(flowA.id) + '&onelink_result=' + result, {
    owns: { ...flowA, intent: input.intent },
  });
  const capture = captureOnelinkCallback(window);
  const calls = mockFetch([input, ...responses]);
  const page = await hookFixture('../../src/components/auth/OnelinkCallback.jsx', 'OnelinkCallback', {
    ...api, ...flow, Button: 'Button', Fragment: 'Fragment', OnelinkPhonePanel: 'OnelinkPhonePanel', brandLogo: 'logo',
    element: (type, props, ...children) => ({ type, props, children }),
  });
  t.after(() => page.unmount());
  const render = () => page.render({ capture });
  assert.match(JSON.stringify(render()), /正在核对万联授权/);
  await flush();
  return { calls, navigation, render };
}

function buttons(node) {
  if (node?.type === 'Button') return { [node.children[0]]: node.props };
  return Object.assign({}, ...(node?.children ?? []).map(buttons));
}

test('候选只透传脱敏手机号与自动完成资格', async () => {
  const { api } = await setup('/', { owns: flowA });
  mockFetch([{ ...eligible, phone: phoneNumber }]);
  assert.deepEqual(await api.apiGetOnelinkPending(flowA.id), {
    ...fixture, autoPhoneEligible: true, phoneMasked: eligible.phoneMasked,
  });
});

for (const accountAction of ['merged', 'created', 'bound_phone', 'merge_blocked']) {
  test(`已验证手机号自动完成 ${accountAction}，加载中不弹选择页，复核会话和资料后回首页`, async t => {
    const reply = deferred();
    const { calls, navigation, render } = await openCallback(t, eligible, () => reply.promise, identity, profile);
    checkCalls(calls, autoRequests);
    assert.match(JSON.stringify(render()), /正在核对万联授权/);
    assert.deepEqual(buttons(render()), {});
    reply.resolve(Response.json({ ...autoResult, accountAction, phoneBound: accountAction !== 'merge_blocked' }));
    await flush();
    checkCalls(calls, [...autoRequests, ['GET', '/api/v1/me'], ['GET', profilePath]]);
    assert.equal(window.location.href, origin + callbackPath);
    assert.equal(getActiveOnelinkFlow(), null);
    assert.deepEqual(navigation, ['/']);
  });
}

for (const label of ['创建新账号', '关联已有账号']) {
  test(`自动完成 409 保留候选并展示原因，可继续${label}`, async t => {
    const create = label === '创建新账号';
    const responses = create ? [{ status: true, action: 'create', userId: identity.userId }, identity, profile] : [null];
    const { calls, navigation, render } = await openCallback(t, eligible,
      () => apiError(409, 'ONELINK_ACCOUNT_MERGE_BLOCKED'), ...responses);
    const choice = render();
    assert.match(JSON.stringify(choice), /该手机号对应账号已关联其他万联账号，请手动选择创建新账号或关联已有账号。/);
    assert.deepEqual(Object.keys(buttons(choice)), ['创建新账号', '关联已有账号']);
    assert.equal(getActiveOnelinkFlow().id, flowA.id);
    assert.equal(buttons(choice)[label].disabled, false);
    await buttons(choice)[label].onClick();
    if (create) {
      checkCalls(calls, [...autoRequests, ['POST', `${apiBase}/complete`, { ...autoBody, action: 'create' }],
        ['GET', '/api/v1/me'], ['GET', profilePath]]);
      assert.deepEqual(navigation, ['/']);
    } else {
      checkCalls(calls, [...autoRequests, ['GET', '/api/auth/get-session']]);
      assert.match(JSON.stringify(render()), /OnelinkPhonePanel/);
      assert.deepEqual(navigation, []);
    }
  });
}

test('未获自动完成资格时保留原二选一，绑定意图只展示确认', async t => {
  const login = await openCallback(t, { ...eligible, autoPhoneEligible: false });
  assert.deepEqual(Object.keys(buttons(login.render())), ['创建新账号', '关联已有账号']);
  checkCalls(login.calls, autoRequests.slice(0, 1));
  const bind = await openCallback(t, { ...eligible, intent: 'bind' });
  assert.deepEqual(Object.keys(buttons(bind.render())), ['确认关联当前账号', '取消授权并返回首页']);
  checkCalls(bind.calls, autoRequests.slice(0, 1));
});

test('自动完成遇到停用账号显示原错误页，可重新检查授权', async t => {
  const { calls, navigation, render } = await openCallback(t, eligible, () => apiError(403, 'ACCOUNT_DISABLED'));
  const error = render();
  assert.match(JSON.stringify(error), /此账号已停用/);
  assert.ok(buttons(error)['重新检查本次授权']);
  assert.deepEqual(navigation, []);
  checkCalls(calls, autoRequests);
});

for (const [label, error] of [
  ['网络断开', () => { throw new TypeError('offline'); }],
  ['服务不可用', () => apiError(503, 'AUTH_UNAVAILABLE')],
]) {
  test(`自动完成遇到${label}后可单独核对当前登录状态`, async t => {
    const { calls, navigation, render } = await openCallback(t, eligible, error, session, identity, profile);
    assert.match(JSON.stringify(render()), /登录未完成/);
    await buttons(render())['核对当前登录状态'].onClick();
    checkCalls(calls, [...autoRequests, ['GET', '/api/auth/get-session'], ['GET', '/api/v1/me'], ['GET', profilePath]]);
    assert.deepEqual(navigation, ['/']);
  });
}

test('自动完成后资料读取失败，重新检查只刷新资料', async t => {
  const { calls, navigation, render } = await openCallback(t, eligible, autoResult, identity,
    () => apiError(503, 'PROFILE_UNAVAILABLE'), profile);
  assert.deepEqual(navigation, []);
  await buttons(render())['重新检查本次授权'].onClick();
  checkCalls(calls, [...autoRequests, ['GET', '/api/v1/me'], ['GET', profilePath], ['GET', profilePath]]);
  assert.deepEqual(navigation, ['/']);
});

test('自动完成回执与会话错配后重读不会重放 POST', async () => {
  const { api } = await setup('/', { owns: flowA });
  const calls = mockFetch([autoResult, { ...identity, userId: 'other' }, identity]);
  await assert.rejects(api.apiAutoPhoneOnelinkAccount(flowA.id, fixture.candidateToken), /登录会话已变化/);
  assert.deepEqual(await api.apiAutoPhoneOnelinkAccount(flowA.id, fixture.candidateToken), autoResult);
  checkCalls(calls, [autoRequests[1], ['GET', '/api/v1/me'], ['GET', '/api/v1/me']]);
});

test('自动完成后资料读取失败，核对时拒绝其他标签替换的账号', async t => {
  const otherId = 'another-account';
  const { calls, navigation, render } = await openCallback(t, eligible, autoResult, identity,
    () => apiError(503, 'PROFILE_UNAVAILABLE'), { ...session, user: { id: otherId } },
    { ...identity, userId: otherId }, { ...profile, userId: otherId });
  await buttons(render())['核对当前登录状态'].onClick();
  assert.deepEqual(navigation, []);
  assert.match(JSON.stringify(render()), /登录会话已变化/);
  checkCalls(calls, [...autoRequests, ['GET', '/api/v1/me'], ['GET', profilePath],
    ['GET', '/api/auth/get-session'], ['GET', '/api/v1/me']]);
});
