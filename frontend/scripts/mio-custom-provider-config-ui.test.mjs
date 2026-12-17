import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { transformWithOxc } from 'vite';
import { deferred, request } from './lib/mio-contract-harness.mjs';
import { flush } from './lib/workbench-hook-harness.mjs';
import * as api from '../src/api/config.js';
import { API_CONFIG_LAYER } from '../src/components/apiConfig/ApiConfigLayers.js';
import * as providerConfig from '../src/components/apiConfig/CustomProviderConfig.js';
import { getProviderModelMessage, withSmartUpscaleErrorMessage } from '../src/utils/ProviderModelMessages.js';

const element = (type, props, ...children) => ({ type, props, children });
const Fragment = 'fragment';
const shared = { element, Fragment, ...api, ...providerConfig, API_CONFIG_LAYER, getProviderModelMessage };
const stubs = Object.fromEntries([
  'ApiRecommendationBanner', 'Button', 'Checkbox', 'ConfirmDialog', 'CustomModelImport',
  'CustomProviderModal', 'DropdownMenu', 'Ellipsis', 'IconButton', 'ModalCloseButton', 'ModelCard',
  'ModelDefaultStatus', 'ModelEditor', 'ProviderCards', 'ProviderRevisionDialog', 'Radio',
  'RemoteReadStatus', 'Select', 'TextField', 'Toggle',
  'CopyPromptButton', 'DeleteIcon', 'FavoriteIcon', 'LocalImageEditor', 'MediaVideoPlayerBar', 'Tooltip',
].map(name => [name, name]));

async function compile(path, extension = 'jsx') {
  const name = path.split('/').at(-1);
  const source = (await readFile(new URL(`../src/components/${path}.${extension}`, import.meta.url), 'utf8'))
    .replace(/^import[\s\S]*? from ['"][^'"]+['"];\n/gm, '')
    .replace('export default function ', 'function ');
  const { code } = await transformWithOxc(source, `${name}.${extension}`, {
    jsx: { runtime: 'classic', pragma: 'element', pragmaFrag: 'Fragment' },
  });
  return scope => new Function(...Object.keys(scope), `${code}\nreturn ${name};`)(...Object.values(scope));
}
const [main, editProvider, strip, importModels, editModel, modelCard, confirmDialog, revisionDialog, templateSelect, videoTemplateSelect, voiceTemplateSelect, mediaDetail] = await Promise.all([
  'ApiConfigModal', 'CustomProviderModal', 'apiConfig/ProviderCards', 'apiConfig/CustomModelImport',
  'apiConfig/ModelEditor', 'apiConfig/ModelCard', 'ConfirmDialog', 'apiConfig/ProviderRevisionDialog',
  'apiConfig/ImageTemplateSelect', 'apiConfig/VideoTemplateSelect', 'apiConfig/VoiceTemplateSelect', 'MediaDetailModal',
].map(path => compile(path)));
const [customSession, imageTemplateState, videoTemplateState, voiceTemplateState] = await Promise.all([
  compile('apiConfig/useCustomProviderSession', 'js'), compile('apiConfig/useImageTemplates', 'js'),
  compile('apiConfig/useVideoTemplates', 'js'), compile('apiConfig/useVoiceTemplates', 'js'),
]);

function fixture(compileComponent, props, { activeElement, dialogElement } = {}) {
  const state = [];
  const effects = [];
  const toasts = [];
  const portals = [];
  const document = { body: {}, activeElement };
  let cursor = 0;
  const scope = {
    ...shared, ...stubs, ModelDefaultBadge: 'Badge',
    getAuthSessionGeneration: request.getAuthSessionGeneration,
    ImageEditContext: { Provider: 'ImageEditProvider' }, SHOW_MULTI_ANGLE_ENTRIES: false,
    useContext: () => ({ allowed: props.allowedImageEdits }),
    useDramaSnapshotReferences: () => [],
    useModalSize: () => ({ width: 1200, height: 800, scale: 1 }), normalizeImageUrl: value => value,
    showGlobalToast: (...values) => toasts.push(values),
    document,
    createPortal(value, root) {
      portals.push(root);
      return value;
    },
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
  };
  const Component = compileComponent({
    ...scope, ImageTemplateSelect: templateSelect(scope), useCustomProviderSession: customSession(scope),
    useImageTemplates: imageTemplateState(scope), useVideoTemplates: videoTemplateState(scope),
    VideoTemplateSelect: videoTemplateSelect(scope),
    useVoiceTemplates: voiceTemplateState(scope), VoiceTemplateSelect: voiceTemplateSelect(scope),
  });
  const expand = (node) => {
    if (Array.isArray(node)) return node.map(expand);
    if (!node || typeof node !== 'object') return node;
    if (typeof node.type === 'function') return expand(node.type({ ...node.props, children: node.children }));
    if (dialogElement && node.props?.['aria-label'] === '配置 API Key') node.props.ref.current = dialogElement;
    return { ...node, children: expand(node.children) };
  };
  return {
    render() {
      cursor = 0;
      portals.length = 0;
      const tree = expand(Component(props));
      while (effects.length) effects.shift()();
      return tree;
    },
    unmount() { state.forEach(slot => slot?.cleanup?.()); },
    portals,
    document,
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

test('自定义停用模型不接入 OneLink 卡片删除，仍通过编辑器删除', () => {
  let edits = 0;
  const item = { ...model('custom'), providerKind: 'custom', name: '自定义模型', description: null, enabled: false };
  const session = fixture(modelCard, { model: item, usage: 'chat', onEdit() { edits += 1; } });
  const tree = session.render();
  assert.deepEqual(nodes(tree).filter(node => node.type === 'Button').map(text), ['个人默认', '启用', '编辑展示信息']);
  button(tree, '编辑展示信息').onClick();
  assert.equal(edits, 1);
});
const templatesUrl = '/api/v1/providers/custom/image-templates';
const imageTemplates = [
  { name: '服务端 OpenAI 图片', driver: 'openai-images', operation: 'image.generate', submitPath: '/service-only' },
  { name: '服务端方舟图片', driver: 'volcengine-ark-images', operation: 'image.generate' },
  { name: '服务端 Vidu 图片', driver: 'vidu-images', operation: 'image.generate' },
  { name: '服务端 Kling 图片', driver: 'kling-images', operation: 'image.generate' },
  { name: '服务端 Kling 扩图', driver: 'kling-images', operation: 'image.outpaint' },
];
const voiceTemplatesUrl = '/api/v1/providers/custom/voice-templates';
const voiceTemplates = [{ name: '服务端语音协议', driver: 'server-voice-driver', operation: 'audio.tts', submitPath: '/not-a-client-field' }];
const videoTemplatesUrl = '/api/v1/providers/custom/video-templates';
const videoTemplates = [
  { name: '服务端方舟视频', driver: 'volcengine-ark-videos', operation: 'video.generate', submitPath: '/contents/generations/tasks' },
  { name: '服务端 Kling 标准', driver: 'kling-videos', operation: 'video.generate', submitPath: '/videos/text2video' },
  { name: '服务端 Kling Omni', driver: 'kling-videos', operation: 'video.generate', submitPath: '/videos/omni-video' },
  { name: '服务端 Vidu 视频', driver: 'vidu-videos', operation: 'video.generate', submitPath: '/text2video' },
  { name: '服务端 Veo 视频', driver: 'veo-videos', operation: 'video.generate', submitPath: '/models/{model}:predictLongRunning' },
].map(template => ({ ...template, paramSpec: { serverOnly: true }, queryPathTemplate: '/tasks/{id}', requestDefaults: {}, outputSpec: {} }));
const error = (status, code) => Response.json({ error: { code, message: code, requestId: 'fixture' } }, { status });
const loopbackDisabledMessage = '当前未开启本地回环地址支持';
const loopbackFieldError = loopbackDisabledMessage + '，请输入公网 HTTP/HTTPS 地址';
const credentialRequired = '服务地址的协议、主机或端口已变更，请重新输入 API Key';
const baseUrlInvalidMessage = 'Base URL 须为合法的公网 HTTP/HTTPS 地址（未开启本地地址时不支持 127.0.0.1）';
const insecureConnectionWarning = 'HTTP 连接未加密，公网场景建议优先使用 HTTPS';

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

test('导流入口初选未配置的 OneLink 卡，配置根节点聚焦并隔离编辑器快捷键', async () => {
  const calls = mock(({ url }) => {
    if (url === '/api/v1/providers') return configuration([card('a')]);
    if (url === '/api/v1/providers/onelink/models' || url === '/api/v1/providers/models') return emptyCatalog;
    return undefined;
  });
  let configFocused = 0;
  let editorFocused = 0;
  let closes = 0;
  let stopped = 0;
  const session = fixture(main, { open: true, initialProviderId: 'onelink', onClose: () => { closes += 1; } }, {
    activeElement: { isConnected: true, focus() { editorFocused += 1; } },
    dialogElement: { focus() { configFocused += 1; } },
  });
  const tree = await settle(session);
  const props = find(tree, 'ProviderCards');
  assert.equal(props.selectedId, 'onelink');
  assert.ok(find(tree, 'TextField', node => node.props.placeholder === '输入 OneLinkAI API Key'));
  assert.ok(calls.some(({ url }) => url === '/api/v1/providers/onelink/models'));
  assert.ok(calls.every(({ url }) => url !== '/api/v1/providers/custom/a/models'));
  assert.deepEqual(session.portals, [session.document.body]);
  assert.equal(configFocused, 1);
  tree.props.onKeyDown({ key: 'f', metaKey: true, stopPropagation() { stopped += 1; } });
  find(tree, 'div', node => node.props['aria-label'] === '配置 API Key').onKeyDown({ key: 'Escape' });
  session.unmount();
  assert.deepEqual([stopped, closes, editorFocused], [1, 1, 1]);
});

test('配置与密钥一次提交，失败保留草稿和原卡版本，成功后关闭策略仍可查看和删除', async () => {
  const a = card('a', { modelCount: 1 });
  const fields = {
    displayName: '已更名', baseUrl: 'https://next.example.com/v2',
    defaultProtocol: 'anthropic-messages', authMode: 'x-api-key',
  };
  const credential = '/api/v1/providers/custom/a/credential';
  let put = 0;
  const calls = mock(({ url, method }) => {
    if (url === '/api/v1/providers' && method === 'GET') {
      return { ...configuration([a]), customProvidersAllowLoopback: true };
    }
    if (url === '/api/v1/providers/models') return effective(model('a'));
    if (url === '/api/v1/providers/custom/a/models') return { models: [model('a')] };
    if (url === '/api/v1/providers/onelink/models') return emptyCatalog;
    if (url === credential && method === 'PUT') {
      put += 1;
      return put === 1 ? error(400, 'PROVIDER_KEY_INVALID') : { ...a, ...fields, revision: 4 };
    }
    if (url.endsWith('/test') && method === 'POST') return error(403, 'CUSTOM_PROVIDER_DISABLED');
    if (url === '/api/v1/providers/custom/a' && method === 'DELETE') return new Response(null, { status: 204 });
    return undefined;
  });
  const changes = [];
  const session = fixture(main, { open: true, onConfigured: aggregate => changes.push(aggregate) });
  const tree = await settle(session);
  find(tree, 'ProviderCards').onEdit(a.id);
  const props = find(session.render(), 'CustomProviderModal');
  const editor = fixture(editProvider, props);
  const field = label => find(editor.render(), 'TextField', node => node.props['aria-label'] === label);
  const writes = () => calls.filter(call => call.method !== 'GET').map(({ method, url, body }) => [method, url, body]);
  field('服务商名称').onChange({ target: { value: fields.displayName } });
  field('Base URL').onChange({ target: { value: fields.baseUrl } });
  find(editor.render(), 'Select').onChange(fields.defaultProtocol);
  field('API Key').onChange({ target: { value: 'fixture-key' } });
  await find(editor.render(), 'ConfirmDialog').onConfirm();
  const failed = ['PUT', credential, { ...fields, apiKey: 'fixture-key', expectedRevision: 3 }];
  assert.deepEqual(writes(), [failed]);
  Object.assign(props, find(await settle(session), 'CustomProviderModal'));
  assert.deepEqual(props.provider, a);
  assert.equal(changes.length, 1);
  assert.equal(field('服务商名称').value, fields.displayName);
  assert.equal(field('Base URL').value, fields.baseUrl);
  assert.deepEqual(session.toasts, [['error', 'API Key 格式无效']]);
  field('API Key').onChange({ target: { value: '  fixture-new  ' } });
  await find(editor.render(), 'ConfirmDialog').onConfirm();
  const afterEdit = await settle(session);
  assert.deepEqual(writes(), [failed, ['PUT', credential, { ...fields, apiKey: 'fixture-new', expectedRevision: 3 }]]);
  assert.equal(changes.length, 2);
  assert.deepEqual(changes.at(-1).customProviders, [{ ...a, ...fields, revision: 4 }]);
  assert.deepEqual(session.toasts.at(-1), ['success', '服务商配置已保存']);
  assert.equal(nodes(afterEdit).some(node => node.type === 'CustomProviderModal'), false);
  await find(afterEdit, 'ProviderCards').onTest(a.id);
  const readonly = await settle(session);
  const cards = find(readonly, 'ProviderCards');
  assert.equal(cards.aggregate.customProvidersEnabled, false);
  assert.equal(cards.aggregate.customProvidersAllowLoopback, false);
  const readOnlyModel = find(readonly, 'ModelCard');
  assert.equal(readOnlyModel.readOnly, true);
  assert.equal(nodes(fixture(modelCard, readOnlyModel).render()).some(node => text(node) === '编辑展示信息'), false);
  assert.equal(nodes(readonly).some(node => node.type === 'ModelEditor' || text(node) === '+ 添加模型'), false);
  cards.onEdit(a.id);
  const readOnlyEditor = find(session.render(), 'CustomProviderModal');
  assert.equal(readOnlyEditor.readOnly, true);
  assert.equal(readOnlyEditor.provider.revision, 4);
  readOnlyEditor.onClose();
  find(session.render(), 'ProviderCards').onDelete(a.id);
  const confirmation = find(session.render(), 'ConfirmDialog');
  assert.match(confirmation.description, /已有作品和对话历史将保留/);
  await confirmation.onConfirm();
  assert.equal(changes.at(-1).customProviders.length, 0);
  assert.ok(nodes(await settle(session)).some(node => node.type === 'ApiRecommendationBanner'));
});

test('跨协议、主机或有效端口时立即提示重填密钥，同源路径变更只发送 PATCH', async () => {
  const original = card('a');
  const sameOrigin = 'https://A.Example.com:443/v2';
  const calls = mock(({ url, method }) => {
    if (url === '/api/v1/providers') return configuration([original]);
    if (url === '/api/v1/providers/models') return emptyCatalog;
    if (url === '/api/v1/providers/custom/a/models') return { models: [] };
    if (url === '/api/v1/providers/custom/a' && method === 'PATCH') {
      return { ...original, baseUrl: 'https://a.example.com/v2', revision: 4 };
    }
    return undefined;
  });
  const session = fixture(main, { open: true });
  find(await settle(session), 'ProviderCards').onEdit(original.id);
  const editor = fixture(editProvider, find(session.render(), 'CustomProviderModal'));
  const field = label => find(editor.render(), 'TextField', node => node.props['aria-label'] === label);
  field('API Key').onChange({ target: { value: '   ' } });
  for (const baseUrl of ['http://a.example.com/v1', 'https://b.example.com/v1', 'https://a.example.com:444/v1']) {
    field('Base URL').onChange({ target: { value: baseUrl } });
    assert.equal(field('API Key').error, true);
    assert.equal(field('API Key').errorMsg, credentialRequired);
    assert.equal(field('API Key').placeholder, '输入 API Key');
    assert.equal(find(editor.render(), 'ConfirmDialog').confirmDisabled, true);
  }
  assert.ok(calls.every(call => call.method === 'GET'));
  field('Base URL').onChange({ target: { value: sameOrigin } });
  assert.equal(field('API Key').error, false);
  assert.equal(field('API Key').placeholder, '留空保留当前 Key');
  const dialog = find(editor.render(), 'ConfirmDialog');
  assert.equal(dialog.confirmDisabled, false);
  await dialog.onConfirm();
  assert.equal(find(await settle(session), 'ProviderCards').aggregate.customProviders[0].revision, 4);
  assert.deepEqual(calls.filter(call => call.method !== 'GET').map(({ method, url, body }) => [method, url, body]), [
    ['PATCH', '/api/v1/providers/custom/a', { baseUrl: sameOrigin, expectedRevision: 3 }],
  ]);
});

test('服务端拒绝未带密钥的跨源 PATCH 时反馈中文，保留原卡且不自动补写', async () => {
  const original = card('a');
  const calls = mock(({ url, method }) => {
    if (url === '/api/v1/providers') return configuration([original]);
    if (url === '/api/v1/providers/models') return emptyCatalog;
    if (url === '/api/v1/providers/custom/a/models') return { models: [] };
    if (url === '/api/v1/providers/custom/a' && method === 'PATCH') return error(400, 'PROVIDER_CREDENTIAL_REQUIRED');
    return undefined;
  });
  const session = fixture(main, { open: true });
  find(await settle(session), 'ProviderCards').onEdit(original.id);
  const baseUrl = 'https://other.example.com/v1';
  await find(session.render(), 'CustomProviderModal').onSave({ baseUrl }, '');
  assert.deepEqual(find(await settle(session), 'CustomProviderModal').provider, original);
  assert.deepEqual(session.toasts, [['error', credentialRequired]]);
  assert.deepEqual(calls.filter(call => call.method !== 'GET').map(call => [call.method, call.body]), [
    ['PATCH', { baseUrl, expectedRevision: 3 }],
  ]);
});

for (const moved of [false, true]) {
  test(moved ? '换密钥冲突后原卡已跨源，继续编辑显示新地址且清空旧 Key' : '换密钥冲突后原卡仍同源，继续编辑保留草稿且不重发', async () => {
    const a = card('a');
    const b = card('b');
    const updated = { ...b, revision: 4, baseUrl: moved ? 'https://other.example.com/v1' : b.baseUrl };
    const calls = mock(({ url, method }) => {
      if (url === '/api/v1/providers') return configuration([a, b]);
      if (url === '/api/v1/providers/models') return emptyCatalog;
      if (url === '/api/v1/providers/custom/a/models') return { models: [] };
      if (url === '/api/v1/providers/custom/b/credential' && method === 'PUT') return error(409, 'PROVIDER_REVISION_CONFLICT');
      if (url === '/api/v1/providers/custom' && method === 'GET') return { providers: [a, updated] };
      return undefined;
    });
    const session = fixture(main, { open: true });
    find(await settle(session), 'ProviderCards').onEdit(b.id);
    const props = find(session.render(), 'CustomProviderModal');
    const editor = fixture(editProvider, props);
    find(editor.render(), 'TextField', node => node.props.label === 'API Key').onChange({ target: { value: 'fixture-b' } });
    await find(editor.render(), 'ConfirmDialog').onConfirm();
    const conflict = await settle(session);
    assert.deepEqual(find(conflict, 'ProviderCards').aggregate.customProviders, [a, b]);
    const dialog = fixture(revisionDialog, find(conflict, 'ProviderRevisionDialog'));
    find(dialog.render(), 'ConfirmDialog').onConfirm();
    const resumed = await settle(session);
    assert.equal(find(resumed, 'ProviderCards').selectedId, a.id);
    assert.deepEqual(find(resumed, 'ProviderCards').aggregate.customProviders, [a, updated]);
    const next = find(resumed, 'CustomProviderModal');
    assert.equal(next.key !== props.key, moved);
    const form = next.key === props.key ? editor : fixture(editProvider, next);
    Object.assign(props, next);
    assert.equal(find(form.render(), 'TextField', node => node.props.label === 'Base URL').value, updated.baseUrl);
    assert.equal(find(form.render(), 'TextField', node => node.props.label === 'API Key').value, moved ? '' : 'fixture-b');
    assert.deepEqual(calls.filter(call => call.method !== 'GET').map(({ method, url, body }) => [method, url, body]), [
      ['PUT', '/api/v1/providers/custom/b/credential', { apiKey: 'fixture-b', expectedRevision: 3 }],
    ]);
    assert.equal(calls.filter(call => call.url === '/api/v1/providers/custom').length, 1);
    assert.deepEqual(session.toasts, []);
  });
}

test('保存遇到回环权限或地址拒绝时保留编辑草稿，修正后可再次提交', async () => {
  const original = card('a', { baseUrl: 'http://127.0.0.2:11434/v1' });
  const localDraft = 'http://127.0.0.2:11434/v2';
  const rejectedDraft = 'http://192.168.1.1/v1';
  const publicDraft = 'http://relay.example.com/v1';
  const displayName = '保留的草稿名称';
  const calls = mock(({ url, method, body }) => {
    if (url === '/api/v1/providers') return { ...configuration([original]), customProvidersAllowLoopback: true };
    if (url === '/api/v1/providers/models') return emptyCatalog;
    if (url === '/api/v1/providers/custom/a/models') return { models: [] };
    if (url === '/api/v1/providers/custom/a' && method === 'PATCH') return error(403, 'CUSTOM_PROVIDER_LOOPBACK_DISABLED');
    if (url === '/api/v1/providers/custom/a/credential' && method === 'PUT') {
      if (body.baseUrl === rejectedDraft) return error(400, 'PROVIDER_BASE_URL_INVALID');
      return { ...original, displayName, baseUrl: publicDraft, revision: 4 };
    }
    return undefined;
  });
  const session = fixture(main, { open: true });
  find(await settle(session), 'ProviderCards').onEdit(original.id);
  const editorProps = find(session.render(), 'CustomProviderModal');
  assert.equal(editorProps.allowLoopback, true);
  const editor = fixture(editProvider, editorProps);
  const baseField = () => find(editor.render(), 'TextField', node => node.props['aria-label'] === 'Base URL');
  const nameField = () => find(editor.render(), 'TextField', node => node.props['aria-label'] === '服务商名称');
  const dialog = () => find(editor.render(), 'ConfirmDialog');
  baseField().onChange({ target: { value: localDraft } });
  nameField().onChange({ target: { value: displayName } });
  assert.equal(dialog().confirmDisabled, false);
  assert.equal(text(nodes(editor.render()).find(node => node.type === 'output')), '对话请求示例 ' + localDraft + '/chat/completions');
  dialog().onConfirm();

  const rejected = await settle(session);
  assert.deepEqual(session.toasts.at(-1), ['error', loopbackDisabledMessage]);
  assert.equal(find(rejected, 'ProviderCards').aggregate.customProvidersAllowLoopback, false);
  Object.assign(editorProps, find(rejected, 'CustomProviderModal'));
  assert.equal(editorProps.allowLoopback, false);
  assert.equal(baseField().value, localDraft);
  assert.equal(nameField().value, displayName);
  assert.equal(baseField().error, true);
  assert.equal(baseField().errorMsg, loopbackFieldError);
  assert.equal(dialog().confirmDisabled, true);
  assert.equal(nodes(editor.render()).some(node => node.type === 'output'), false);
  assert.equal(calls.filter(call => call.method === 'PATCH').length, 1);

  baseField().onChange({ target: { value: rejectedDraft } });
  assert.equal(dialog().confirmDisabled, true);
  const apiKey = 'fixture-new-key';
  find(editor.render(), 'TextField', node => node.props.label === 'API Key').onChange({ target: { value: apiKey } });
  assert.equal(dialog().confirmDisabled, false);
  dialog().onConfirm();
  Object.assign(editorProps, find(await settle(session), 'CustomProviderModal'));
  assert.deepEqual(session.toasts.at(-1), ['error', baseUrlInvalidMessage]);
  assert.equal(baseField().value, rejectedDraft);
  assert.equal(nameField().value, displayName);
  assert.equal(calls.filter(call => call.method === 'PUT').length, 1);

  baseField().onChange({ target: { value: publicDraft } });
  assert.equal(dialog().confirmDisabled, false);
  dialog().onConfirm();
  assert.equal(nodes(await settle(session)).some(node => node.type === 'CustomProviderModal'), false);
  assert.deepEqual(calls.filter(call => call.method !== 'GET').map(call => [call.method, call.body]), [
    ['PATCH', { displayName, baseUrl: localDraft, expectedRevision: 3 }],
    ['PUT', { displayName, baseUrl: rejectedDraft, apiKey, expectedRevision: 3 }],
    ['PUT', { displayName, baseUrl: publicDraft, apiKey, expectedRevision: 3 }],
  ]);
});

test('测试连接用共享字典反馈回环和 URL 决策', async () => {
  const provider = card('a');
  let rejectedCode = 'CUSTOM_PROVIDER_LOOPBACK_DISABLED';
  const calls = mock(({ url }) => {
    if (url === '/api/v1/providers') return { ...configuration([provider]), customProvidersAllowLoopback: true };
    if (url === '/api/v1/providers/models') return emptyCatalog;
    if (url === '/api/v1/providers/custom/a/models') return { models: [] };
    if (url === '/api/v1/providers/custom/a/test') {
      return error(rejectedCode === 'CUSTOM_PROVIDER_LOOPBACK_DISABLED' ? 403 : 400, rejectedCode);
    }
    return undefined;
  });
  const session = fixture(main, { open: true });
  await find(await settle(session), 'ProviderCards').onTest(provider.id);
  assert.deepEqual(session.toasts.at(-1), ['error', loopbackDisabledMessage]);
  assert.equal(find(await settle(session), 'ProviderCards').aggregate.customProvidersAllowLoopback, false);

  rejectedCode = 'PROVIDER_BASE_URL_INVALID';
  await find(session.render(), 'ProviderCards').onTest(provider.id);
  assert.deepEqual(session.toasts.at(-1), ['error', baseUrlInvalidMessage]);
  assert.deepEqual(calls.filter(call => call.method !== 'GET').map(call => [call.method, call.url]), [
    ['POST', '/api/v1/providers/custom/a/test'], ['POST', '/api/v1/providers/custom/a/test'],
  ]);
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

test('自定义供应商地址去掉首尾空白，校验 URL 格式和回环权限', () => {
  const check = (url, allowLoopback) => providerConfig.providerEndpoint(url, 'openai-chat', allowLoopback);
  const publicUrls = [
    ['  HTTP://relay.example.com/v1//  ', 'http://relay.example.com/v1'],
    ['http://8.8.4.4:8080', 'http://8.8.4.4:8080'],
    ['https://Relay.Example.com/a@b', 'https://relay.example.com/a@b'],
    ['https://[2606:4700::1111]:8443/v1', 'https://[2606:4700::1111]:8443/v1'],
  ];
  for (const [input, canonical] of publicUrls) {
    assert.deepEqual(check(input), { endpoint: canonical + '/chat/completions', error: '' }, input);
  }

  const loopbackUrls = [
    ['http://LOCALHOST:11434/v1', 'http://localhost:11434/v1'],
    ['http://127.0.0.1', 'http://127.0.0.1'],
    ['https://[::1]:8080', 'https://[::1]:8080'],
  ];
  for (const [input, canonical] of loopbackUrls) {
    assert.deepEqual(check(input, false), { endpoint: '', error: loopbackFieldError }, input);
    assert.deepEqual(check(input, true), { endpoint: canonical + '/chat/completions', error: '' }, input);
  }

  for (const input of [
    'ftp://relay.example.com', 'relay.example.com', 'http:////relay.example.com', 'http://::1', 'http://',
    'http://relay.example.com:65536', 'http://@relay.example.com', 'https://user:secret@relay.example.com',
    'https://relay.example.com/v1?', 'https://relay.example.com#', 'https://relay.example.com?v=1',
    'https://rel\tay.example.com',
    'https://relay.example.com/a\u0085b', 'https://relay.example.com\\v1', 'https://relay.example.com/a b',
    'https://relay.example.com/' + 'a'.repeat(2048), 'https://relay.example.com/' + '验'.repeat(230),
  ]) {
    const result = check(input, true);
    assert.equal(result.endpoint, '', input.slice(0, 100));
    assert.match(result.error, /HTTP\/HTTPS 地址/, input.slice(0, 100));
  }
});

test('手动填写服务商后预览对话请求示例，认证方式按协议展示并保留合法选择', () => {
  const writes = [];
  const session = fixture(editProvider, { busy: false, onSave: (...args) => writes.push(args) });
  let tree = session.render();
  const keyField = find(tree, 'TextField', node => node.props['aria-label'] === 'API Key');
  assert.ok(keyField['aria-describedby']);
  const storageNote = nodes(tree).find(node => node.type === 'p' && node.props.id === keyField['aria-describedby']);
  assert.equal(text(storageNote), 'API Key 由服务端加密保存，保存后仅显示掩码。');
  assert.deepEqual(nodes(tree).filter(node => node.type === 'TextField').map(node => node.props.value), ['', '', '']);
  assert.equal(find(tree, 'Select').value, '');
  assert.equal(find(tree, 'Select').displayValue, '请选择协议');
  assert.equal(nodes(tree).some(node => node.type === 'Button' || node.type === 'output'), false);
  assert.deepEqual(nodes(tree).filter(node => node.type === 'Radio').map(node => [node.props['aria-label'], node.props.checked]), [['Bearer', true], ['Token', false]]);
  assert.doesNotMatch(text(tree), /HTTP 连接未加密/);
  assert.equal(find(tree, 'ConfirmDialog').confirmDisabled, true);

  find(tree, 'TextField', node => node.props['aria-label'] === '服务商名称').onChange({ target: { value: '手动服务商' } });
  find(tree, 'TextField', node => node.props['aria-label'] === 'Base URL').onChange({ target: { value: '  https://gateway.example.com/api/v1  ' } });
  keyField.onChange({ target: { value: 'fixture-masked-on-save' } });
  tree = session.render();
  assert.equal(find(tree, 'TextField', node => node.props['aria-label'] === 'Base URL').error, false);
  assert.equal(nodes(tree).some(node => node.type === 'output'), false);
  assert.equal(find(tree, 'ConfirmDialog').confirmDisabled, true);
  find(tree, 'Select').onChange('openai-chat');
  tree = session.render();
  assert.equal(find(tree, 'output')['aria-label'], '对话请求示例');
  assert.equal(text(nodes(tree).find(node => node.type === 'output')), '对话请求示例 https://gateway.example.com/api/v1/chat/completions');
  assert.equal(find(tree, 'ConfirmDialog').confirmDisabled, false);
  keyField.onChange({ target: { value: '' } });
  find(tree, 'Select').onChange('anthropic-messages');
  tree = session.render();
  assert.equal(text(nodes(tree).find(node => node.type === 'output')), '对话请求示例 https://gateway.example.com/api/v1/messages');
  assert.deepEqual(nodes(tree).filter(node => node.type === 'Radio').map(node => [node.props['aria-label'], node.props.checked]), [['x-api-key', true], ['Bearer', false]]);
  assert.deepEqual(nodes(tree).filter(node => node.type === 'label').map(text), ['x-api-key', 'Bearer']);
  find(tree, 'Radio', node => node.props.value === 'bearer').onChange();
  find(session.render(), 'Select').onChange('anthropic-messages');
  tree = session.render();
  assert.equal(find(tree, 'Radio', node => node.props.value === 'bearer').checked, true);
  assert.equal(find(tree, 'ConfirmDialog').confirmDisabled, true);
  find(tree, 'TextField', node => node.props['aria-label'] === 'API Key').onChange({ target: { value: 'fixture-masked-on-save' } });
  assert.equal(find(session.render(), 'ConfirmDialog').confirmDisabled, false);
  find(session.render(), 'ConfirmDialog').onConfirm();
  assert.deepEqual(writes[0], [
    { displayName: '手动服务商', baseUrl: 'https://gateway.example.com/api/v1', defaultProtocol: 'anthropic-messages', authMode: 'bearer' },
    'fixture-masked-on-save',
  ]);
  find(session.render(), 'Select').onChange('openai-responses');
  tree = session.render();
  assert.deepEqual(nodes(tree).filter(node => node.type === 'Radio').map(node => [node.props['aria-label'], node.props.checked]), [['Bearer', true], ['Token', false]]);
  assert.equal(text(nodes(tree).find(node => node.type === 'output')), '对话请求示例 https://gateway.example.com/api/v1/responses');
  assert.doesNotMatch(text(tree), /HTTP 连接未加密/);

  const baseField = find(tree, 'TextField', node => node.props['aria-label'] === 'Base URL');
  baseField.onChange({ target: { value: '  http://gateway.example.com/api/v1/  ' } });
  tree = session.render();
  const previewGroup = nodes(tree).find(node => node.children.some(child => child?.type === 'output'));
  assert.deepEqual(previewGroup.children.slice(1).map(node => [node.type, text(node)]), [
    ['output', '对话请求示例 http://gateway.example.com/api/v1/responses'],
    ['p', insecureConnectionWarning],
  ]);
  const httpDialog = find(tree, 'ConfirmDialog');
  assert.equal(httpDialog.confirmDisabled, false);
  httpDialog.onConfirm();
  assert.deepEqual(writes[1], [
    { displayName: '手动服务商', baseUrl: 'http://gateway.example.com/api/v1/', defaultProtocol: 'openai-responses', authMode: 'bearer' },
    'fixture-masked-on-save',
  ]);

  baseField.onChange({ target: { value: 'http://localhost:11434/v1' } });
  tree = session.render();
  assert.equal(find(tree, 'TextField', node => node.props['aria-label'] === 'Base URL').errorMsg, loopbackFieldError);
  assert.equal(find(tree, 'ConfirmDialog').confirmDisabled, true);
  assert.equal(nodes(tree).some(node => node.type === 'output'), false);
  assert.doesNotMatch(text(tree), /HTTP 连接未加密/);
});

test('Token 在非 Anthropic 协议间保留，切入 Anthropic 维持默认，编辑与只读正确回显', () => {
  const session = fixture(editProvider, { busy: false });
  const chooseProtocol = value => find(session.render(), 'Select').onChange(value);
  const selected = () => nodes(session.render()).find(node => node.type === 'Radio' && node.props.checked).props.value;
  assert.equal(selected(), 'bearer');
  chooseProtocol('anthropic-messages');
  assert.equal(selected(), 'x-api-key');
  chooseProtocol('openai-chat');
  assert.equal(selected(), 'bearer');
  find(session.render(), 'Radio', node => node.props.value === 'token').onChange();
  chooseProtocol('openai-responses');
  assert.equal(selected(), 'token');
  chooseProtocol('openai-chat');
  assert.equal(selected(), 'token');
  chooseProtocol('anthropic-messages');
  assert.equal(selected(), 'x-api-key');
  find(session.render(), 'Radio', node => node.props.value === 'bearer').onChange();
  chooseProtocol('anthropic-messages');
  assert.equal(selected(), 'bearer');
  chooseProtocol('openai-chat');
  assert.equal(selected(), 'bearer');
  chooseProtocol('anthropic-messages');
  assert.equal(selected(), 'x-api-key');

  const saved = card('a', { authMode: 'token' });
  const writes = [];
  const editor = fixture(editProvider, { provider: saved, onSave: (...values) => writes.push(values) });
  assert.equal(find(editor.render(), 'Radio', node => node.props.value === 'token').checked, true);
  find(editor.render(), 'TextField', node => node.props['aria-label'] === '服务商名称').onChange({ target: { value: 'Token 服务商' } });
  find(editor.render(), 'ConfirmDialog').onConfirm();
  assert.deepEqual(writes, [[{ displayName: 'Token 服务商' }, '']]);
  const readonly = fixture(editProvider, { provider: saved, readOnly: true }).render();
  assert.equal(nodes(readonly).some(node => node.type === 'dd' && text(node) === 'Token'), true);
  assert.equal(nodes(readonly).some(node => node.type === 'Radio'), false);
});

test('回环关闭时已存回环卡可只改名称并保留 API Key，仍可停用和删除', async () => {
  const provider = card('saved', { baseUrl: 'http://localhost:11434/v1', defaultProtocol: 'openai-responses' });
  const renamed = { ...provider, displayName: '已更名', revision: 4 };
  const path = '/api/v1/providers/custom/saved';
  const calls = mock(({ url, method, body }) => {
    if (url === '/api/v1/providers') return { ...configuration([provider]), customProvidersAllowLoopback: false };
    if (url === '/api/v1/providers/models' || url === '/api/v1/providers/onelink/models') return emptyCatalog;
    if (url === `${path}/models`) return { models: [] };
    if (url === path && method === 'PATCH') return body.enabled === false ? { ...renamed, enabled: false, revision: 5 } : renamed;
    if (url === path && method === 'DELETE') return new Response(null, { status: 204 });
    return undefined;
  });
  const owner = fixture(main, { open: true });
  find(await settle(owner), 'ProviderCards').onEdit(provider.id);
  const session = fixture(editProvider, find(owner.render(), 'CustomProviderModal'));
  const tree = session.render();
  const keyField = find(tree, 'TextField', node => node.props['aria-label'] === 'API Key');
  assert.equal(keyField.value, '');
  assert.equal(keyField.placeholder, '留空保留当前 Key');
  assert.equal(find(tree, 'Select').value, 'openai-responses');
  assert.equal(find(tree, 'ConfirmDialog').confirmDisabled, false);
  const baseField = find(tree, 'TextField', node => node.props['aria-label'] === 'Base URL');
  assert.equal(baseField.error, false);
  baseField.onChange({ target: { value: 'http://127.0.0.1:11434/v1' } });
  assert.equal(find(session.render(), 'ConfirmDialog').confirmDisabled, true);
  baseField.onChange({ target: { value: '  ' + provider.baseUrl + '  ' } });
  find(tree, 'TextField', node => node.props['aria-label'] === '服务商名称').onChange({ target: { value: '已更名' } });
  const renameDialog = find(session.render(), 'ConfirmDialog');
  assert.equal(renameDialog.confirmDisabled, false);
  await renameDialog.onConfirm();
  const cards = find(await settle(owner), 'ProviderCards');
  assert.deepEqual(cards.aggregate.customProviders, [renamed]);
  await cards.onToggle(provider.id);
  const disabled = find(await settle(owner), 'ProviderCards');
  assert.equal(disabled.aggregate.customProviders[0].enabled, false);
  disabled.onDelete(provider.id);
  await find(owner.render(), 'ConfirmDialog').onConfirm();
  assert.deepEqual(find(await settle(owner), 'ProviderCards').aggregate.customProviders, []);
  assert.deepEqual(calls.filter(call => call.method !== 'GET').map(({ method, url, body }) => [method, url, body]), [
    ['PATCH', path, { displayName: '已更名', expectedRevision: 3 }],
    ['PATCH', path, { enabled: false, expectedRevision: 4 }],
    ['DELETE', path, null],
  ]);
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

test('添加模型弹窗显式拉取，部分或全部失败保留待导入项，重试成功后关闭', async () => {
  let fetches = 0;
  let closes = 0;
  const imports = [];
  const ids = Array.from({ length: 21 }, (_, index) => `org/model-${index}`);
  const manual = 'vendor/manual';
  const session = fixture(importModels, {
    category: 'chat', models: [], busy: false,
    discovery: { status: 'connected', discoveryAvailable: true, ids, suggestedIds: [ids[0]] },
    onFetch: () => { fetches += 1; },
    onClose: () => { closes += 1; },
    onImport: async (candidates, usage) => {
      imports.push([candidates, usage]);
      if (imports.length === 1) return ids.slice(0, 2);
      if (imports.length === 2) return [];
      return candidates;
    },
  });
  const initial = session.render();
  assert.equal(fetches, 0);
  const dialog = () => find(session.render(), 'ConfirmDialog');
  const confirm = dialog();
  assert.deepEqual(
    [confirm.title, confirm.width, confirm.zIndex, confirm.manageFocus, confirm.busy, confirm.confirmVariant,
      confirm.confirmText, confirm.confirmDisabled],
    ['添加模型', '520px', API_CONFIG_LAYER.editor, true, false, 'accent', '导入', true],
  );
  assert.equal(find(initial, 'Select').menuStyle.zIndex, API_CONFIG_LAYER.selectMenu);
  assert.equal(nodes(initial).some(node => node.type === 'form'), false);
  assert.match(text(initial), /推荐/);
  const search = () => find(session.render(), 'TextField', node => node.props['aria-label'] === '搜索可导入模型');
  search().onChange({ target: { value: 'model-20' } });
  assert.equal(nodes(session.render()).filter(node => node.type === 'Checkbox').length, 1);
  search().onChange({ target: { value: '' } });

  button(initial, '拉取可导入模型').onClick();
  assert.equal(fetches, 1);
  for (const id of ids) {
    const checkbox = find(session.render(), 'Checkbox', node => node.props['aria-label'] === `选择 ${id}`);
    assert.equal(checkbox.disabled, false);
    checkbox.onChange();
  }
  const manualField = () => find(session.render(), 'TextField', node => node.props['aria-label'] === '手动输入模型 ID');
  manualField().onChange({ target: { value: manual } });
  assert.equal(dialog().confirmText, '导入（22）');
  assert.equal(dialog().confirmDisabled, false);
  await dialog().onConfirm();
  assert.deepEqual(imports[0], [[...ids, manual], 'chat']);
  assert.equal(closes, 0);
  const remaining = [...ids.slice(2), manual];
  assert.equal(dialog().confirmText, '导入（20）');
  assert.equal(manualField().value, manual);
  assert.equal(nodes(session.render()).filter(node => node.type === 'Checkbox').length, 19);
  await dialog().onConfirm();
  assert.equal(dialog().confirmText, '导入（20）');
  assert.equal(manualField().value, manual);
  assert.equal(closes, 0);
  await dialog().onConfirm();
  assert.deepEqual(imports.slice(1), [[remaining, 'chat'], [remaining, 'chat']]);
  assert.equal(closes, 1);
});

test('添加模型弹窗与主遮罩同级，取消、点击子遮罩及导入成功都保留主配置弹窗', async (t) => {
  const provider = card('a');
  let persisted = [];
  let closeParent = 0;
  const calls = mock(({ url, method, body }) => {
    if (url === '/api/v1/providers') return configuration([provider]);
    if (url === '/api/v1/providers/models') return emptyCatalog;
    if (url === '/api/v1/providers/custom/a/models' && method === 'GET') return { models: persisted };
    if (url === '/api/v1/providers/custom/a/models' && method === 'POST') {
      const item = { ...model('a'), rawModelId: body.rawModelId, isDefault: false };
      persisted = [item];
      return { model: item, revision: 4 };
    }
    return undefined;
  });
  const previousDocument = globalThis.document;
  t.after(() => {
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
  });
  globalThis.document = { body: {} };
  const session = fixture(main, { open: true, onClose: () => { closeParent += 1; } });
  await settle(session);
  const openImport = () => {
    const add = button(session.render(), '+ 添加模型');
    assert.equal(add['aria-haspopup'], 'dialog');
    add.onClick();
    const tree = session.render();
    assert.deepEqual(session.portals, [session.document.body]);
    const [backdrop, child] = nodes(tree.children).filter(node => node.props?.style?.zIndex === API_CONFIG_LAYER.dialog || node.type === 'CustomModelImport');
    assert.equal(backdrop.type, 'div');
    assert.ok(backdrop.props.onClick);
    assert.equal(child.type, 'CustomModelImport');
    assert.equal(nodes(backdrop).some(node => node.type === 'CustomModelImport'), false);
    return fixture(importModels, child.props);
  };
  const childWithPortal = (child) => fixture(confirmDialog, find(child.render(), 'ConfirmDialog')).render();
  button(childWithPortal(openImport()), '取消').onClick();
  assert.equal(nodes(session.render()).some(node => node.type === 'CustomModelImport'), false);
  const childBackdrop = childWithPortal(openImport());
  assert.equal(childBackdrop.props.style.inset, 0);
  childBackdrop.props.onClick({ target: childBackdrop });
  assert.equal(nodes(session.render()).some(node => node.type === 'CustomModelImport'), false);
  assert.equal(closeParent, 0);
  assert.ok(calls.every(call => call.method === 'GET'));

  const child = openImport();
  find(child.render(), 'TextField', node => node.props['aria-label'] === '手动输入模型 ID')
    .onChange({ target: { value: 'vendor/manual' } });
  await find(child.render(), 'ConfirmDialog').onConfirm();
  const after = await settle(session);
  assert.equal(nodes(after).some(node => node.type === 'CustomModelImport'), false);
  assert.equal(find(after, 'ModelCard').model.modelId, 'vendor/manual');
  assert.equal(closeParent, 0);
  assert.deepEqual(calls.filter(call => call.method !== 'GET').map(call => [call.method, call.url, call.body]), [
    ['POST', '/api/v1/providers/custom/a/models', { rawModelId: 'vendor/manual', usage: 'chat' }],
  ]);
});

test('图片导入等待服务端模板，失败保留草稿，部分成功只重试剩余模型', async () => {
  const provider = card('a');
  let templateReads = 0;
  let secondAttempts = 0;
  const persisted = [];
  const calls = mock(({ url, method, body }) => {
    if (url === '/api/v1/providers') return configuration([provider]);
    if (url === '/api/v1/providers/models') return emptyCatalog;
    if (url === templatesUrl) return ++templateReads === 1 ? error(503, 'PROVIDER_UNAVAILABLE') : { templates: imageTemplates };
    if (url === '/api/v1/providers/custom/a/test') {
      return { provider, status: 'connected', discoveryAvailable: true, ids: ['first'], suggestedIds: [] };
    }
    if (url === '/api/v1/providers/custom/a/models') {
      if (method === 'GET') return { models: persisted };
      if (body.rawModelId === 'second' && ++secondAttempts === 1) return error(400, 'MODEL_USAGE_UNSUPPORTED');
      const item = { ...model(body.rawModelId), ...body, providerId: 'a', isDefault: false };
      persisted.push(item);
      return { model: item, revision: 3 + persisted.length };
    }
    return undefined;
  });
  const writes = () => calls.filter(call => call.method === 'POST' && call.url.endsWith('/models')).map(call => call.body);
  const session = fixture(main, { open: true });
  const root = await settle(session);
  button(root, '+ 添加模型').onClick();
  const props = find(session.render(), 'CustomModelImport');
  const child = fixture(importModels, props);
  const readChild = () => child.render();
  const dialog = () => find(readChild(), 'ConfirmDialog');
  const select = label => find(readChild(), 'Select', node => node.props.label === label);
  assert.equal(templateReads, 0);
  await button(readChild(), '拉取可导入模型').onClick();
  Object.assign(props, find(await settle(session), 'CustomModelImport'));
  select('模型用途').onChange('image');
  assert.equal(select('协议模板').loading, true);
  find(readChild(), 'Checkbox', node => node.props['aria-label'] === '选择 first').onChange();
  const manual = () => find(readChild(), 'TextField', node => node.props['aria-label'] === '手动输入模型 ID');
  manual().onChange({ target: { value: 'second' } });
  await flush();
  assert.equal(dialog().confirmDisabled, true);
  await dialog().onConfirm();
  assert.deepEqual(writes(), []);
  const readStatus = find(readChild(), 'RemoteReadStatus');
  assert.match(readStatus.error, /无法读取图片协议模板/);
  readStatus.onRetry();
  await settle(child);
  const selectTemplate = select('协议模板');
  assert.deepEqual(selectTemplate.options.map(({ label }) => label), imageTemplates.map(({ name }) => name));
  assert.equal(new Set(selectTemplate.options.map(({ value }) => value)).size, 5);
  assert.equal(dialog().confirmDisabled, true);
  const expansion = selectTemplate.options.find(option => option.operation === 'image.outpaint');
  selectTemplate.onChange(expansion.value);
  assert.equal(select('协议模板').displayValue, expansion.label);
  assert.match(text(readChild()), /仅用于扩图，不能设为普通图片默认模型/);
  assert.equal(dialog().confirmDisabled, false);
  await dialog().onConfirm();
  Object.assign(props, find(await settle(session), 'CustomModelImport'));
  assert.equal(manual().value, 'second');
  assert.equal(select('协议模板').value, expansion.value);
  assert.equal(dialog().confirmText, '导入（1）');
  await dialog().onConfirm();
  assert.deepEqual(writes(), ['first', 'second', 'second'].map(rawModelId => ({
    rawModelId, usage: 'image', driver: expansion.driver, operation: expansion.operation,
  })));
  assert.equal(templateReads, 2);
  assert.equal(nodes(await settle(session)).some(node => node.type === 'CustomModelImport'), false);
});

test('已有待适配图片可改模板，已保存模板回显，目录读取失败期间禁止保存', async () => {
  let item = { ...model('a'), driver: 'adapter-pending', operation: 'image.generate', usage: 'image', isDefault: false };
  let templateReads = 0;
  const calls = mock(({ url, method, body }) => {
    if (url === '/api/v1/providers') return configuration([card('a')]);
    if (url === '/api/v1/providers/models') return emptyCatalog;
    if (url === templatesUrl) return ++templateReads === 1 ? error(503, 'PROVIDER_UNAVAILABLE') : { templates: imageTemplates };
    if (url === '/api/v1/providers/custom/a/models') return { models: [item] };
    if (url.endsWith('/a/models/a') && method === 'PATCH') {
      item = { ...item, ...body };
      return { model: item, revision: 4 };
    }
    return undefined;
  });
  const session = fixture(main, { open: true });
  const openEditor = async () => {
    find(await settle(session), 'ModelCard').onEdit();
    return fixture(editModel, find(session.render(), 'ModelEditor'));
  };
  const editor = await openEditor();
  const dialog = () => find(editor.render(), 'ConfirmDialog');
  const selectTemplate = () => find(editor.render(), 'Select', node => node.props.label === '协议模板');
  find(editor.render(), 'TextField', node => node.props.label === '名称').onChange({ target: { value: '图片新名称' } });
  await flush();
  assert.equal(dialog().confirmDisabled, true);
  dialog().onConfirm();
  assert.equal(calls.some(call => call.method === 'PATCH'), false);
  find(editor.render(), 'RemoteReadStatus').onRetry();
  await settle(editor);
  assert.equal(selectTemplate().displayValue, '请选择协议模板');
  const template = selectTemplate().options.find(option => option.operation === 'image.generate');
  selectTemplate().onChange(template.value);
  dialog().onConfirm();
  const savedEditor = await openEditor();
  await settle(savedEditor);
  assert.equal(find(savedEditor.render(), 'Select', node => node.props.label === '协议模板').displayValue, template.label);
  find(savedEditor.render(), 'TextField', node => node.props.label === '名称').onChange({ target: { value: '仅改名称' } });
  find(savedEditor.render(), 'ConfirmDialog').onConfirm();
  await settle(session);
  assert.deepEqual(calls.filter(call => call.method === 'PATCH').map(call => call.body), [
    { displayName: '图片新名称', driver: template.driver, operation: template.operation },
    { displayName: '仅改名称' },
  ]);
});

test('视频导入按服务端三元模板绑定，Kling 标准与 Omni 独立，失败与部分成功保留剩余草稿', async () => {
  const provider = card('a');
  let reads = 0;
  let secondAttempts = 0;
  const persisted = [];
  const calls = mock(({ url, method, body }) => {
    if (url === '/api/v1/providers') return configuration([provider]);
    if (url === '/api/v1/providers/models') return emptyCatalog;
    if (url === videoTemplatesUrl) return ++reads === 1 ? error(503, 'PROVIDER_UNAVAILABLE') : { templates: videoTemplates };
    if (url === '/api/v1/providers/custom/a/test') return { provider, status: 'connected', discoveryAvailable: true, ids: ['first'], suggestedIds: [] };
    if (url === '/api/v1/providers/custom/a/models') {
      if (method === 'GET') return { models: persisted };
      if (body.rawModelId === 'second' && ++secondAttempts === 1) return error(400, 'MODEL_USAGE_UNSUPPORTED');
      const item = { ...model(body.rawModelId), ...body, providerId: 'a', isDefault: false };
      persisted.push(item);
      return { model: item, revision: 3 + persisted.length };
    }
    return undefined;
  });
  const session = fixture(main, { open: true });
  button(await settle(session), '+ 添加模型').onClick();
  const props = find(session.render(), 'CustomModelImport');
  const child = fixture(importModels, props);
  const select = label => find(child.render(), 'Select', node => node.props.label === label);
  const dialog = () => find(child.render(), 'ConfirmDialog');
  const manual = () => find(child.render(), 'TextField', node => node.props['aria-label'] === '手动输入模型 ID');
  await button(child.render(), '拉取可导入模型').onClick();
  Object.assign(props, find(await settle(session), 'CustomModelImport'));
  select('模型用途').onChange('video');
  assert.equal(select('协议模板').menuAriaLabel, '视频协议模板');
  assert.equal(select('协议模板').loading, true);
  find(child.render(), 'Checkbox', node => node.props['aria-label'] === '选择 first').onChange();
  manual().onChange({ target: { value: 'second' } });
  await flush();
  assert.equal(dialog().confirmDisabled, true);
  await dialog().onConfirm();
  assert.equal(calls.some(call => call.method === 'POST' && call.url.endsWith('/models')), false);
  assert.equal(manual().value, 'second');
  assert.match(find(child.render(), 'RemoteReadStatus').error, /无法读取视频协议模板/);
  find(child.render(), 'RemoteReadStatus').onRetry();
  await settle(child);
  const options = select('协议模板').options;
  assert.deepEqual(options.map(option => option.label), videoTemplates.map(template => template.name));
  assert.equal(new Set(options.map(option => option.value)).size, videoTemplates.length);
  const standard = options[1];
  const omni = options[2];
  assert.equal(standard.driver, omni.driver);
  assert.equal(standard.operation, omni.operation);
  assert.notEqual(standard.value, omni.value);
  select('协议模板').onChange(standard.value);
  assert.equal(select('协议模板').displayValue, standard.label);
  select('协议模板').onChange(omni.value);
  assert.equal(select('协议模板').displayValue, omni.label);
  await dialog().onConfirm();
  Object.assign(props, find(await settle(session), 'CustomModelImport'));
  assert.equal(manual().value, 'second');
  assert.equal(select('协议模板').value, omni.value);
  assert.equal(dialog().confirmText, '导入（1）');
  await dialog().onConfirm();
  assert.deepEqual(calls.filter(call => call.method === 'POST' && call.url.endsWith('/models')).map(call => call.body), ['first', 'second', 'second'].map(rawModelId => ({
    rawModelId, usage: 'video', driver: omni.driver, operation: omni.operation, submitPath: omni.submitPath,
  })));
  assert.equal(reads, 2);
  assert.equal(calls.some(call => call.url === templatesUrl), false);
  assert.equal(nodes(await settle(session)).some(node => node.type === 'CustomModelImport'), false);
});

test('视频编辑保留失败草稿，旧占位须选模板，切换 Kling 路径发送三元键，普通改名保留模板', async () => {
  let item = { ...model('a'), driver: 'adapter-pending', operation: 'video.generate', usage: 'video', isDefault: false };
  let reads = 0;
  const calls = mock(({ url, method, body }) => {
    if (url === '/api/v1/providers') return configuration([card('a')]);
    if (url === '/api/v1/providers/models') return emptyCatalog;
    if (url === videoTemplatesUrl) return ++reads === 1 ? error(503, 'PROVIDER_UNAVAILABLE') : { templates: videoTemplates };
    if (url === '/api/v1/providers/custom/a/models') return { models: [item] };
    if (url.endsWith('/a/models/a') && method === 'PATCH') {
      item = { ...item, ...body };
      return { model: item, revision: 3 + reads };
    }
    return undefined;
  });
  const session = fixture(main, { open: true });
  const openEditor = async () => {
    find(await settle(session), 'ModelCard').onEdit();
    return fixture(editModel, find(session.render(), 'ModelEditor'));
  };
  let editor = await openEditor();
  const dialog = () => find(editor.render(), 'ConfirmDialog');
  const select = () => find(editor.render(), 'Select', node => node.props.label === '协议模板');
  const nameField = () => find(editor.render(), 'TextField', node => node.props.label === '名称');
  nameField().onChange({ target: { value: '视频新名称' } });
  await flush();
  assert.equal(dialog().confirmDisabled, true);
  dialog().onConfirm();
  assert.equal(calls.some(call => call.method === 'PATCH'), false);
  find(editor.render(), 'RemoteReadStatus').onRetry();
  await settle(editor);
  assert.equal(nameField().value, '视频新名称');
  assert.equal(dialog().confirmDisabled, true);
  assert.equal(select().displayValue, '请选择协议模板');
  const standard = select().options[1];
  const omni = select().options[2];
  select().onChange(standard.value);
  dialog().onConfirm();
  editor = await openEditor();
  await settle(editor);
  assert.equal(select().value, standard.value);
  select().onChange(omni.value);
  dialog().onConfirm();
  editor = await openEditor();
  await settle(editor);
  assert.equal(select().value, omni.value);
  nameField().onChange({ target: { value: '仅改视频名称' } });
  dialog().onConfirm();
  await settle(session);
  assert.deepEqual(calls.filter(call => call.method === 'PATCH').map(call => call.body), [
    { displayName: '视频新名称', driver: standard.driver, operation: standard.operation, submitPath: standard.submitPath },
    { driver: omni.driver, operation: omni.operation, submitPath: omni.submitPath },
    { displayName: '仅改视频名称' },
  ]);
});

test('非视频导入与编辑隐藏视频模板且不请求，OneLink 视频也不展示自定义模板', async () => {
  const calls = mock(({ url }) => url === templatesUrl ? { templates: imageTemplates } : url === voiceTemplatesUrl ? { templates: voiceTemplates } : undefined);
  for (const usage of ['chat', 'image', 'voice', 'music']) {
    const importer = fixture(importModels, { category: usage, models: [], onImport: assert.fail });
    const editor = fixture(editModel, { custom: true, model: { ...model('a'), usage } });
    for (const view of [importer, editor]) {
      const tree = await settle(view);
      assert.equal(nodes(tree).some(node => node.type === 'Select' && node.props.menuAriaLabel === '视频协议模板'), false);
      view.unmount();
    }
  }
  const tree = await settle(fixture(editModel, { custom: false, model: { ...model('a'), usage: 'video' } }));
  assert.equal(nodes(tree).some(node => node.type === 'Select' && node.props.label === '协议模板'), false);
  assert.ok(calls.every(call => call.url === templatesUrl || call.url === voiceTemplatesUrl));
});

test('视频模板为空时保留手填草稿并阻止无模板导入', async () => {
  const calls = mock(({ url }) => url === videoTemplatesUrl ? { templates: [] } : undefined);
  const view = fixture(importModels, { category: 'video', models: [], onImport: assert.fail });
  find(view.render(), 'TextField', node => node.props['aria-label'] === '手动输入模型 ID').onChange({ target: { value: 'vendor/model' } });
  const tree = await settle(view);
  assert.equal(find(tree, 'TextField', node => node.props['aria-label'] === '手动输入模型 ID').value, 'vendor/model');
  assert.match(find(tree, 'RemoteReadStatus').error, /暂无可用的视频协议模板/);
  const dialog = find(tree, 'ConfirmDialog');
  assert.equal(dialog.confirmDisabled, true);
  await dialog.onConfirm();
  assert.equal(calls.length, 1);
});

for (const boundary of ['close', 'usage', 'owner']) {
  test('视频模板迟到回执不越过 ' + boundary + ' 边界', async () => {
    const pending = deferred();
    const calls = mock(({ url }) => url === videoTemplatesUrl ? pending.promise : undefined);
    const props = { active: true };
    const view = fixture(scope => values => videoTemplateState(scope)(values.active), props);
    view.render();
    await flush();
    if (boundary === 'close') view.unmount();
    else if (boundary === 'usage') { props.active = false; view.render(); }
    else request.setAuthSession({ userId: 'another-owner', sessionId: 'another-session' });
    assert.equal(calls[0].signal.aborted, true);
    pending.resolve({ templates: videoTemplates });
    await flush();
    const result = view.render();
    assert.deepEqual(result.options, []);
    assert.equal(result.selected, undefined);
    assert.equal(result.error, '');
    assert.equal(calls.length, 1);
  });
}

test('图片执行错误码提供中文状态且保留既有场景提示与未知错误回退', () => {
  const messages = {
    IMAGE_SUBMISSION_UNKNOWN: '图片提交结果暂未确认，请稍后查看任务状态',
    IMAGE_REJECTED: '图片请求被服务商拒绝，请检查模型和参数',
    IMAGE_AUTH: '图片服务认证失败，请检查服务商 API Key',
    IMAGE_LIMITED: '图片服务请求受限，请稍后重试',
    IMAGE_MODEL_NOT_FOUND: '图片模型不存在或不可用，请检查模型 ID',
    IMAGE_EXECUTION_FAILED: '图片生成失败，请稍后重试',
  };
  for (const [code, message] of Object.entries(messages)) assert.equal(getProviderModelMessage(code, 'fallback'), message);
  for (const code of ['IMAGE_QUERY_UNKNOWN', 'IMAGE_QUERY_FAILED', 'IMAGE_QUERY_LIMIT', 'IMAGE_CREDENTIAL_UNAVAILABLE', 'IMAGE_DOWNLOAD_FAILED', 'IMAGE_STORAGE_UNAVAILABLE', 'IMAGE_OUTPUT_INVALID', 'IMAGE_REFERENCE_LIMIT', 'IMAGE_UNAVAILABLE', 'IMAGE_NO_OUTPUTS']) {
    assert.match(getProviderModelMessage(code, 'fallback'), /[\u4e00-\u9fff]/);
  }
  assert.equal(getProviderModelMessage('IMAGE_INPUT_INVALID', 'fallback', 'image.outpaint'), '图片或扩图范围无效，请检查原图和画布范围');
  assert.equal(getProviderModelMessage('IMAGE_INPUT_INVALID', 'IMAGE_INPUT_INVALID'), '图片参数无效，请检查输入后重试');
  assert.equal(getProviderModelMessage('IMAGE_INPUT_INVALID', 'IMAGE_INPUT_INVALID', 'image.smart_upscale'), '图片参数无效，请检查输入后重试');
  const invalid = { code: 'IMAGE_INPUT_INVALID', message: 'IMAGE_INPUT_INVALID' };
  assert.equal(withSmartUpscaleErrorMessage(invalid), invalid);
  assert.equal(invalid.message, '图片参数无效，请检查输入后重试');
  assert.equal(getProviderModelMessage('UNKNOWN_CODE', 'fallback'), 'fallback');
});

test('配音、画布和媒体校验只返回错误码时有对应中文操作提示', () => {
  for (const [code, expected] of [
    ['AUDIO_TEXT_INVALID', '配音文案无效，请检查内容和长度'],
    ['AUDIO_FORMAT_INVALID', '当前配音模型不支持所选输出格式，请更换格式'],
    ['AUDIO_TEXT_MARKER_INVALID', '配音文案中的标记无效，请检查后重试'],
    ['AUDIO_SAMPLE_INVALID', '录音样本无效，请检查文件大小和内容'],
    ['AUDIO_SAMPLE_DURATION_INVALID', '录音样本时长不符合当前模型要求，请更换样本'],
    ['AUDIO_INPUT_INVALID', '配音输入无效，请检查文案、音色和参数'],
    ['CANVAS_TEXT_BUDGET_EXCEEDED', '文本超过当前模型可用的上下文长度，请精简输入或上游内容'],
    ['CANVAS_EXECUTION_SNAPSHOT_TOO_LARGE', '上游内容过大，请精简后重试'],
    ['BODY_INVALID', '请求内容无效，请检查输入后重试'],
    ['MEDIA_INPUT_INVALID', '媒体素材或处理参数无效，请检查后重试'],
  ]) {
    assert.equal(getProviderModelMessage(code), expected);
  }
});

test('图片编辑工具为空时原区域显示状态，有工具及视频模式保持原展示', () => {
  const props = { images: [{ id: 'image', url: '/image.png' }], allowedImageEdits: [] };
  const empty = fixture(mediaDetail, props).render();
  assert.equal(nodes(empty).some(node => node.type === 'p' && node.props.role === 'status' && text(node) === '当前暂无可用的图片编辑工具'), true);
  assert.equal(nodes(empty).some(node => node.type === 'div' && node.props.style?.gridTemplateColumns === 'repeat(4, minmax(0, 1fr))'), false);
  const allowed = fixture(mediaDetail, { ...props, allowedImageEdits: ['裁剪'] }).render();
  assert.equal(nodes(allowed).some(node => node.type === 'button' && node.props['aria-label'] === '裁剪'), true);
  assert.equal(nodes(allowed).some(node => node.type === 'button' && node.props['aria-label'] === '扩图'), false);
  assert.doesNotMatch(text(allowed), /当前暂无可用的图片编辑工具/);
  const unrestricted = fixture(mediaDetail, { ...props, allowedImageEdits: undefined }).render();
  assert.equal(nodes(unrestricted).some(node => node.type === 'button' && node.props['aria-label'] === '扩图'), true);
  const video = fixture(mediaDetail, { ...props, mode: 'video' }).render();
  assert.doesNotMatch(text(video), /图片编辑|当前暂无可用的图片编辑工具/);
});

test('纯扩图卡禁止普通图片默认并说明原因，普通图片沿用设默认操作', () => {
  const updates = [];
  const image = { ...model('a'), usage: 'image', isDefault: false };
  const show = operation => {
    const saved = { ...image, operation };
    const items = operation === 'image.outpaint' ? []
      : [{ ...saved, image: { enabled: true, runnable: true, selectable: true } }];
    const [item] = providerConfig.customModelItems([saved], items, card('a'), true, false);
    if (operation === 'image.outpaint') assert.equal(item.unavailableReason, 'ADAPTER_PENDING');
    return fixture(modelCard, { model: item, usage: 'image', onUpdate: value => updates.push(value) }).render();
  };
  const expansion = show('image.outpaint');
  assert.equal(button(expansion, '设为默认').disabled, true);
  assert.match(text(expansion), /仅用于扩图，不能设为普通图片默认模型/);
  assert.doesNotMatch(text(expansion), /等待模型路由适配/);
  const generation = button(show('image.generate'), '设为默认');
  assert.equal(generation.disabled, false);
  generation.onClick();
  assert.deepEqual(updates, [{ usage: 'image', isDefault: true }]);
});

test('回环模型在未放行时覆盖目录可用态和适配等待，放行与普通地址保留可用态', () => {
  for (const usage of ['chat', 'image']) {
    const saved = { ...model('a'), usage, isDefault: false };
    const status = { runnable: true, selectable: true, unavailableReason: null };
    const available = usage === 'chat' ? { ...saved, ...status } : { ...saved, image: status };
    for (const baseUrl of ['http://LOCALHOST:11434/v1', 'https://[::1]:8080', 'http://127.4.5.6/v1']) {
      const provider = card('a', { baseUrl });
      for (const items of [[], [available]]) {
        const [blocked] = providerConfig.customModelItems([saved], items, provider, true, false);
        assert.equal(blocked.runnable, false, `${usage} ${baseUrl}`);
        assert.equal(blocked.selectable, false);
        assert.equal(blocked.unavailableReason, 'CUSTOM_PROVIDER_LOOPBACK_DISABLED');
        assert.equal(blocked[usage].unavailableReason, 'CUSTOM_PROVIDER_LOOPBACK_DISABLED');
        const rendered = fixture(modelCard, { model: blocked, usage }).render();
        assert.ok(text(rendered).includes(loopbackDisabledMessage));
        assert.doesNotMatch(text(rendered), /可运行|等待模型路由适配/);
        assert.equal(button(rendered, '设为默认').disabled, true);
      }
      const [allowed] = providerConfig.customModelItems([saved], [available], provider, true, true);
      assert.equal(allowed.runnable, true);
      assert.equal(allowed.selectable, true);
      assert.equal(allowed.unavailableReason, null);
    }
    for (const baseUrl of ['https://relay.example.com/v1', 'http://8.8.4.4:8080', 'https://[2606:4700::1111]/v1']) {
      const [ordinary] = providerConfig.customModelItems([saved], [available], card('a', { baseUrl }), true, false);
      assert.equal(ordinary.runnable, true, `${usage} ${baseUrl}`);
      assert.equal(ordinary.unavailableReason, null);
    }
  }
});

for (const usage of ['chat', 'image']) {
  for (const [label, baseUrl, allowLoopback, runnable] of [
    ['回环关闭', 'http://localhost:11434/v1', false, false],
    ['回环允许', 'http://localhost:11434/v1', true, true],
    ['普通地址', 'https://relay.example.com/v1', false, true],
  ]) {
    test(`配置目录把聚合回环开关传入 ${usage} 模型状态：${label}`, async () => {
      const saved = { ...model('a'), usage, isDefault: false };
      const status = { runnable: true, selectable: true, unavailableReason: null };
      const available = usage === 'chat' ? { ...saved, ...status } : { ...saved, image: status };
      mock(({ url }) => {
        if (url === '/api/v1/providers') return { ...configuration([card('a', { baseUrl })]), customProvidersAllowLoopback: allowLoopback };
        if (url === '/api/v1/providers/custom/a/models') return { models: [saved] };
        if (url === '/api/v1/providers/models') return { ...emptyCatalog, items: [available] };
        return undefined;
      });
      const session = fixture(main, { open: true });
      const props = find(await settle(session), 'ModelCard');
      assert.equal(props.model.runnable, runnable);
      assert.equal(props.model[usage].runnable, runnable);
      assert.equal(props.model.unavailableReason, runnable ? null : 'CUSTOM_PROVIDER_LOOPBACK_DISABLED');
      const rendered = fixture(modelCard, props).render();
      assert.ok(text(rendered).includes(runnable ? '可运行' : loopbackDisabledMessage));
      assert.equal(button(rendered, '设为默认').disabled, !runnable);
      session.unmount();
    });
  }
}

test('纯扩图不可用时展示总闸、卡片、密钥、回环及模型的真实原因', () => {
  const expansion = { ...model('a'), usage: 'image', operation: 'image.outpaint', isDefault: false };
  for (const [customEnabled, provider, saved, reason, message] of [
    [false, card('a'), expansion, 'CUSTOM_PROVIDER_DISABLED', '自定义服务商入口已关闭'],
    [true, card('a', { enabled: false }), expansion, 'PROVIDER_DISABLED', '此服务商已停用'],
    [true, card('a', { hasKey: false }), expansion, 'PROVIDER_NOT_CONFIGURED', '此服务商尚未配置或已删除'],
    [true, card('a', { baseUrl: 'http://localhost:11434/v1' }), expansion, 'CUSTOM_PROVIDER_LOOPBACK_DISABLED', loopbackDisabledMessage],
    [true, card('a'), { ...expansion, enabled: false }, 'MODEL_DISABLED', '此模型在当前用途已停用'],
  ]) {
    const [item] = providerConfig.customModelItems([saved], [], provider, customEnabled, false);
    assert.equal(item.unavailableReason, reason);
    const rendered = fixture(modelCard, { model: item, usage: 'image' }).render();
    assert.ok(text(rendered).includes(message), reason);
    assert.ok(!text(rendered).includes(providerConfig.OUTPAINT_ONLY_MESSAGE), reason);
    assert.equal(button(rendered, '设为默认').disabled, true);
  }
});

test('回环卡同时存在总闸、卡片、密钥或模型停用时保留实际原因优先级', () => {
  for (const usage of ['chat', 'image']) {
    const saved = { ...model('a'), usage, isDefault: false };
    const loopbackCard = card('a', { baseUrl: 'http://localhost:11434/v1' });
    for (const [customEnabled, provider, current, reason, message] of [
      [false, loopbackCard, saved, 'CUSTOM_PROVIDER_DISABLED', '自定义服务商入口已关闭'],
      [true, { ...loopbackCard, enabled: false }, saved, 'PROVIDER_DISABLED', '此服务商已停用'],
      [true, { ...loopbackCard, hasKey: false }, saved, 'PROVIDER_NOT_CONFIGURED', '此服务商尚未配置或已删除'],
      [true, loopbackCard, { ...saved, enabled: false }, 'MODEL_DISABLED', '此模型在当前用途已停用'],
    ]) {
      const status = { runnable: true, selectable: true, unavailableReason: null };
      const available = usage === 'chat' ? { ...current, ...status } : { ...current, image: status };
      for (const items of [[], [available]]) {
        const [item] = providerConfig.customModelItems([current], items, provider, customEnabled, false);
        assert.equal(item.runnable, false);
        assert.equal(item.selectable, false);
        assert.equal(item.unavailableReason, reason, `${usage} ${reason}`);
        const rendered = fixture(modelCard, { model: item, usage }).render();
        assert.ok(text(rendered).includes(message));
        assert.ok(!text(rendered).includes(loopbackDisabledMessage));
      }
    }
  }
});

test('配置主层、服务商菜单、编辑选择器、删除和修订冲突按作用顺序叠加', async () => {
  mock(({ url }) => {
    if (url === '/api/v1/providers') return configuration([card('a')]);
    if (url === '/api/v1/providers/models') return emptyCatalog;
    if (url === '/api/v1/providers/custom/a/models') return { models: [] };
    return undefined;
  });
  const owner = fixture(main, { open: true });
  const tree = await settle(owner);
  const root = nodes(tree).find(node => node.props?.style?.zIndex === API_CONFIG_LAYER.dialog);
  assert.ok(root.props.style.zIndex > 1400);
  const props = find(tree, 'ProviderCards');
  const providerCards = fixture(strip, props);
  globalThis.window.innerHeight = 800;
  find(providerCards.render(), 'IconButton').onClick({
    currentTarget: { getBoundingClientRect: () => ({ right: 200, bottom: 40 }) },
  });
  const openMenu = providerCards.render();
  const menuLayer = find(openMenu, 'DropdownMenu').style.zIndex;
  assert.ok(menuLayer > root.props.style.zIndex);
  assert.deepEqual(providerCards.portals, [providerCards.document.body]);
  let stopped = false;
  find(openMenu, 'section').onKeyDown({ key: 'Escape', stopPropagation() { stopped = true; } });
  assert.equal(stopped, true);
  assert.ok(nodes(providerCards.render()).every(node => node.type !== 'DropdownMenu'));
  props.onEdit('a');
  const providerEditor = fixture(editProvider, find(owner.render(), 'CustomProviderModal')).render();
  const editorLayer = find(providerEditor, 'ConfirmDialog').zIndex;
  const selectLayer = find(providerEditor, 'Select').menuStyle.zIndex;
  assert.ok(editorLayer > menuLayer && selectLayer > editorLayer);
  props.onDelete('a');
  const deleteLayer = find(owner.render(), 'ConfirmDialog', node => node.props.title === '删除自定义服务商？').zIndex;
  assert.ok(deleteLayer > selectLayer);
  const conflict = { currentProvider: card('a') };
  const configConflict = fixture(revisionDialog, { conflict, zIndex: API_CONFIG_LAYER.conflict }).render();
  const standaloneConflict = fixture(revisionDialog, { conflict }).render();
  assert.ok(find(configConflict, 'ConfirmDialog').zIndex > deleteLayer);
  assert.equal(find(standaloneConflict, 'ConfirmDialog').zIndex, 80);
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
  const editor = find(session.render(), 'CustomProviderModal');
  assert.equal(editor.allowLoopback, false);
  await editor.onSave({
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

test('逐个导入中止于实际失败，更新已成功项和计数，保留原卡修订', async () => {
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
  assert.equal(find(view, 'ProviderCards').aggregate.customProviders[0].revision, raw.revision);
  assert.equal(find(view, 'ProviderCards').aggregate.customProviders[0].modelCount, 1);
  assert.match(session.toasts.flat().join(' '), /已导入 1 个模型，其余导入未完成.*此服务商已保存当前用途下相同 ID 的模型/);
});

for (const importing of [true, false]) {
  test(`另一页跨源迁移后，${importing ? '导入' : '编辑'}模型刷新目录但不把新修订配给旧地址`, async () => {
    const path = '/api/v1/providers/custom/a';
    const original = card('a', { modelCount: importing ? 0 : 1 });
    let stored = original;
    let item = importing ? null : model('a');
    const calls = mock(({ url, method, body }) => {
      if (url === '/api/v1/providers') return configuration([stored]);
      if (url === '/api/v1/providers/custom') return { providers: [stored] };
      if (url === '/api/v1/providers/models') return emptyCatalog;
      if (url === `${path}/models` && method === 'GET') return { models: item ? [item] : [] };
      if (url === `${path}/credential` && method === 'PUT') {
        if (body.expectedRevision !== stored.revision) return error(409, 'PROVIDER_REVISION_CONFLICT');
        stored = { ...stored, baseUrl: body.baseUrl ?? stored.baseUrl, revision: stored.revision + 1 };
        return stored;
      }
      if ((url === `${path}/models` && method === 'POST') || (url === `${path}/models/a` && method === 'PATCH')) {
        item = { ...model('a'), ...body };
        stored = { ...stored, modelCount: 1 };
        return { model: item, revision: stored.revision };
      }
      return undefined;
    });
    const first = fixture(main, { open: true });
    const second = fixture(main, { open: true });
    const initial = await settle(first);
    find(await settle(second), 'ProviderCards').onEdit('a');
    const baseUrl = 'https://other.example.com/v1';
    await find(second.render(), 'CustomProviderModal').onSave({ baseUrl }, 'fixture-other');
    assert.equal(stored.revision, 4);
    if (importing) {
      button(initial, '+ 添加模型').onClick();
      const dialog = find(first.render(), 'CustomModelImport');
      assert.deepEqual(await dialog.onImport(['imported'], 'chat'), ['imported']);
      dialog.onClose();
    } else {
      find(initial, 'ModelCard').onEdit();
      await find(first.render(), 'ModelEditor').onSave({ displayName: '已更名' });
    }
    const refreshed = await settle(first);
    const visible = find(refreshed, 'ModelCard').model;
    assert.equal(importing ? visible.modelId : visible.name, importing ? 'imported' : '已更名');
    const cards = find(refreshed, 'ProviderCards');
    assert.deepEqual(cards.aggregate.customProviders, [{ ...original, modelCount: 1 }]);
    cards.onEdit('a');
    const props = find(first.render(), 'CustomProviderModal');
    const editor = fixture(editProvider, props);
    find(editor.render(), 'TextField', node => node.props.label === 'API Key').onChange({ target: { value: 'fixture-original' } });
    await find(editor.render(), 'ConfirmDialog').onConfirm();
    const conflict = find(await settle(first), 'ProviderRevisionDialog');
    conflict.onConfirm(conflict.conflict.currentProvider);
    const next = find(await settle(first), 'CustomProviderModal');
    assert.notEqual(next.key, props.key);
    const form = fixture(editProvider, next).render();
    assert.equal(find(form, 'TextField', node => node.props.label === 'Base URL').value, baseUrl);
    assert.equal(find(form, 'TextField', node => node.props.label === 'API Key').value, '');
    assert.equal(stored.revision, 4);
    assert.deepEqual(calls.filter(call => call.method === 'PUT').map(call => call.body), [
      { baseUrl, apiKey: 'fixture-other', expectedRevision: 3 },
      { apiKey: 'fixture-original', expectedRevision: 3 },
    ]);
  });
}

for (const viaOneLink of [false, true]) {
  for (const [field, value] of Object.entries({
    baseUrl: 'https://other.example.com/v1', credentialVersion: 2, authMode: 'token',
    defaultProtocol: 'openai-responses', displayName: '新名称',
  })) {
    const keep = field === 'displayName';
    const source = viaOneLink ? 'OneLink 刷新聚合' : '拉取模型冲突回读';
    test(`${source}后 ${field} 变化，${keep ? '保留' : '清除'}发现结果${viaOneLink ? '' : '和待导入勾选'}`, async () => {
      const original = card('a', { credentialVersion: 1 });
      const updated = { ...original, [field]: value, revision: 4 };
      const testUrl = '/api/v1/providers/custom/a/test';
      const oneLinkUrl = '/api/v1/providers/onelink/test';
      let fetched = false;
      let refreshed = false;
      const calls = mock(({ url, method }) => {
        if (url === '/api/v1/providers') {
          return { ...configuration([refreshed ? updated : original]), onelink: { hasKey: true, enabled: true } };
        }
        if (url === '/api/v1/providers/models') return emptyCatalog;
        if (url === '/api/v1/providers/custom/a/models' && method === 'GET') return { models: [] };
        if (url === '/api/v1/providers/custom') return { providers: [updated] };
        if (url === oneLinkUrl) {
          refreshed = true;
          return { status: 'connected', ids: [] };
        }
        if (url === testUrl) {
          if (fetched) return error(409, 'PROVIDER_REVISION_CONFLICT');
          fetched = true;
          return { provider: original, status: 'connected', discoveryAvailable: true, ids: ['old'], suggestedIds: [] };
        }
        return undefined;
      });
      const owner = fixture(main, { open: true, initialProviderId: original.id });
      button(await settle(owner), '+ 添加模型').onClick();
      await find(owner.render(), 'CustomModelImport').onFetch();
      const props = find(await settle(owner), 'CustomModelImport');
      const child = fixture(importModels, props);
      find(child.render(), 'Checkbox').onChange();
      assert.equal(find(child.render(), 'ConfirmDialog').confirmText, '导入（1）');
      if (viaOneLink) {
        props.onClose();
        await find(owner.render(), 'ProviderCards').onTest('onelink');
        button(await settle(owner), '+ 添加模型').onClick();
      } else {
        await button(child.render(), '拉取可导入模型').onClick();
        const conflict = find(await settle(owner), 'ProviderRevisionDialog');
        conflict.onConfirm(conflict.conflict.currentProvider);
      }
      const view = await settle(owner);
      assert.deepEqual(find(view, 'ProviderCards').aggregate.customProviders, [updated]);
      const next = find(view, 'CustomModelImport');
      assert.equal(next.discovery, keep ? props.discovery : undefined);
      assert.equal(next.key === props.key, keep);
      const resumed = !viaOneLink && keep ? child : fixture(importModels, next);
      Object.assign(props, next);
      assert.equal(find(resumed.render(), 'ConfirmDialog').confirmDisabled, viaOneLink || !keep);
      assert.deepEqual(calls.filter(call => call.method !== 'GET').map(call => [call.method, call.url]), [
        ['POST', testUrl], ['POST', viaOneLink ? oneLinkUrl : testUrl],
      ]);
    });
  }
}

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


test('语音导入只用服务端模板二元键，目录失败保留草稿且不静默导入', async () => {
  let reads = 0;
  const calls = mock(({ url, method, body }) => {
    if (url === '/api/v1/providers') return configuration([card('a')]);
    if (url === '/api/v1/providers/models') return emptyCatalog;
    if (url === voiceTemplatesUrl) return ++reads === 1 ? error(503, 'PROVIDER_UNAVAILABLE') : { templates: voiceTemplates };
    if (url === '/api/v1/providers/custom/a/models') return method === 'POST' ? { model: { ...model('a'), ...body }, revision: 4 } : { models: [] };
  });
  const session = fixture(main, { open: true });
  button(await settle(session), '+ 添加模型').onClick();
  const child = fixture(importModels, find(session.render(), 'CustomModelImport'));
  find(child.render(), 'Select', node => node.props.label === '模型用途').onChange('voice');
  const manual = () => find(child.render(), 'TextField', node => node.props['aria-label'] === '手动输入模型 ID');
  const dialog = () => find(child.render(), 'ConfirmDialog');
  manual().onChange({ target: { value: 'voice-model' } });
  await settle(child);
  assert.equal(dialog().confirmDisabled, true);
  await dialog().onConfirm();
  assert.equal(calls.filter(call => call.method === 'POST').length, 0);
  assert.equal(manual().value, 'voice-model');
  assert.match(find(child.render(), 'RemoteReadStatus').error, /无法读取语音协议模板/);
  find(child.render(), 'RemoteReadStatus').onRetry();
  await settle(child);
  const select = find(child.render(), 'Select', node => node.props.menuAriaLabel === '语音协议模板');
  assert.deepEqual(select.options.map(option => option.label), voiceTemplates.map(template => template.name));
  select.onChange(select.options[0].value);
  await dialog().onConfirm();
  assert.deepEqual(calls.find(call => call.method === 'POST').body, {
    rawModelId: 'voice-model', usage: 'voice', driver: voiceTemplates[0].driver, operation: voiceTemplates[0].operation,
  });
});

test('语音编辑失败草稿保留，绑定服务端二元键后回显且普通改名不注入路径', async () => {
  let reads = 0;
  const saved = [];
  const item = { ...model('a'), usage: 'voice', driver: 'adapter-pending', operation: 'audio.tts' };
  mock(({ url }) => url === voiceTemplatesUrl ? (++reads === 1 ? error(503, 'PROVIDER_UNAVAILABLE') : { templates: voiceTemplates }) : undefined);
  const view = fixture(editModel, { model: item, custom: true, onSave: updates => saved.push(updates) });
  const name = () => find(view.render(), 'TextField', node => node.props.label === '名称');
  const dialog = () => find(view.render(), 'ConfirmDialog');
  name().onChange({ target: { value: '语音新名称' } });
  await settle(view);
  assert.equal(dialog().confirmDisabled, true);
  dialog().onConfirm();
  assert.deepEqual(saved, []);
  find(view.render(), 'RemoteReadStatus').onRetry();
  await settle(view);
  assert.equal(name().value, '语音新名称');
  const select = find(view.render(), 'Select', node => node.props.menuAriaLabel === '语音协议模板');
  select.onChange(select.options[0].value);
  dialog().onConfirm();
  assert.deepEqual(saved, [{ displayName: '语音新名称', driver: voiceTemplates[0].driver, operation: voiceTemplates[0].operation }]);
  const current = { ...item, ...saved[0] };
  const edit = fixture(editModel, { model: current, custom: true, onSave: updates => saved.push(updates) });
  await settle(edit);
  assert.equal(find(edit.render(), 'Select', node => node.props.menuAriaLabel === '语音协议模板').displayValue, voiceTemplates[0].name);
  find(edit.render(), 'TextField', node => node.props.label === '名称').onChange({ target: { value: '仅改名称' } });
  find(edit.render(), 'ConfirmDialog').onConfirm();
  assert.deepEqual(saved[1], { displayName: '仅改名称' });
});

test('语音模板仅在自定义voice用途显示，其余用途与OneLink语音不读取', async () => {
  const calls = mock(({ url }) => url === templatesUrl ? { templates: imageTemplates } : url === videoTemplatesUrl ? { templates: videoTemplates } : undefined);
  for (const usage of ['chat', 'image', 'video', 'music']) {
    for (const view of [fixture(importModels, { category: usage, models: [] }), fixture(editModel, { model: { ...model('a'), usage }, custom: true })]) {
      assert.equal(nodes(await settle(view)).some(node => node.props?.menuAriaLabel === '语音协议模板'), false);
      view.unmount();
    }
  }
  assert.equal(nodes(await settle(fixture(editModel, { model: { ...model('a'), usage: 'voice' }, custom: false }))).some(node => node.props?.menuAriaLabel === '语音协议模板'), false);
  assert.equal(calls.some(call => call.url === voiceTemplatesUrl), false);
});
