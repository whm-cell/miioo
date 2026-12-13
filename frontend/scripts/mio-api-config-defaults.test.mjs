import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { transformWithOxc } from 'vite';
import { deferred, mockFetch, request } from './lib/mio-contract-harness.mjs';
import { flush } from './lib/workbench-hook-harness.mjs';
import * as api from '../src/api/config.js';
import { subscribeModelConfig } from '../src/api/ModelConfigEvents.js';
import * as customProviderConfig from '../src/components/apiConfig/CustomProviderConfig.js';
import { API_CONFIG_LAYER } from '../src/components/apiConfig/ApiConfigLayers.js';
import { getProviderModelMessage } from '../src/utils/ProviderModelMessages.js';

const element = (type, props, ...children) => ({ type, props, children });
const shared = {
  element, Fragment: 'fragment', Button: 'button', ...api, API_CONFIG_LAYER, getProviderModelMessage,
  OUTPAINT_ONLY_MESSAGE: customProviderConfig.OUTPAINT_ONLY_MESSAGE,
};

async function compile(path, name, extension = 'jsx') {
  const source = (await readFile(new URL(`../src/components/${path}.${extension}`, import.meta.url), 'utf8'))
    .replace(/^import[\s\S]*? from ['"][^'"]+['"];\n/gm, '')
    .replace('export default function ', 'function ');
  const { code } = await transformWithOxc(source, `${path}.${extension}`, { jsx: { runtime: 'classic', pragma: 'element', pragmaFrag: 'Fragment' } });
  return (scope) => new Function(...Object.keys(scope), `${code}\nreturn ${name};`)(...Object.values(scope));
}

const [badge, card, status, modal, customSession] = await Promise.all([
  compile('apiConfig/ModelDefaultBadge', 'ModelDefaultBadge'),
  compile('apiConfig/ModelCard', 'ModelCard'),
  compile('apiConfig/ModelDefaultStatus', 'ModelDefaultStatus'),
  compile('ApiConfigModal', 'ApiConfigModal'),
  compile('apiConfig/useCustomProviderSession', 'useCustomProviderSession', 'js'),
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
  const scope = {
    ...shared, ...customProviderConfig, ModelCard, ModelDefaultStatus,
    ApiRecommendationBanner: 'recommendation', ConfirmDialog: 'confirm', ProviderCards: 'provider-cards',
    CustomProviderModal: 'custom-provider', CustomModelImport: 'custom-import', ModelEditor: 'model-editor',
    TextField: 'text-field', ProviderRevisionDialog: 'conflict', RemoteReadStatus: 'read-status', ModalCloseButton: 'close',
    showGlobalToast: (...args) => { toasts.push(args); }, getAuthSessionGeneration: request.getAuthSessionGeneration,
    document: { body: {} }, createPortal: value => value,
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
  };
  const Component = modal({ ...scope, useCustomProviderSession: customSession(scope) });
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

const providersUrl = '/api/v1/providers';
const providerUrl = `${providersUrl}/onelink`;
const modelsUrl = `${providerUrl}/models`;
const providerView = (revision, patch) => ({
  id: 'onelink-card', type: 'onelink', revision, hasKey: true, enabled: true,
  masked: '••••', catalog: { stale: false }, ...patch,
});
function mockOneLinkConfig([onelink, ...responses]) {
  return mockFetch([{ customProvidersEnabled: false, onelink, customProviders: [] }, ...responses]);
}
const modelRef = id => `onelink:model:00000000-0000-4000-8000-${String(id).padStart(12, '0')}`;
const row = (usage, ref, source, effective = true, unavailableReason = null, platformModelRef = null) =>
  ({ usage, modelRef: ref, source, effective, unavailableReason, platformModelRef, personalFallback: null });
const catalog = (provider, items, defaults) => ({ provider, items, defaults });

function model(usage, id, name, { enabled = true, personal = false, contextWindow, accountError } = {}) {
  const chat = usage === 'chat';
  const music = usage === 'music';
  const runnable = enabled && !accountError && !music;
  const unavailableReason = accountError ?? (!enabled ? 'MODEL_DISABLED' : music ? 'ADAPTER_PENDING' : null);
  return {
    modelRef: modelRef(id), modelId: `test-model-${id}`, name, category: usage, description: null,
    enabled: chat ? enabled : !enabled, runnable: chat && runnable, isDefault: chat && personal,
    ...(chat ? { adaptation: { metadata: { contextWindow } }, unavailableReason }
      : { [usage]: { enabled, runnable, unavailableReason, ...(music && { selectable: enabled && !accountError }) } }),
    preferences: personal ? [{ usage, enabled, isDefault: true, effectiveDefault: runnable }] : [],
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

test('多服务商直读隐藏原因，全部及分类页签切到自定义卡也保持一致提示', async () => {
  const provider = providerView(7);
  const ref = modelRef(1);
  const ownDefault = row('chat', ref, 'platform', false, 'MODEL_USER_HIDDEN', ref);
  const aggregateCatalog = { items: [], defaults: [row('chat', null, null, false, 'MODEL_USER_HIDDEN')] };
  const customCard = { id: 'custom-card', type: 'custom', enabled: true, hasKey: true, baseUrl: 'https://custom.example.com/v1' };
  const calls = mockFetch([
    { customProvidersEnabled: true, onelink: provider, customProviders: [customCard] },
    catalog(provider, [], [ownDefault]), aggregateCatalog,
    catalog(provider, [], [ownDefault]), aggregateCatalog,
    { models: [] }, aggregateCatalog,
    { models: [] }, aggregateCatalog,
  ]);
  const fixture = modalFixture();
  const check = tree => {
    assert.match(text(tree), /默认已失效/);
    assert.match(text(tree), /系统默认模型已隐藏，请从下方选择默认模型，或换 Key 重新测试恢复/);
    assert.doesNotMatch(text(tree), /MODEL_USER_HIDDEN/);
  };
  check(await open(fixture));
  button(fixture.render(), '对话模型').onClick();
  check(await settle(fixture));
  nodes(fixture.render()).find(node => node.type === 'provider-cards').props.onSelect(customCard.id);
  check(await settle(fixture));
  assert.equal(calls[5].url, '/api/v1/providers/custom/custom-card/models?category=chat');
  button(fixture.render(), '全部').onClick();
  check(await settle(fixture));
  assert.equal(calls[7].url, '/api/v1/providers/custom/custom-card/models');
});

const err = (status, code) => Response.json({ error: { code, message: 'fixture upstream detail', requestId: 'fixture-request' } }, { status });
const patchBody = ({ url, options }) => {
  assert.equal(url, modelsUrl);
  assert.equal(options.method, 'PATCH');
  return JSON.parse(options.body);
};

test.beforeEach(() => request.setAuthSession({ userId: 'api-config-test', sessionId: 'api-config-session' }));

for (const usage of ['chat', 'image', 'video', 'voice', 'music']) {
  test(`OneLink ${usage} 仅停用态提供删除，确认后 PATCH 隐藏并刷新目录`, async () => {
    const provider = providerView(7);
    const updated = providerView(8);
    const off = model(usage, 1, '待删除模型', { enabled: false });
    const entry = row(usage, off.modelRef, 'platform', false, 'MODEL_DISABLED', off.modelRef);
    const calls = mockOneLinkConfig([
      provider, catalog(provider, [off], [entry]), updated, catalog(updated, [], [{ ...entry, unavailableReason: 'MODEL_USER_HIDDEN' }]),
    ]);
    const fixture = modalFixture();
    const initial = await open(fixture);
    const card = nodes(initial).find(node => node.type === 'li');
    assert.deepEqual(nodes(card).filter(node => node.type === 'button').map(text), ['删除', '启用', '编辑展示信息']);
    button(card, '删除').onClick();
    const confirmation = nodes(fixture.render()).find(node => node.type === 'confirm').props;
    assert.equal(calls.length, 2);
    assert.equal(confirmation.zIndex, API_CONFIG_LAYER.confirmDelete);
    assert.equal(confirmation.manageFocus, true);
    assert.match(confirmation.description, /仅对当前账号隐藏，不影响其他用户/);
    assert.match(confirmation.description, /重新保存 API Key 并测试连接成功后可恢复默认列表/);
    assert.match(confirmation.description, /当前用途系统默认模型，隐藏后需另选其他模型为默认/);
    await confirmation.onConfirm();
    assert.deepEqual(patchBody(calls[2]), { modelRef: off.modelRef, usage, hidden: true, expectedRevision: 7 });
    const after = await settle(fixture);
    assert.equal(calls[3].url, modelsUrl);
    assert.equal(nodes(after).some(node => node.type === 'confirm' || node.type === 'li'), false);
    assert.match(text(after), /系统默认模型已隐藏，请从下方选择默认模型，或换 Key 重新测试恢复/);
    assert.match(text(after), /默认已失效/);
    assert.doesNotMatch(text(after), /此模型在当前用途已停用|MODEL_USER_HIDDEN/);
    assert.deepEqual(fixture.toasts, [['success', '模型已删除']]);

    for (const enabled of [true, false]) {
      const tree = expand(ModelCard({ model: model(usage, 2, '模型', { enabled }), usage, onDelete() {} }));
      assert.equal(nodes(tree).some(node => node.type === 'button' && text(node) === '删除'), !enabled);
      const readOnly = expand(ModelCard({ model: off, usage, readOnly: true, onDelete() {} }));
      assert.equal(nodes(readOnly).some(node => node.type === 'button'), false);
    }
  });
}

test('个人默认停用且不在当前卡目录时，不误报系统默认已隐藏', () => {
  const entry = row('chat', modelRef(1), 'user', false, 'MODEL_DISABLED', modelRef(2));
  for (const category of [undefined, 'chat']) {
    const tree = expand(ModelDefaultStatus({ category, items: [], defaults: [entry] }));
    assert.match(text(tree), /默认已失效/);
    assert.match(text(tree), /此模型在当前用途已停用/);
    assert.doesNotMatch(text(tree), /系统默认模型已隐藏|换 Key 重新测试恢复/);
  }
});

test('个人隐藏取消不写入，提交防连点，服务端拒绝保留确认框和真实中文错误', async () => {
  const provider = providerView(7);
  const off = model('chat', 1, '非平台默认模型', { enabled: false });
  const pending = deferred();
  const calls = mockOneLinkConfig([provider, catalog(provider, [off], []), () => pending.promise]);
  const fixture = modalFixture();
  let tree = await open(fixture);
  button(tree, '删除').onClick();
  let dialog = nodes(fixture.render()).find(node => node.type === 'confirm').props;
  assert.doesNotMatch(dialog.description, /当前用途系统默认模型/);
  dialog.onCancel();
  assert.equal(nodes(fixture.render()).some(node => node.type === 'confirm'), false);
  assert.equal(calls.length, 2);
  button(fixture.render(), '删除').onClick();
  dialog = nodes(fixture.render()).find(node => node.type === 'confirm').props;
  const first = dialog.onConfirm();
  tree = fixture.render();
  assert.equal(nodes(tree).find(node => node.type === 'confirm').props.busy, true);
  assert.equal(button(tree, '删除').disabled, true);
  await dialog.onConfirm();
  assert.equal(calls.length, 3);
  pending.resolve(err(409, 'MODEL_MUST_BE_DISABLED'));
  await first;
  assert.equal(nodes(fixture.render()).some(node => node.type === 'confirm'), true);
  assert.deepEqual(fixture.toasts, [['error', '请先停用该模型后再删除']]);
  assert.equal(getProviderModelMessage('MODEL_MUST_BE_DISABLED'), '请先停用该模型后再删除');
});

test('个人隐藏修订冲突关闭确认框并复用回读与冲突弹窗，不自动重试', async () => {
  const provider = providerView(7);
  const latest = providerView(9);
  const off = model('chat', 1, '模型', { enabled: false });
  const calls = mockOneLinkConfig([provider, catalog(provider, [off], []), () => err(409, 'PROVIDER_REVISION_CONFLICT'), latest]);
  const fixture = modalFixture();
  button(await open(fixture), '删除').onClick();
  await nodes(fixture.render()).find(node => node.type === 'confirm').props.onConfirm();
  const tree = fixture.render();
  assert.equal(nodes(tree).some(node => node.type === 'confirm'), false);
  assert.equal(nodes(tree).find(node => node.type === 'conflict').props.conflict.currentProvider.revision, 9);
  assert.equal(calls[3].url, providerUrl);
  assert.equal(calls.filter(call => call.options.method === 'PATCH').length, 1);
  assert.deepEqual(fixture.toasts, []);
});


for (const [usage, tab] of [['chat', '对话模型'], ['image', '图片模型'], ['video', '视频模型'], ['voice', '配音模型']]) {
  test(`${tab}从权威目录展示平台默认，可设置个人默认和按用途停用`, async () => {
    const provider = providerView(7);
    const configured = providerView(8);
    const disabled = providerView(9);
    const enabled = providerView(10);
    const restored = providerView(11);
    const system = model(usage, 1, '平台模型', { contextWindow: 128_000 });
    const personal = model(usage, 1, '平台模型', { personal: true, contextWindow: 128_000 });
    const off = model(usage, 1, '平台模型', { personal: true, enabled: false, contextWindow: 128_000 });
    const platformEntry = row(usage, system.modelRef, 'platform', true, null, system.modelRef);
    const userEntry = row(usage, system.modelRef, 'user', true, null, system.modelRef);
    const offEntry = row(usage, system.modelRef, 'user', false, 'MODEL_DISABLED', system.modelRef);
    const calls = mockOneLinkConfig([
      provider, catalog(provider, [system], [platformEntry]), catalog(provider, [system], [platformEntry]),
      configured, catalog(configured, [personal], [userEntry]), disabled, catalog(disabled, [off], [offEntry]),
      enabled, catalog(enabled, [personal], [userEntry]), restored, catalog(restored, [system], [platformEntry]),
    ]);
    const fixture = modalFixture();
    const all = await open(fixture);
    assert.equal(calls[0].url, providersUrl);
    assert.ok(!nodes(all).some(node => node.type === 'provider-cards' || node.type === 'custom-provider'));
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
    await button(afterStop, '启用').onClick();
    assert.deepEqual(patchBody(calls[7]), { modelRef: system.modelRef, expectedRevision: 9, usage, enabled: true });
    const afterEnable = await settle(fixture);
    await button(afterEnable, '恢复跟随系统').onClick();
    assert.deepEqual(patchBody(calls[9]), { modelRef: system.modelRef, expectedRevision: 10, usage, isDefault: false });
    assert.match(text(await settle(fixture)), /跟随系统默认/);
  });
}

test('五类摘要与原分类页签齐全，回退保留已移除个人选择，修订冲突只回读', async () => {
  const before = providerView(7);
  const latest = providerView(8);
  const after = providerView(9);
  const hiddenRef = modelRef(99);
  const chat = model('chat', 2, '个人对话', { personal: true });
  const video = model('video', 3, '平台视频');
  const chatEntry = row('chat', chat.modelRef, 'user');
  const platformEntry = row('video', video.modelRef, 'platform', true, null, video.modelRef);
  const hiddenEntry = { ...platformEntry,
    personalFallback: { modelRef: hiddenRef, unavailableReason: 'MODEL_HIDDEN' } };
  const missingImageRef = modelRef(88);
  const missingImage = { ...row('image', missingImageRef, 'platform', true, null, missingImageRef),
    personalFallback: { modelRef: modelRef(89), unavailableReason: 'MODEL_HIDDEN' } };
  const defaults = [chatEntry, missingImage, hiddenEntry];
  const calls = mockOneLinkConfig([
    before, catalog(before, [chat, video], defaults), catalog(before, [video], defaults),
    () => err(409, 'PROVIDER_REVISION_CONFLICT'), latest, catalog(latest, [video], defaults),
    after, catalog(after, [video], [chatEntry, platformEntry]),
  ]);
  const fixture = modalFixture();
  const all = await open(fixture);
  const summary = nodes(all).find(node => node.props?.['aria-label'] === '各用途默认模型');
  assert.ok(summary);
  const summaryRows = summary.children.flat();
  assert.deepEqual(summaryRows.map(node => text(node.children[0])), ['对话', '图片', '视频', '配音', '音乐']);
  const categoryGroup = nodes(all).find(node => node.props?.['aria-label'] === '模型分类');
  assert.deepEqual(nodes(categoryGroup).filter(node => node.type === 'button').map(text),
    ['全部', '对话模型', '图片模型', '视频模型', '配音模型', '音乐模型']);
  assert.match(text(summary), /当前默认对话模型缺 contextWindow，漫剧剧本确认\/主体\/分镜将不可用/);
  assert.match(text(all), /缺上下文窗口 · 漫剧不可用/);
  assert.match(text(summary), /模型已下架或不可见/);
  assert.match(text(summaryRows[1]), /图片默认已失效当前默认模型不可用/);
  assert.doesNotMatch(text(summaryRows[1]), /已自动回退平台默认/);
  assert.equal(nodes(summary).filter(node => node.type === 'button' && text(node) === '恢复跟随系统').length, 3);
  button(all, '视频模型').onClick();

  const detail = await settle(fixture);
  const restore = button(detail, '恢复跟随系统');
  assert.equal(restore.disabled, false);
  assert.equal(nodes(detail).filter(node => node.type === 'li').length, 1);
  assert.match(nodes(detail).find(node => node.type === 'li').props.className, /border-blue-alpha-40/);
  assert.match(text(detail), /跟随系统默认/);
  assert.match(text(detail), /模型已下架或不可见/);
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

for (const fallback of [false, true]) test(`历史个人默认没有引用，${fallback ? '生效回退' : '无有效回退'}时恢复都提交空字符串`, async () => {
  const before = providerView(7);
  const after = providerView(8);
  const video = model('video', 3, '平台视频');
  const platform = row('video', video.modelRef, 'platform', true, null, video.modelRef);
  const orphan = fallback ? { ...platform, personalFallback: { modelRef: null, unavailableReason: 'MODEL_HIDDEN' } }
    : row('video', null, 'user', false, 'MODEL_HIDDEN', video.modelRef);
  const calls = mockOneLinkConfig([
    before, catalog(before, [video], [orphan]),
    ({ options }) => JSON.parse(options.body).modelRef === '' ? Response.json(after) : err(400, 'BODY_INVALID'),
    catalog(after, [video], [platform]),
  ]);

  const fixture = modalFixture();
  const initial = await open(fixture);
  assert.match(text(initial), fallback ? /跟随系统/ : /默认已失效/);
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

test('配音回退高亮平台模型，保留失效个人目标供清理', async () => {
  const usage = 'voice';
  const before = providerView(7);
  const after = providerView(8);
  const personal = model(usage, 20, '原个人配音', { personal: true, enabled: false });
  const platform = model(usage, 21, '平台配音');
  const platformEntry = row(usage, platform.modelRef, 'platform', true, null, platform.modelRef);
  const fallback = { ...platformEntry,
    personalFallback: { modelRef: personal.modelRef, unavailableReason: 'MODEL_DISABLED' } };
  const items = [personal, platform];
  const calls = mockOneLinkConfig([
    before, catalog(before, items, [fallback]), catalog(before, items, [fallback]),
    after, catalog(after, items, [platformEntry]),
  ]);
  const fixture = modalFixture();
  const all = await open(fixture);
  button(all, '配音模型').onClick();
  const detail = await settle(fixture);
  const [oldCard, platformCard] = nodes(detail).filter(node => node.type === 'li');
  assert.match(text(oldCard), /原个人配音/);
  assert.doesNotMatch(oldCard.props.className, /border-blue-alpha-40/);
  assert.ok(!nodes(oldCard).some(node => node.type === 'span' && text(node) === '个人默认'));
  assert.match(text(platformCard), /平台配音.*跟随系统默认/);
  assert.match(platformCard.props.className, /border-blue-alpha-40/);
  assert.match(text(detail), /原个人默认已失效（此模型在当前用途已停用），已自动回退平台默认/);

  await button(detail, '恢复跟随系统').onClick();
  assert.deepEqual(patchBody(calls[3]), { modelRef: personal.modelRef, expectedRevision: 7, usage, isDefault: false });
  assert.doesNotMatch(text(await settle(fixture)), /原个人默认已失效/);
});

test('平台配音型号尚未发现时提示连接测试，默认保持失效', async () => {
  const provider = providerView(7);
  const ref = modelRef(21);
  const view = catalog(provider, [], [row('voice', ref, 'platform', false, 'MODEL_CATALOG_NOT_DISCOVERED', ref)]);
  mockOneLinkConfig([provider, view, view]);
  const fixture = modalFixture();
  const all = await open(fixture);
  button(all, '配音模型').onClick();
  const detail = await settle(fixture);
  assert.match(text(detail), /默认已失效/);
  assert.match(text(detail), /请先点击『测试连接 \/ 发现模型』以发现配音模型/);
  assert.doesNotMatch(text(detail), /未设置默认模型|恢复跟随系统/);
});

test('音乐待适配按普通预设展示，可设置、停用、恢复和启用，并派发配置变更', async t => {
  const usage = 'music';
  const before = providerView(7), saved = providerView(8), stopped = providerView(9);
  const cleared = providerView(10), restarted = providerView(11);
  const system = model(usage, 31, '平台音乐预设');
  const choice = model(usage, 32, '个人音乐预设');
  const chosen = model(usage, 32, '个人音乐预设', { personal: true });
  const disabled = model(usage, 32, '个人音乐预设', { personal: true, enabled: false });
  const clearedChoice = { ...disabled, preferences: [{ ...disabled.preferences[0], isDefault: false }] };
  const available = row(usage, system.modelRef, 'platform', false, 'ADAPTER_PENDING', system.modelRef);
  const owned = { ...available, modelRef: choice.modelRef, source: 'user' };
  const fallback = { ...available, personalFallback: { modelRef: choice.modelRef, unavailableReason: 'MODEL_DISABLED' } };
  const calls = mockOneLinkConfig([
    before, catalog(before, [system, choice], [available]), catalog(before, [system, choice], [available]),
    saved, catalog(saved, [system, chosen], [owned]),
    stopped, catalog(stopped, [system, disabled], [fallback]),
    cleared, catalog(cleared, [system, clearedChoice], [available]),
    restarted, catalog(restarted, [system, choice], [available]),
  ]);
  const events = [];
  t.after(subscribeModelConfig(generation => events.push(generation)));
  const fixture = modalFixture();
  const all = await open(fixture);
  button(all, '音乐模型').onClick();
  const detail = await settle(fixture);
  assert.equal(calls[2].url, `${modelsUrl}?category=music`);
  assert.match(text(detail), /跟随系统/);
  assert.match(text(detail), /待模型路由适配/);
  assert.doesNotMatch(text(detail), /默认已失效/);
  assert.ok(!nodes(detail).some(node => node.type === 'span' && text(node) === '可运行'));
  const pending = nodes(detail).filter(node => node.type === 'span' && /待模型路由适配/.test(text(node)));
  assert.ok(pending.length >= 1);
  for (const hint of pending) {
    assert.match(hint.props.className, /text-text-secondary/);
    assert.doesNotMatch(hint.props.className, /red-alpha|text-text-danger|text-text-alert/);
  }
  const cards = tree => nodes(tree).filter(node => node.type === 'li');
  const [systemCard, choiceCard] = cards(detail);
  assert.match(systemCard.props.className, /border-blue-alpha-40/);
  assert.match(text(systemCard), /跟随系统默认/);
  const choose = button(choiceCard, '设为默认');
  assert.equal(choose.disabled, false);
  await choose.onClick();
  assert.deepEqual(patchBody(calls[3]), { modelRef: choice.modelRef, expectedRevision: 7, usage, isDefault: true });

  const selected = await settle(fixture);
  assert.match(text(selected), /个人默认/);
  assert.doesNotMatch(text(selected), /默认已失效/);
  await button(cards(selected)[1], '停用').onClick();
  assert.deepEqual(patchBody(calls[5]), { modelRef: choice.modelRef, expectedRevision: 8, usage, enabled: false });

  const afterStop = await settle(fixture);
  assert.match(text(afterStop), /原个人默认已失效（此模型在当前用途已停用），已自动回退平台默认/);
  assert.match(text(cards(afterStop)[1]), /此模型在当前用途已停用/);
  await button(afterStop, '恢复跟随系统').onClick();
  assert.deepEqual(patchBody(calls[7]), { modelRef: choice.modelRef, expectedRevision: 9, usage, isDefault: false });

  const afterClear = await settle(fixture);
  assert.doesNotMatch(text(afterClear), /原个人默认已失效/);
  const enable = button(cards(afterClear)[1], '启用');
  assert.equal(enable.disabled, false);
  await enable.onClick();
  assert.deepEqual(patchBody(calls[9]), { modelRef: choice.modelRef, expectedRevision: 10, usage, enabled: true });
  assert.match(text(await settle(fixture)), /跟随系统/);
  assert.deepEqual(events, Array(4).fill(request.getAuthSessionGeneration()));
});

test('可运行音乐的模型卡显示生效默认并支持设置个人默认', () => {
  const usage = 'music';
  const music = model(usage, 33, '可运行的音乐');
  const defaultEntry = row(usage, music.modelRef, 'platform', true, null, music.modelRef);
  for (const preference of [{}, { selectable: false }]) {
    const ready = { ...music, music: { enabled: true, runnable: true, unavailableReason: null, ...preference } };
    const updates = [];
    const tree = expand(ModelCard({
      model: ready, usage, defaultEntry, busy: false, onUpdate: patch => updates.push(patch),
    }));
    assert.match(tree.props.className, /border-blue-alpha-40/);
    assert.match(text(tree), /跟随系统默认/);
    assert.ok(nodes(tree).some(node => node.type === 'span' && text(node) === '可运行'));
    const choose = button(tree, '设为默认');
    assert.equal(choose.disabled, false);
    choose.onClick();
    assert.deepEqual(updates, [{ usage, isDefault: true }]);
  }
});

for (const [accountError, provider, message] of [
  ['PROVIDER_NOT_CONFIGURED', null, '请先配置 OneLinkAI API Key'],
  ['PROVIDER_DISABLED', providerView(7, { enabled: false }), 'OneLinkAI 服务已停用'],
  ['PROVIDER_AUTH_REJECTED', providerView(7, { credentialAuthState: 'rejected' }), 'OneLinkAI API Key 验证失败，请检查或更换'],
]) test(`音乐如实展示账号状态 ${accountError}`, async () => {
  const usage = 'music';
  const music = model(usage, 31, '暂不可用的音乐', { accountError });
  const view = catalog(provider, [music], [row(usage, null, null, false, accountError)]);
  mockOneLinkConfig([provider, view, view]);
  const fixture = modalFixture();
  const all = await open(fixture);
  const summary = nodes(all).find(node => node.props?.['aria-label'] === '各用途默认模型');
  const musicRow = summary.children.flat().find(node => text(node.children[0]) === '音乐');
  assert.ok(text(musicRow).includes(message));
  button(all, '音乐模型').onClick();
  const detail = await settle(fixture);
  assert.ok(text(detail).includes(message));
  assert.doesNotMatch(text(detail), /待模型路由适配/);
  assert.equal(button(detail, '设为默认').disabled, true);
});

test('目录加载、脱敏错误和重试分别呈现，缺失 defaults 不推断首项', async () => {
  const provider = providerView(7);
  const chat = model('chat', 2, '可用对话');
  const pending = deferred();
  mockOneLinkConfig([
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
