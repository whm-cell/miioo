import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { transformWithOxc } from 'vite';
import { deferred, request } from './lib/mio-contract-harness.mjs';
import { flush } from './lib/workbench-hook-harness.mjs';
import * as api from '../src/api/config.js';
import * as providerConfig from '../src/components/apiConfig/CustomProviderConfig.js';
import { getProviderModelMessage } from '../src/utils/ProviderModelMessages.js';

const element = (type, props, ...children) => ({ type, props, children });
const Fragment = 'fragment';
const shared = { element, Fragment, ...api, ...providerConfig, getProviderModelMessage };
const stubs = Object.fromEntries([
  'ApiRecommendationBanner', 'Button', 'Checkbox', 'ConfirmDialog', 'CustomModelImport',
  'CustomProviderModal', 'DropdownMenu', 'Ellipsis', 'IconButton', 'ModalCloseButton', 'ModelCard',
  'ModelDefaultStatus', 'ModelEditor', 'ProviderCards', 'ProviderRevisionDialog', 'Radio',
  'RemoteReadStatus', 'Select', 'TextField', 'Toggle',
].map(name => [name, name]));

async function compile(path) {
  const name = path.split('/').at(-1);
  const source = (await readFile(new URL(`../src/components/${path}.jsx`, import.meta.url), 'utf8'))
    .replace(/^import[\s\S]*? from ['"][^'"]+['"];\n/gm, '')
    .replace('export default function ', 'function ');
  const { code } = await transformWithOxc(source, `${name}.jsx`, {
    jsx: { runtime: 'classic', pragma: 'element', pragmaFrag: 'Fragment' },
  });
  return scope => new Function(...Object.keys(scope), `${code}\nreturn ${name};`)(...Object.values(scope));
}
const [main, editProvider, strip, importModels, editModel, modelCard] = await Promise.all([
  'ApiConfigModal', 'CustomProviderModal', 'apiConfig/ProviderCards', 'apiConfig/CustomModelImport',
  'apiConfig/ModelEditor', 'apiConfig/ModelCard',
].map(compile));

function fixture(compileComponent, props) {
  const state = [];
  const effects = [];
  const toasts = [];
  let cursor = 0;
  const Component = compileComponent({
    ...shared, ...stubs, ModelDefaultBadge: 'Badge',
    getAuthSessionGeneration: request.getAuthSessionGeneration,
    showGlobalToast: (...values) => toasts.push(values),
    createPortal: value => value,
    useState(initial) {
      const index = cursor++;
      if (!(index in state)) state[index] = typeof initial === 'function' ? initial() : initial;
      return [state[index], next => { state[index] = typeof next === 'function' ? next(state[index]) : next; }];
    },
    useRef(value) { return state[cursor++] ??= { current: value }; },
    useEffect(run, deps) {
      const index = cursor++;
      const previous = state[index];
      if (previous?.deps.length === deps.length && deps.every((value, offset) => Object.is(value, previous.deps[offset]))) return;
      effects.push(() => {
        previous?.cleanup?.();
        state[index] = { deps, cleanup: run() };
      });
    },
  });
  const expand = (node) => {
    if (Array.isArray(node)) return node.map(expand);
    if (!node || typeof node !== 'object') return node;
    if (typeof node.type === 'function') return expand(node.type({ ...node.props, children: node.children }));
    return { ...node, children: expand(node.children) };
  };
  return {
    render() {
      cursor = 0;
      const tree = expand(Component(props));
      while (effects.length) effects.shift()();
      return tree;
    },
    toasts,
  };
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

function find(tree, type, match = () => true) {
  const result = nodes(tree).find(node => node.type === type && match(node));
  assert.ok(result, `未找到 ${type}`);
  return result.props;
}

function button(tree, label) {
  return find(tree, 'Button', node => text(node) === label);
}

const card = (id, extra) => ({
  id, type: 'custom', displayName: id.toUpperCase(), createdAt: '2026-12-10T00:00:00Z',
  baseUrl: `https://${id}.example.com/v1`, defaultProtocol: 'openai-chat', authMode: 'bearer',
  enabled: true, hasKey: true, masked: '********', sortOrder: 0, modelCount: 0, revision: 3, ...extra,
});
const configuration = (customProviders, enabled = true) => ({
  customProvidersEnabled: enabled, onelink: null, customProviders,
});
const model = id => ({
  providerId: id, modelKey: id, modelRef: `custom:model:${id}`,
  rawModelId: `${id}-model`, displayName: `${id} 模型`, usage: 'chat', enabled: true, isDefault: true,
  capabilityMetadata: { inputModalities: ['text'], contextWindow: 128000, maxOutputTokens: 8192 },
});
const effective = model => ({
  items: [{ ...model, name: model.displayName, runnable: true }],
  defaults: [{ usage: 'chat', modelRef: model.modelRef, source: 'user', effective: true }],
  scenes: {},
});
const emptyCatalog = { items: [], defaults: [], scenes: {} };
const error = (status, code) => Response.json({ error: { code, message: code, requestId: 'fixture' } }, { status });

function mock(handler) {
  const calls = [];
  globalThis.fetch = async (url, options) => {
    const call = { url, method: options.method ?? 'GET', body: options.body ? JSON.parse(options.body) : null, signal: options.signal };
    calls.push(call);
    const result = await handler(call);
    if (result === undefined) throw new Error(`Unexpected request: ${call.method} ${url}`);
    return result instanceof Response ? result : Response.json(result);
  };
  return calls;
}

async function settle(session) {
  session.render();
  await flush();
  session.render();
  await flush();
  return session.render();
}

test.beforeEach(() => {
  request.setAuthSession({ userId: 'config-ui-test', sessionId: 'config-ui-session' });
});

test('只有自定义卡片时首次显示实际可用卡，切换后忽略旧目录回执', async () => {
  const old = deferred();
  const current = model('b');
  const received = [];
  const calls = mock(({ url, method }) => {
    if (method !== 'GET') return undefined;
    if (url === '/api/v1/providers') return configuration([card('a'), card('b')]);
    if (url === '/api/v1/providers/custom/a/models') return old.promise;
    if (url === '/api/v1/providers/custom/b/models') return { models: [current] };
    if (url === '/api/v1/providers/models') return effective(current);
    return undefined;
  });
  const session = fixture(main, { open: true, onConfigured: aggregate => received.push(aggregate) });
  const loading = await settle(session);
  const active = find(loading, 'ProviderCards');
  assert.equal(active.selectedId, 'a');
  assert.equal(received[0].customProviders.length, 2);
  active.onSelect('b');
  const found = await settle(session);
  assert.equal(find(found, 'ModelCard').model.modelRef, current.modelRef);
  assert.equal(find(found, 'ModelDefaultStatus').defaults[0].modelRef, current.modelRef);
  assert.equal(calls.find(call => call.url.endsWith('/a/models')).signal.aborted, true);
  old.resolve({ models: [model('a')] });
  await flush();
  assert.equal(find(session.render(), 'ModelCard').model.modelRef, current.modelRef);
  assert.ok(calls.every(call => call.method === 'GET'));
});

test('配置与替换密钥使用各阶段的修订，半成功后可重试密钥，关闭策略后仍可查看和删除', async () => {
  const a = card('a', { modelCount: 1 });
  let put = 0;
  const calls = mock(({ url, method }) => {
    if (url === '/api/v1/providers' && method === 'GET') return configuration([a]);
    if (url === '/api/v1/providers/models') return effective(model('a'));
    if (url === '/api/v1/providers/custom/a/models') return { models: [model('a')] };
    if (url === '/api/v1/providers/onelink/models') return emptyCatalog;
    if (url === '/api/v1/providers/custom/a' && method === 'PATCH') return { ...a, displayName: '已更名', revision: 4 };
    if (url.endsWith('/credential') && method === 'PUT') {
      put += 1;
      return put === 1 ? error(400, 'PROVIDER_KEY_INVALID') : { ...a, displayName: '已更名', revision: 5 };
    }
    if (url.endsWith('/test') && method === 'POST') return error(403, 'CUSTOM_PROVIDER_DISABLED');
    if (url === '/api/v1/providers/custom/a' && method === 'DELETE') return new Response(null, { status: 204 });
    return undefined;
  });
  const changes = [];
  const session = fixture(main, { open: true, onConfigured: aggregate => changes.push(aggregate) });
  const tree = await settle(session);
  find(tree, 'ProviderCards').onEdit(a.id);
  let editor = find(session.render(), 'CustomProviderModal');
  await editor.onSave({ displayName: '已更名' }, 'fixture-key');
  assert.deepEqual(calls.filter(call => ['PATCH', 'PUT'].includes(call.method)).map(call => call.body), [
    { displayName: '已更名', expectedRevision: 3 },
    { apiKey: 'fixture-key', expectedRevision: 4 },
  ]);
  editor = find(await settle(session), 'CustomProviderModal');
  assert.equal(editor.provider.displayName, '已更名');
  assert.match(session.toasts.flat().join(' '), /配置已保存，API Key 更新结果未确认/);
  await editor.onSave({}, 'fixture-key');
  const afterEdit = await settle(session);
  assert.equal(calls.filter(call => call.method === 'PATCH').length, 1);
  assert.deepEqual(calls.filter(call => call.method === 'PUT').at(-1).body, { apiKey: 'fixture-key', expectedRevision: 4 });
  assert.equal(nodes(afterEdit).some(node => node.type === 'CustomProviderModal'), false);
  await find(afterEdit, 'ProviderCards').onTest(a.id);
  const readonly = await settle(session);
  const cards = find(readonly, 'ProviderCards');
  assert.equal(cards.aggregate.customProvidersEnabled, false);
  const readOnlyModel = find(readonly, 'ModelCard');
  assert.equal(readOnlyModel.readOnly, true);
  assert.equal(nodes(fixture(modelCard, readOnlyModel).render()).some(node => text(node) === '编辑展示信息'), false);
  assert.equal(nodes(readonly).some(node => node.type === 'ModelEditor' || text(node) === '+ 添加模型'), false);
  cards.onEdit(a.id);
  const readOnlyEditor = find(session.render(), 'CustomProviderModal');
  assert.equal(readOnlyEditor.readOnly, true);
  assert.equal(readOnlyEditor.provider.revision, 5);
  readOnlyEditor.onClose();
  find(session.render(), 'ProviderCards').onDelete(a.id);
  const confirmation = find(session.render(), 'ConfirmDialog');
  assert.match(confirmation.description, /已有作品和对话历史将保留/);
  await confirmation.onConfirm();
  assert.equal(changes.at(-1).customProviders.length, 0);
  assert.ok(nodes(await settle(session)).some(node => node.type === 'ApiRecommendationBanner'));
});

for (const blocked of [false, true]) {
  test(blocked ? '顺位触底时只请求目标卡，服务端拒绝后保留全部顺位'
    : '置顶只修改目标卡并使用该卡的修订', async () => {
    const cards = [card('a', { sortOrder: blocked ? -2147483648 : 0, revision: 7 }),
      card('b', { sortOrder: 5, revision: 8 }), card('c', { sortOrder: 9, revision: 9 })];
    const calls = mock(({ url, method, body }) => {
      if (url === '/api/v1/providers') return configuration(cards);
      if (url === '/api/v1/providers/models') return emptyCatalog;
      if (method === 'GET') return { models: [] };
      if (url === '/api/v1/providers/custom/c' && method === 'PATCH') {
        return blocked ? error(400, 'BODY_INVALID') : { ...cards[2], sortOrder: body.sortOrder, revision: 10 };
      }
      return undefined;
    });
    const session = fixture(main, { open: true });
    await find(await settle(session), 'ProviderCards').onPin('c');
    assert.deepEqual(calls.filter(call => call.method !== 'GET').map(call => [call.method, call.url, call.body]), [
      ['PATCH', '/api/v1/providers/custom/c', { sortOrder: cards[0].sortOrder - 1, expectedRevision: 9 }],
    ]);
    const after = find(await settle(session), 'ProviderCards').aggregate.customProviders;
    assert.deepEqual(after, blocked ? cards : [{ ...cards[2], sortOrder: -1, revision: 10 }, ...cards.slice(0, 2)]);
    assert.equal(session.toasts.some(([status]) => status === 'error'), blocked);
  });
}

test('快捷胶囊即时预览最终地址，同一 Anthropic 协议保持认证头并展示准确标签', () => {
  const writes = [];
  const session = fixture(editProvider, { busy: false, onSave: (...args) => writes.push(args) });
  let tree = session.render();
  const keyField = find(tree, 'TextField', node => node.props['aria-label'] === 'API Key');
  assert.ok(keyField['aria-describedby']);
  const storageNote = nodes(tree).find(node => node.type === 'p' && node.props.id === keyField['aria-describedby']);
  assert.equal(text(storageNote), 'API Key 由服务端加密保存，保存后仅显示掩码。');
  assert.deepEqual(nodes(tree).filter(node => node.type === 'Button').map(text), ['自定义', '硅基流动', 'DeepSeek', 'OpenRouter', 'Anthropic']);
  button(tree, 'Anthropic').onClick();
  tree = session.render();
  assert.equal(text(nodes(tree).find(node => node.type === 'output')), 'https://api.anthropic.com/v1/messages');
  assert.deepEqual(nodes(tree).filter(node => node.type === 'Radio').map(node => [node.props['aria-label'], node.props.checked]), [['x-api-key', true], ['Bearer', false]]);
  assert.deepEqual(nodes(tree).filter(node => node.type === 'label').map(text), ['x-api-key', 'Bearer']);
  find(tree, 'Radio', node => node.props.value === 'bearer').onChange();
  button(session.render(), 'Anthropic').onClick();
  tree = session.render();
  assert.equal(find(tree, 'Radio', node => node.props.value === 'bearer').checked, true);
  find(tree, 'TextField', node => node.props['aria-label'] === 'API Key').onChange({ target: { value: 'fixture-masked-on-save' } });
  find(session.render(), 'ConfirmDialog').onConfirm();
  assert.deepEqual(writes[0], [
    { displayName: 'Anthropic', baseUrl: 'https://api.anthropic.com/v1', defaultProtocol: 'anthropic-messages', authMode: 'bearer' },
    'fixture-masked-on-save',
  ]);
  find(session.render(), 'Select').onChange('openai-responses');
  tree = session.render();
  assert.equal(nodes(tree).filter(node => node.type === 'Radio').length, 0);
  assert.equal(text(nodes(tree).find(node => node.type === 'output')), 'https://api.anthropic.com/v1/responses');
});

test('关闭策略后卡片只提供查看和删除，查看内容包含认证配置和脱敏密钥', () => {
  const current = card('kept', { authMode: 'bearer', defaultProtocol: 'anthropic-messages' });
  const session = fixture(strip, { aggregate: configuration([current], false), selectedId: current.id });
  const tree = session.render();
  assert.equal(nodes(tree).filter(node => node.type === 'button' && node.props.role === 'switch').length, 0);
  assert.equal(nodes(tree).filter(node => text(node) === '+ 自定义服务商').length, 0);
  assert.ok(button(tree, '查看'));
  globalThis.document = { body: {} };
  globalThis.window.innerHeight = 800;
  find(tree, 'IconButton').onClick({ currentTarget: { getBoundingClientRect: () => ({ right: 200, bottom: 44 }) } });
  assert.deepEqual(find(session.render(), 'DropdownMenu').items.map(item => item.label), ['删除服务商']);
  const readOnly = fixture(editProvider, { provider: current, readOnly: true }).render();
  assert.equal(find(readOnly, 'ConfirmDialog').showConfirm, false);
  assert.match(text(readOnly), /KEPT接口协议Anthropic MessagesBase URLhttps:\/\/kept\.example\.com\/v1认证方式BearerAPI Key\*{8}/);
});

test('添加模型面板打开无外呼，可显式勾选超过 20 项并保留未成功项', async () => {
  let fetches = 0;
  const imports = [];
  const ids = Array.from({ length: 21 }, (_, index) => `org/model-${index}`);
  const session = fixture(importModels, {
    category: 'chat', models: [], busy: false,
    discovery: { status: 'connected', discoveryAvailable: true, ids, suggestedIds: [ids[0]] },
    onFetch: () => { fetches += 1; },
    onImport: async (...args) => { imports.push(args); return ids.slice(0, 2); },
  });
  assert.equal(fetches, 0);
  button(session.render(), '拉取可导入模型').onClick();
  assert.equal(fetches, 1);
  for (const id of ids) {
    const checkbox = find(session.render(), 'Checkbox', node => node.props['aria-label'] === `选择 ${id}`);
    assert.equal(checkbox.disabled, false);
    checkbox.onChange();
  }
  const tree = session.render();
  assert.equal(button(tree, '导入（21）').disabled, false);
  await find(tree, 'form').onSubmit({ preventDefault() {} });
  assert.deepEqual(imports, [[ids, 'chat']]);
  assert.ok(button(session.render(), '导入（19）'));
});

test('同一模型编辑器展示对话高级能力并发送有变化的字段，自定义停用用自身文案', () => {
  const writes = [];
  const session = fixture(editModel, { model: model('a'), custom: true, onSave: patch => writes.push(patch) });
  let tree = session.render();
  assert.match(text(tree), /高级能力/);
  assert.equal(find(tree, 'TextField', node => node.props.label === '上下文窗口（tokens）').value, '128000');
  assert.equal(find(tree, 'TextField', node => node.props.label === '最大输出（tokens）').value, '8192');
  find(tree, 'Checkbox').onChange();
  tree = session.render();
  find(tree, 'TextField', node => node.props.label === '最大输出（tokens）').onChange({ target: { value: '4096' } });
  find(session.render(), 'ConfirmDialog').onConfirm();
  assert.deepEqual(writes, [{ vision: true, maxOutputTokens: 4096 }]);
  const [stopped] = providerConfig.customModelItems([model('a')], [], card('a', { enabled: false }), true);
  const rendered = fixture(modelCard, { model: stopped, usage: 'chat' }).render();
  assert.match(text(rendered), /此服务商已停用/);
  assert.doesNotMatch(text(rendered), /OneLinkAI/);
});

test('添加服务商仅发送一次创建，返回新卡后选择该卡并读取其已保存模型', async () => {
  const saved = card('new');
  const calls = mock(({ url, method }) => {
    if (url === '/api/v1/providers') return configuration([]);
    if (url === '/api/v1/providers/custom' && method === 'POST') return saved;
    if (url === '/api/v1/providers/custom/new/models') return { models: [] };
    if (url.endsWith('/models')) return emptyCatalog;
    return undefined;
  });
  const notified = [];
  const session = fixture(main, { open: true, onConfigured: value => notified.push(value) });
  find(await settle(session), 'ProviderCards').onAdd();
  await find(session.render(), 'CustomProviderModal').onSave({
    displayName: saved.displayName,
    baseUrl: saved.baseUrl,
    defaultProtocol: saved.defaultProtocol,
    authMode: saved.authMode,
  }, 'fixture-creation-key');
  const next = find(await settle(session), 'ProviderCards');
  assert.equal(next.selectedId, saved.id);
  assert.equal(next.aggregate.customProviders[0].id, saved.id);
  assert.equal(notified.at(-1).customProviders[0].masked, '********');
  assert.deepEqual(calls.filter(call => call.method !== 'GET').map(call => [call.method, call.url]), [['POST', '/api/v1/providers/custom']]);
});

test('重新激活另一卡已保存的个人默认，并采用服务端全站默认', async () => {
  const a = model('a');
  const b = model('b');
  let active = b;
  const calls = mock(({ url, method }) => {
    if (url === '/api/v1/providers') return configuration([card('a'), card('b')]);
    if (url === '/api/v1/providers/models') return {
      ...effective(active), items: [a, b].map(entry => ({ ...entry, name: entry.displayName, runnable: true })),
    };
    if (url === '/api/v1/providers/custom/a/models') return { models: [a] };
    if (url === '/api/v1/providers/custom/a/models/a' && method === 'PATCH') {
      active = a;
      return { model: a, revision: 4 };
    }
    return undefined;
  });
  const session = fixture(main, { open: true });
  const initial = await settle(session);
  const initialCard = find(initial, 'ModelCard');
  assert.equal(initialCard.model.isDefault, true);
  assert.equal(initialCard.defaultEntry.modelRef, b.modelRef);
  const initialMarkup = fixture(modelCard, initialCard).render();
  assert.equal(button(initialMarkup, '设为默认').disabled, false);
  await button(initialMarkup, '设为默认').onClick();
  assert.deepEqual(calls.filter(call => call.method !== 'GET').map(call => call.body), [{ isDefault: true }]);
  const after = await settle(session);
  assert.equal(find(after, 'ModelDefaultStatus').defaults.find(entry => entry.usage === 'chat').modelRef, a.modelRef);
  assert.equal(button(fixture(modelCard, find(after, 'ModelCard')).render(), '个人默认').disabled, true);
});

test('逐个导入中止于实际失败，更新已成功项和卡片修订', async () => {
  let persisted = [];
  const raw = card('a');
  const calls = mock(({ url, method, body }) => {
    if (url === '/api/v1/providers') return configuration([raw]);
    if (url === '/api/v1/providers/models') return emptyCatalog;
    if (url === '/api/v1/providers/custom/a/models' && method === 'GET') return { models: persisted };
    if (url === '/api/v1/providers/custom/a/models' && method === 'POST') {
      if (body.rawModelId === 'duplicate') return error(409, 'PROVIDER_MODEL_ALREADY_EXISTS');
      const item = { ...model('a'), rawModelId: body.rawModelId, isDefault: false };
      persisted = [...persisted, item];
      return { model: item, revision: 4 };
    }
    return undefined;
  });
  const session = fixture(main, { open: true });
  const initial = await settle(session);
  assert.ok(calls.every(call => call.method === 'GET'));
  button(initial, '+ 添加模型').onClick();
  assert.deepEqual(await find(session.render(), 'CustomModelImport').onImport(['first', 'duplicate', 'third'], 'chat'), ['first']);
  assert.deepEqual(calls.filter(call => call.method === 'POST').map(call => call.body), [
    { rawModelId: 'first', usage: 'chat' }, { rawModelId: 'duplicate', usage: 'chat' },
  ]);
  const view = await settle(session);
  assert.equal(find(view, 'ModelCard').model.modelId, 'first');
  assert.equal(find(view, 'ProviderCards').aggregate.customProviders[0].revision, 4);
  assert.equal(find(view, 'ProviderCards').aggregate.customProviders[0].modelCount, 1);
  assert.match(session.toasts.flat().join(' '), /已导入 1 个模型，其余导入未完成.*此服务商已保存当前用途下相同 ID 的模型/);
});

test('切换认证会话之后不采用旧账户聚合回执', async () => {
  const pending = deferred();
  const calls = mock(({ url }) => url === '/api/v1/providers' ? pending.promise : undefined);
  const published = [];
  const session = fixture(main, { open: true, onConfigured: aggregate => published.push(aggregate) });
  session.render();
  request.setAuthSession({ userId: 'next-user', sessionId: 'other-session' });
  pending.resolve(configuration([card('other')]));
  await flush();
  assert.equal(nodes(session.render()).some(node => node.type === 'ProviderCards'), false);
  assert.deepEqual(published, []);
  assert.equal(calls.length, 1);
});

const deleteProviderA = '06df9012-3136-460a-813e-30ceeb45c4ca';
const deleteProviderB = 'f570a093-75a4-48e4-b79c-fcd63b776098';
const deletionCatalogUrl = providerId => `/api/v1/providers/custom/${providerId}/models`;
const deletionModel = (providerId, modelKey, rawModelId, isDefault = true) => ({
  ...model(providerId), modelKey, modelRef: `custom:model:${modelKey}`, rawModelId, displayName: rawModelId, isDefault,
});

test('自定义模型删除需确认，取消保留草稿，204 后回读卡内目录与全站默认', async () => {
  const remove = deletionModel(deleteProviderA, 'd53bd95c-5f09-4e4f-9c4b-379069516ea0', 'vendor/remove');
  const keep = deletionModel(deleteProviderA, '7bbd298b-67ad-45dd-be58-01470541a1a5', 'vendor/platform', false);
  const provider = card(deleteProviderA, { revision: 12, modelCount: 2 });
  const catalogUrl = deletionCatalogUrl(provider.id);
  const deleteUrl = `${catalogUrl}/${remove.modelKey}`;
  const response = deferred();
  let persisted = [remove, keep];
  const calls = mock(({ url, method }) => {
    if (url === '/api/v1/providers') return configuration([provider]);
    if (url === '/api/v1/providers/models') {
      const active = persisted[0];
      return {
        items: persisted.map(item => ({ ...item, name: item.displayName, runnable: true })),
        defaults: [{
          usage: 'chat', modelRef: active.modelRef, source: active.isDefault ? 'user' : 'platform',
          effective: true, platformModelRef: keep.modelRef, personalFallback: null, unavailableReason: null,
        }],
        scenes: {},
      };
    }
    if (url === catalogUrl) return { models: persisted };
    if (url === deleteUrl && method === 'DELETE') {
      return response.promise.then(() => {
        persisted = [keep];
        return new Response(null, { status: 204 });
      });
    }
    return undefined;
  });
  const session = fixture(main, { open: true });
  const initial = await settle(session);
  assert.deepEqual(nodes(initial).filter(node => node.type === 'ModelCard').map(({ props }) => [props.model.modelRef, props.model.isDefault]), [
    [remove.modelRef, true], [keep.modelRef, false],
  ]);
  assert.equal(find(initial, 'ModelDefaultStatus').defaults[0].source, 'user');
  find(initial, 'ModelCard', node => node.props.model.modelRef === remove.modelRef).onEdit();
  const editor = fixture(editModel, find(session.render(), 'ModelEditor'));
  find(editor.render(), 'TextField', node => node.props.label === '名称').onChange({ target: { value: '未保存草稿' } });
  button(editor.render(), '删除此模型').onClick();
  const confirm = () => {
    const dialogs = nodes(editor.render()).filter(node => node.type === 'ConfirmDialog');
    assert.equal(dialogs.length, 1);
    assert.equal(dialogs[0].props.title, '删除此模型？');
    return dialogs[0].props;
  };
  confirm().onCancel();
  assert.equal(calls.some(call => call.method === 'DELETE'), false);
  assert.equal(find(editor.render(), 'TextField', node => node.props.label === '名称').value, '未保存草稿');
  assert.equal(persisted.length, 2);

  button(editor.render(), '删除此模型').onClick();
  const pending = confirm().onConfirm();
  await confirm().onConfirm();
  assert.equal(find(session.render(), 'ModelEditor').busy, true);
  assert.deepEqual(calls.filter(call => call.method === 'DELETE').map(call => [call.url, call.body]), [
    [deleteUrl, null],
  ]);
  response.resolve();
  await pending;
  const after = await settle(session);
  assert.equal(nodes(after).some(node => node.type === 'ModelEditor'), false);
  assert.equal(find(after, 'ModelCard').model.modelRef, keep.modelRef);
  assert.equal(find(after, 'ModelCard').model.isDefault, false);
  assert.deepEqual(find(after, 'ModelDefaultStatus').defaults, [{
    usage: 'chat', modelRef: keep.modelRef, source: 'platform', effective: true,
    platformModelRef: keep.modelRef, personalFallback: null, unavailableReason: null,
  }]);
  assert.deepEqual(calls.slice(calls.findIndex(call => call.method === 'DELETE') + 1).map(call => [call.method, call.url]), [
    ['GET', catalogUrl], ['GET', '/api/v1/providers/models'],
  ]);
  assert.deepEqual(find(after, 'ProviderCards').aggregate.customProviders, [{ ...provider, modelCount: 1 }]);
  assert.deepEqual(session.toasts, [['success', '模型已删除']]);
});

test('删除失败保留当前编辑器和模型，OneLink 编辑器没有删除动作', async () => {
  const original = card(deleteProviderA, { modelCount: 1 });
  const item = deletionModel(original.id, 'acb41db1-43a2-4d9e-ac55-5b269245c30e', 'vendor/failure');
  const catalogUrl = deletionCatalogUrl(original.id);
  const deleteUrl = `${catalogUrl}/${item.modelKey}`;
  const calls = mock(({ url, method }) => {
    if (url === '/api/v1/providers') return configuration([original]);
    if (url === '/api/v1/providers/models') return effective(item);
    if (url === catalogUrl) return { models: [item] };
    if (url === deleteUrl && method === 'DELETE') return error(503, 'PROVIDER_UNAVAILABLE');
    return undefined;
  });
  const session = fixture(main, { open: true });
  find(await settle(session), 'ModelCard').onEdit();
  const props = find(session.render(), 'ModelEditor');
  const legacy = fixture(editModel, { ...props, custom: false });
  assert.equal(nodes(legacy.render()).some(node => text(node) === '删除此模型'), false);
  const editor = fixture(editModel, props);
  button(editor.render(), '删除此模型').onClick();
  await find(editor.render(), 'ConfirmDialog', node => node.props.title === '删除此模型？').onConfirm();
  const after = await settle(session);
  assert.equal(find(after, 'ModelEditor').model.modelRef, item.modelRef);
  assert.equal(find(after, 'ModelCard').model.modelRef, item.modelRef);
  assert.deepEqual(find(after, 'ProviderCards').aggregate.customProviders, [original]);
  assert.equal(calls.filter(call => call.method === 'DELETE').length, 1);
  assert.deepEqual(session.toasts.map(([status]) => status), ['error']);
});

test('等候删除回执期间切卡，成功回执只更新原卡', async () => {
  const a = deletionModel(deleteProviderA, '006cb37f-8935-4e58-8533-b2b65128178f', 'vendor/old');
  const b = deletionModel(deleteProviderB, '78a6cb68-6c41-4dbc-a339-48ac32576a66', 'vendor/current');
  const catalogA = deletionCatalogUrl(a.providerId);
  const catalogB = deletionCatalogUrl(b.providerId);
  const deleteUrl = `${catalogA}/${a.modelKey}`;
  const result = deferred();
  let removed = false;
  const cards = [card(a.providerId, { modelCount: 1 }), card(b.providerId, { modelCount: 1 })];
  const calls = mock(({ url, method }) => {
    if (url === '/api/v1/providers') return configuration(cards);
    if (url === '/api/v1/providers/models') {
      return { ...effective(b), items: (removed ? [b] : [a, b]).map(item => ({ ...item, name: item.displayName, runnable: true })) };
    }
    if (url === catalogA) return { models: removed ? [] : [a] };
    if (url === catalogB) return { models: [b] };
    if (url === deleteUrl && method === 'DELETE') return result.promise.then(response => {
      removed = response.ok;
      return response;
    });
    return undefined;
  });
  const session = fixture(main, { open: true });
  find(await settle(session), 'ModelCard').onEdit();
  const pending = find(session.render(), 'ModelEditor').onDelete();
  find(session.render(), 'ProviderCards').onSelect(b.providerId);
  assert.equal(find(await settle(session), 'ModelCard').model.modelRef, b.modelRef);
  result.resolve(new Response(null, { status: 204 }));
  await pending;
  const updated = await settle(session);
  assert.equal(find(updated, 'ProviderCards').selectedId, b.providerId);
  assert.equal(find(updated, 'ModelCard').model.modelRef, b.modelRef);
  assert.deepEqual(find(updated, 'ProviderCards').aggregate.customProviders.map(card => card.modelCount), [0, 1]);
  assert.deepEqual(calls.filter(call => call.method === 'DELETE').map(call => call.url), [deleteUrl]);
});
