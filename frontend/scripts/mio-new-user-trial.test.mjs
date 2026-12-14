import assert from 'node:assert/strict';
import test from 'node:test';
import { deferred, mockFetch, request } from './lib/mio-contract-harness.mjs';
import { flush, hookFixture } from './lib/workbench-hook-harness.mjs';
import { API_CONFIG_LAYER } from '../src/components/apiConfig/ApiConfigLayers.js';
import { MODEL_CATEGORIES, ONELINK_CARD, selectedProviderId } from '../src/components/apiConfig/CustomProviderConfig.js';

const { apiGetTrialStatus, apiDismissTrialReminder } = await import('../src/api/user.js');
const path = '../../src/components/apiConfig/ApiRecommendationBanner.jsx';
const trialUrl = '/api/v1/me/trial';
const account = { userId: 'user-a', sessionId: 'session-a' };
const other = { userId: 'user-b', sessionId: 'session-b' };
const eligible = { status: 'eligible' };
const unavailable = () => Response.json({
  error: { code: 'AUTH_UNAVAILABLE', message: '不可用', requestId: 'trial-503' },
}, { status: 503 });
const element = (type, props, ...children) => ({ type, props, children });
const nodes = node => Array.isArray(node) ? node.flatMap(nodes)
  : node?.children ? [node, ...nodes(node.children)] : [];
const text = node => Array.isArray(node) ? node.map(text).join('')
  : typeof node === 'string' ? node : node?.children ? text(node.children) : '';
const action = tree => nodes(tree).find(node => node.type === 'TextButton' && text(node) === '不再提醒')?.props;

test.beforeEach(() => request.setAuthSession(account));

async function mountBanner(trialSession = request.getAuthSessionGeneration()) {
  const toasts = [];
  const reminder = await hookFixture(path, 'TrialReminder', {
    element, TextButton: 'TextButton', apiGetTrialStatus, apiDismissTrialReminder,
    getAuthSessionGeneration: request.getAuthSessionGeneration,
    showGlobalToast: (...args) => toasts.push(args),
  });
  const banner = await hookFixture(path, 'ApiRecommendationBanner', {
    element: (type, props, ...children) => typeof type === 'function'
      ? reminder.render(props) : element(type, props, ...children),
    useAssetSessionGeneration: request.getAuthSessionGeneration,
    hasAuthSession: request.hasAuthSession,
    window: { matchMedia: () => ({ matches: true, addEventListener() {}, removeEventListener() {} }) },
    customerServiceQr: 'local-qr.svg', GrainGradient: 'grain', DotOrbit: 'dots',
  });
  const render = () => banner.render({ trialSession });
  const initial = render();
  return { initial, render, toasts, close() { reminder.unmount(); banner.unmount(); } };
}

function expectBanner(tree, visible) {
  assert.match(text(tree), /推荐使用OneLinkAI API/);
  assert.match(text(tree), /SeedanceKlingHappyHorse/);
  assert.equal(nodes(tree).find(node => node.type === 'a').props.href, 'https://www.onelinkai.cloud/');
  const qr = nodes(tree).find(node => node.type === 'img').props;
  assert.equal(qr.src, 'local-qr.svg');
  assert.equal(qr.alt, 'OneLinkAI 客服二维码');
  assert.equal(qr.onClick, undefined);
  assert.equal(text(tree).includes('新人免费试用'), visible);
  assert.equal(Boolean(action(tree)), visible);
}

test('供应商未就绪时只展示通用横幅，多供应商无入口，单供应商以当前配置会话读取', async () => {
  for (const multi of [true, false]) {
    const config = await hookFixture('../../src/components/ApiConfigModal.jsx', 'ApiConfigSession', {
      element, Fragment: 'fragment', API_CONFIG_LAYER, document: {}, createPortal: value => value,
      getAuthSessionGeneration: request.getAuthSessionGeneration, useCustomProviderSession: () => ({}),
      MODEL_CATEGORIES, ONELINK_CARD, selectedProviderId,
      apiGetProviders: async () => ({ customProvidersEnabled: multi, customProviders: [], onelink: null }),
      apiGetProviderModels: async () => ({ items: [] }), apiGetModels: async () => ({ items: [] }),
      ApiRecommendationBanner: 'banner', ModalCloseButton: 'close', Button: 'button',
      TextField: 'input', RemoteReadStatus: 'status', ProviderCards: 'cards',
    });
    const findBanner = tree => nodes(tree).find(node => node.type === 'banner');
    assert.equal(findBanner(config.render({})).props.trialSession, null);
    await flush();
    const ready = config.render({});
    if (multi) assert.equal(findBanner(ready), undefined);
    else assert.equal(findBanner(ready).props.trialSession, request.getAuthSessionGeneration());
    assert.equal(nodes(ready).find(node => node.type === 'input').props.label, 'API Key');
    config.unmount();
  }
});

test('未登录、配置未就绪时不读试用，不影响推荐和二维码', async () => {
  const calls = mockFetch([]);
  const waiting = await mountBanner(null);
  expectBanner(waiting.render(), false);
  waiting.close();
  request.clearAuthSession();
  const guest = await mountBanner();
  expectBanner(guest.render(), false);
  guest.close();
  assert.equal(calls.length, 0);
});

test('仅 eligible 提醒，读错不推广，关闭再打开重新查，未点击不写入', async () => {
  for (const reply of [{ status: 'dismissed' }, { status: 'claimed' }, { status: 'ineligible' }, {}, unavailable, eligible]) {
    const calls = mockFetch([reply]);
    const view = await mountBanner();
    expectBanner(view.initial, false);
    await flush();
    expectBanner(view.render(), reply === eligible);
    assert.deepEqual(view.toasts, []);
    view.close();
    assert.equal(calls.length, 1);
    const [{ url, options }] = calls;
    assert.equal(url, trialUrl);
    assert.equal(options.method ?? 'GET', 'GET');
    assert.equal(options.credentials, 'include');
    assert.equal(options.headers.has('Authorization'), false);
    assert.equal(options.body, undefined);
  }
});

test('等待服务端保存，重复点击只发一次严格空对象，成功后隐藏并保留客服入口', async () => {
  const write = deferred();
  const calls = mockFetch([eligible, () => write.promise, { status: 'dismissed' }]);
  const view = await mountBanner();
  await flush();
  const click = action(view.render()).onClick;
  const saving = click();
  await click();
  await flush();
  const busy = view.render();
  expectBanner(busy, true);
  assert.equal(action(busy).disabled, true);
  assert.deepEqual(view.toasts, []);
  assert.equal(calls.length, 2);
  const { url, options } = calls[1];
  assert.equal(url, trialUrl + '/dismiss-reminder');
  assert.equal(options.method, 'POST');
  assert.equal(options.credentials, 'include');
  assert.equal(options.headers.has('Authorization'), false);
  assert.equal(options.headers.get('Content-Type'), 'application/json');
  assert.equal(options.body, '{}');
  write.resolve(Response.json({ status: 'dismissed' }));
  await saving;
  expectBanner(view.render(), false);
  assert.deepEqual(view.toasts, [['success', '已关闭提醒，仍可联系客服领取']]);
  view.close();
  const reopened = await mountBanner();
  await flush();
  expectBanner(reopened.render(), false);
  assert.equal(calls.length, 3);
  assert.equal(calls[2].url, trialUrl);
  reopened.close();
});

test('503 或未确认关闭时明确报错，保留原提示并允许重试', async () => {
  const calls = mockFetch([eligible, unavailable, eligible, { status: 'dismissed' }]);
  const view = await mountBanner();
  await flush();
  for (let attempt = 1; attempt <= 2; attempt++) {
    await action(view.render()).onClick();
    const current = view.render();
    expectBanner(current, true);
    assert.equal(action(current).disabled, false);
    assert.deepEqual(view.toasts.at(-1), ['error', '关闭提醒失败，请稍后重试']);
    assert.equal(calls.length, 1 + attempt);
  }
  await action(view.render()).onClick();
  expectBanner(view.render(), false);
  assert.equal(view.toasts.at(-1)[0], 'success');
  view.close();
});

test('关闭时已被登记或取消资格，按最终状态反馈，避免误报仍可领取', async () => {
  for (const [status, message] of [['claimed', '该账号已领取试用'], ['ineligible', '已关闭提醒，当前账号暂无试用资格']]) {
    mockFetch([eligible, { status }]);
    const view = await mountBanner();
    await flush();
    await action(view.render()).onClick();
    expectBanner(view.render(), false);
    assert.deepEqual(view.toasts, [['info', message]]);
    view.close();
  }
});

test('切号立即撤下旧提示，旧按钮不能替新账号写入，迟到读取不得重新展示', async () => {
  const oldRead = deferred();
  const newRead = deferred();
  const calls = mockFetch([eligible, () => oldRead.promise, () => newRead.promise]);
  const first = await mountBanner();
  await flush();
  const click = action(first.render()).onClick;
  const pending = await mountBanner();
  request.setAuthSession(other);
  expectBanner(first.render(), false);
  await click();
  assert.equal(calls.length, 2);
  assert.equal(calls[1].options.signal.aborted, true);
  const next = await mountBanner();
  oldRead.resolve(Response.json(eligible));
  await flush();
  expectBanner(pending.render(), false);
  expectBanner(next.render(), false);
  newRead.resolve(Response.json({ status: 'ineligible' }));
  await flush();
  expectBanner(next.render(), false);
  assert.equal(calls.length, 3);
  first.close();
  pending.close();
  next.close();
});

test('切号或关闭后旧写入回执不能触发提示或隐藏下一会话的试用', async () => {
  for (const changeSession of [true, false]) {
    const write = deferred();
    const calls = mockFetch([eligible, () => write.promise, eligible]);
    const first = await mountBanner();
    await flush();
    const saving = action(first.render()).onClick();
    // 共享 Cookie 锁异步放行，先确认请求已发出再模拟迟到回执。
    await flush();
    assert.equal(calls[1].url, trialUrl + '/dismiss-reminder');
    if (changeSession) request.setAuthSession(other);
    else first.close();
    assert.equal(calls[1].options.signal.aborted, true);
    const next = await mountBanner();
    await flush();
    expectBanner(next.render(), true);
    write.resolve(Response.json({ status: 'dismissed' }));
    await saving;
    assert.deepEqual(first.toasts, []);
    expectBanner(next.render(), true);
    if (changeSession) first.close();
    next.close();
  }
});

test('401 由统一请求层清理会话，试用提示退出，二维码仍在', async () => {
  mockFetch([eligible, () => Response.json({
    error: { code: 'UNAUTHORIZED', message: '会话失效', requestId: 'trial-401' },
  }, { status: 401 })]);
  const view = await mountBanner();
  await flush();
  await action(view.render()).onClick();
  assert.equal(request.hasAuthSession(), false);
  expectBanner(view.render(), false);
  assert.deepEqual(view.toasts, []);
  view.close();
});
