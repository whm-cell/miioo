import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { transformWithOxc } from 'vite';
import { deferred, mockFetch, request } from './lib/mio-contract-harness.mjs';
import { flush } from './lib/workbench-hook-harness.mjs';
import * as api from '../src/api/config.js';
import { getProviderModelMessage } from '../src/components/apiConfig/ProviderModelMessages.js';

const element = (type, props, ...children) => ({ type, props, children });
const shared = { element, Fragment: 'fragment', Button: 'button', ...api, getProviderModelMessage };

async function compile(path, name) {
  const source = (await readFile(new URL(`../src/components/${path}.jsx`, import.meta.url), 'utf8'))
    .replace(/^import[\s\S]*? from ['"][^'"]+['"];\n/gm, '')
    .replace('export default function ', 'function ');
  const { code } = await transformWithOxc(source, `${path}.jsx`, { jsx: { runtime: 'classic', pragma: 'element', pragmaFrag: 'Fragment' } });
  return (scope) => new Function(...Object.keys(scope), `${code}\nreturn ${name};`)(...Object.values(scope));
}

const [badge, card, status, modal] = await Promise.all([
  compile('apiConfig/ModelDefaultBadge', 'ModelDefaultBadge'),
  compile('apiConfig/ModelCard', 'ModelCard'),
  compile('apiConfig/ModelDefaultStatus', 'ModelDefaultStatus'),
  compile('ApiConfigModal', 'ApiConfigModal'),
]);
const modelScope = { ...shared, ModelDefaultBadge: badge(shared) };
const ModelCard = card(modelScope);
const ModelDefaultStatus = status(modelScope);

function expand(node) {
  if (Array.isArray(node)) return node.map(expand);
  if (!node || typeof node !== 'object') return node;
  if (typeof node.type === 'function') return expand(node.type({ ...node.props, children: node.children }));
  return { ...node, children: expand(node.children) };
}

function nodes(node) {
  if (Array.isArray(node)) return node.flatMap(nodes);
  return node && typeof node === 'object' ? [node, ...nodes(node.children)] : [];
}

function text(node) {
  if (Array.isArray(node)) return node.map(text).join('');
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  return node?.children ? text(node.children) : '';
}

function button(tree, label) {
  const match = nodes(tree).find(node => node.type === 'button' && text(node) === label);
  assert.ok(match, `缺少按钮「${label}」`);
  return match.props;
}

function modalFixture() {
  let cursor = 0;
  const slots = [];
  const pending = [];
  const toasts = [];
  const Component = modal({
    ...shared, ModelCard, ModelDefaultStatus, ApiRecommendationBanner: 'recommendation', ConfirmDialog: 'confirm',
    TextField: 'text-field', ProviderRevisionDialog: 'conflict', RemoteReadStatus: 'read-status', ModalCloseButton: 'close',
    showGlobalToast: (...args) => { toasts.push(args); }, getAuthSessionGeneration: request.getAuthSessionGeneration,
    useState(initial) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = typeof initial === 'function' ? initial() : initial;
      return [slots[index], update => { slots[index] = typeof update === 'function' ? update(slots[index]) : update; }];
    },
    useRef(current) { return slots[cursor++] ??= { current }; },
    useEffect(run, deps) {
      const index = cursor++;
      if (slots[index]?.deps.every((value, offset) => Object.is(value, deps[offset]))) return;
      pending.push(() => {
        slots[index]?.cleanup?.();
        slots[index] = { deps, cleanup: run() };
      });
    },
  });
  return {
    render() {
      cursor = 0;
      const tree = expand(Component({ open: true }));
      while (pending.length) pending.shift()();
      return tree;
    },
    toasts,
  };
}

const providerUrl = '/api/v1/providers/onelink';
const modelsUrl = `${providerUrl}/models`;
const providerView = revision => ({ revision, hasKey: true, enabled: true, masked: '••••', catalog: { stale: false } });
const modelRef = id => `onelink:model:00000000-0000-4000-8000-${String(id).padStart(12, '0')}`;
const row = (usage, ref, source, effective = true, unavailableReason = null, platformModelRef = null) =>
  ({ usage, modelRef: ref, source, effective, unavailableReason, platformModelRef });
const catalog = (provider, items, defaults) => ({ provider, items, defaults });

function model(usage, id, name, { enabled = true, personal = false, contextWindow } = {}) {
  const chat = usage === 'chat';
  return {
    modelRef: modelRef(id), modelId: `test-model-${id}`, name, category: usage, description: null,
    enabled: chat ? enabled : !enabled, runnable: chat && enabled, isDefault: chat && personal,
    ...(chat ? { adaptation: { metadata: { contextWindow } } } : { [usage]: { enabled, runnable: enabled } }),
    preferences: personal ? [{ usage, isDefault: true }] : [],
  };
}

async function settle(fixture) {
  fixture.render();
  await flush();
  return fixture.render();
}

async function open(fixture) {
  await settle(fixture);
  await flush();
  return fixture.render();
}

const err = (status, code) => Response.json({ error: { code, message: 'fixture upstream detail', requestId: 'fixture-request' } }, { status });
const patchBody = ({ url, options }) => {
  assert.equal(url, modelsUrl);
  assert.equal(options.method, 'PATCH');
  return JSON.parse(options.body);
};

test.beforeEach(() => request.setAuthSession({ userId: 'api-config-test', sessionId: 'api-config-session' }));

for (const [usage, tab] of [['chat', '对话模型'], ['image', '图片模型'], ['video', '视频模型']]) {
  test(`${tab}从权威目录展示平台默认，可设置个人默认和按用途停用`, async () => {
    const provider = providerView(7);
    const configured = providerView(8);
    const disabled = providerView(9);
    const system = model(usage, 1, '平台模型', { contextWindow: 128_000 });
    const personal = model(usage, 1, '平台模型', { personal: true, contextWindow: 128_000 });
    const off = model(usage, 1, '平台模型', { personal: true, enabled: false, contextWindow: 128_000 });
    const platformEntry = row(usage, system.modelRef, 'platform', true, null, system.modelRef);
    const userEntry = row(usage, system.modelRef, 'user', true, null, system.modelRef);
    const offEntry = row(usage, system.modelRef, 'user', false, 'MODEL_DISABLED', system.modelRef);
    const calls = mockFetch([
      provider, catalog(provider, [system], [platformEntry]), catalog(provider, [system], [platformEntry]),
      configured, catalog(configured, [personal], [userEntry]), disabled, catalog(disabled, [off], [offEntry]),
    ]);
    const fixture = modalFixture();
    const all = await open(fixture);
    button(all, tab).onClick();
    const detail = await settle(fixture);
    assert.equal(calls[2].url, `${modelsUrl}?category=${usage}`);
    assert.match(text(detail), /管理员变更平台默认时将自动同步/);
    const initialCard = nodes(detail).find(node => node.type === 'li');
    assert.match(initialCard.props.className, /border-blue-alpha-40/);
    assert.ok(nodes(initialCard).some(node => node.type === 'span' && text(node) === '跟随系统默认'));
    assert.equal(button(initialCard, '设为默认').disabled, false);
    await button(initialCard, '设为默认').onClick();
    assert.deepEqual(patchBody(calls[3]), { modelRef: system.modelRef, expectedRevision: 7, usage, isDefault: true });

    const afterSet = await settle(fixture);
    assert.match(text(afterSet), /平台默认模型 平台模型/);
    assert.equal(button(afterSet, '恢复跟随系统').variant, 'link');
    const personalCard = nodes(afterSet).find(node => node.type === 'li');
    assert.equal(button(personalCard, '个人默认').disabled, true);
    assert.ok(nodes(personalCard).some(node => node.type === 'span' && text(node) === '个人默认'));
    await button(personalCard, '停用').onClick();
    assert.deepEqual(patchBody(calls[5]), { modelRef: system.modelRef, expectedRevision: 8, usage, enabled: false });

    const afterStop = await settle(fixture);
    assert.match(text(afterStop), /默认已失效/);
    assert.match(text(afterStop), /此模型在当前用途已停用/);
    assert.equal(button(afterStop, '启用').disabled, false);
  });
}

test('失效个人模型已从目录移除仍可恢复，修订冲突只回读，用户再次点击才提交新修订', async () => {
  const before = providerView(7);
  const latest = providerView(8);
  const after = providerView(9);
  const hiddenRef = modelRef(99);
  const chat = model('chat', 2, '个人对话', { personal: true });
  const video = model('video', 3, '平台视频');
  const chatEntry = row('chat', chat.modelRef, 'user');
  const hiddenEntry = row('video', hiddenRef, 'user', false, 'MODEL_HIDDEN', video.modelRef);
  const missingImage = row('image', modelRef(88), 'user');
  const defaults = [chatEntry, missingImage, hiddenEntry];
  const calls = mockFetch([
    before, catalog(before, [chat, video], defaults), catalog(before, [video], defaults),
    () => err(409, 'PROVIDER_REVISION_CONFLICT'), latest, catalog(latest, [video], defaults),
    after, catalog(after, [video], [chatEntry, row('video', video.modelRef, 'platform', true, null, video.modelRef)]),
  ]);
  const fixture = modalFixture();
  const all = await open(fixture);
  const summary = nodes(all).find(node => node.props?.['aria-label'] === '各用途默认模型');
  assert.ok(summary);
  assert.equal(summary.children.flat().length, 3);
  assert.match(text(summary), /当前默认对话模型缺 contextWindow，漫剧剧本确认\/主体\/分镜将不可用/);
  assert.match(text(all), /缺上下文窗口 · 漫剧不可用/);
  assert.match(text(summary), /模型已下架或不可见/);
  assert.match(text(summary), /图片默认已失效当前默认模型不可用/);
  assert.equal(nodes(summary).filter(node => node.type === 'button' && text(node) === '恢复跟随系统').length, 3);
  button(all, '视频模型').onClick();

  const detail = await settle(fixture);
  const restore = button(detail, '恢复跟随系统');
  assert.equal(restore.disabled, false);
  assert.equal(nodes(detail).filter(node => node.type === 'li').length, 1);
  await restore.onClick();
  assert.deepEqual(patchBody(calls[3]), { modelRef: hiddenRef, expectedRevision: 7, usage: 'video', isDefault: false });
  assert.equal(calls[4].url, providerUrl);
  const conflicted = fixture.render();
  assert.equal(button(conflicted, '恢复跟随系统').disabled, true);
  const conflict = nodes(conflicted).find(node => node.type === 'conflict').props;
  conflict.onConfirm(conflict.conflict.currentProvider);
  const refreshed = await settle(fixture);
  assert.equal(calls.length, 6);
  assert.equal(calls[5].url, `${modelsUrl}?category=video`);
  await button(refreshed, '恢复跟随系统').onClick();
  assert.deepEqual(patchBody(calls[6]), { modelRef: hiddenRef, expectedRevision: 8, usage: 'video', isDefault: false });
  const restored = await settle(fixture);
  assert.match(text(restored), /跟随系统默认/);
  assert.ok(!text(restored).includes('恢复跟随系统'));
});

test('历史个人默认没有模型引用时，恢复按用途提交空字符串并回读平台默认', async () => {
  const before = providerView(7);
  const after = providerView(8);
  const video = model('video', 3, '平台视频');
  const orphan = row('video', null, 'user', false, 'MODEL_HIDDEN', video.modelRef);
  const platform = row('video', video.modelRef, 'platform', true, null, video.modelRef);
  const calls = mockFetch([
    before, catalog(before, [video], [orphan]),
    ({ options }) => JSON.parse(options.body).modelRef === '' ? Response.json(after) : err(400, 'BODY_INVALID'),
    catalog(after, [video], [platform]),
  ]);

  const fixture = modalFixture();
  const initial = await open(fixture);
  assert.match(text(initial), /默认已失效/);
  const restore = button(initial, '恢复跟随系统');
  assert.equal(restore.disabled, false);
  await restore.onClick();
  assert.deepEqual(patchBody(calls[2]), { modelRef: '', expectedRevision: 7, usage: 'video', isDefault: false });

  const refreshed = await settle(fixture);
  assert.equal(calls[3].url, modelsUrl);
  assert.equal(calls.length, 4);
  assert.match(text(refreshed), /跟随系统默认/);
  assert.ok(!text(refreshed).includes('默认已失效'));
  assert.ok(!text(refreshed).includes('恢复跟随系统'));
});

test('目录加载、脱敏错误和重试分别呈现，缺失 defaults 不推断首项', async () => {
  const provider = providerView(7);
  const chat = model('chat', 2, '可用对话');
  const pending = deferred();
  mockFetch([
    provider, () => pending.promise, { provider, items: [chat] },
    catalog(provider, [chat], [row('chat', chat.modelRef, 'platform', false, 'MODEL_CONTEXT_WINDOW_REQUIRED', chat.modelRef)]),
    () => err(409, 'MODEL_ROUTE_DISABLED'),
  ]);
  const fixture = modalFixture();
  const loading = await open(fixture);
  assert.equal(nodes(loading).find(node => node.type === 'read-status').props.loading, true);
  assert.ok(!text(loading).includes('未设置默认模型'));

  pending.resolve(err(500, 'UNEXPECTED'));
  await flush();
  const failed = nodes(fixture.render()).find(node => node.type === 'read-status').props;
  assert.equal(failed.error, '无法读取模型目录，请重试');
  failed.onRetry();
  const retried = await settle(fixture);
  assert.match(text(retried), /未设置默认模型/);
  assert.ok(!text(retried).includes('跟随系统默认'));

  button(retried, '对话模型').onClick();
  const invalid = await settle(fixture);
  assert.match(text(invalid), /默认已失效/);
  assert.match(text(invalid), /当前默认对话模型缺 contextWindow，漫剧剧本确认\/主体\/分镜将不可用/);
  assert.ok(!text(invalid).includes('MODEL_CONTEXT_WINDOW_REQUIRED'));
  await button(invalid, '设为默认').onClick();
  assert.deepEqual(fixture.toasts, [['error', '模型路由已停用']]);
});
