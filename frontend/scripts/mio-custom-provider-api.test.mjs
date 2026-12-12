import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { deferred, mockFetch, request } from './lib/mio-contract-harness.mjs';
import * as api from '../src/api/config.js';
import * as settings from '../src/api/settings.js';
import { subscribeModelConfig } from '../src/api/ModelConfigEvents.js';

const root = '/api/v1/providers';
const custom = `${root}/custom`;
const identity = { userId: 'owner-a', sessionId: 'session-a' };
const otherIdentity = { userId: 'owner-b', sessionId: 'session-b' };
const input = {
  displayName: '测试中转', baseUrl: 'http://relay.example.invalid/v1',
  defaultProtocol: 'openai-chat', authMode: 'bearer', apiKey: 'fixture-only', sortOrder: 0,
  defaultImageWatermark: false, defaultVideoWatermark: true,
};
const provider = {
  id: '00000000-0000-4000-8000-000000000001', type: 'custom', displayName: input.displayName, enabled: true, hasKey: true,
  masked: '********', revision: 1, defaultImageWatermark: false, defaultVideoWatermark: true,
  sortOrder: 0, modelCount: 1,
};
const otherProvider = { ...provider, id: '00000000-0000-4000-8000-000000000002', sortOrder: 2 };
const onelink = { ...provider, id: '00000000-0000-4000-8000-000000000003', type: 'onelink' };
const aggregate = (overrides = {}) => ({
  customProvidersEnabled: true, onelink: null, customProviders: [provider, otherProvider], ...overrides,
});
const modelKey = '00000000-0000-4000-8000-000000000004';
const model = {
  modelKey, modelRef: `custom:model:${modelKey}`, providerId: provider.id,
  rawModelId: 'relay/Model', displayName: 'Model', usage: 'chat', operation: 'chat',
  driver: 'openai-chat', enabled: true, isDefault: false, declarationVersion: 1,
  capabilityMetadata: { contextWindow: 128000, maxOutputTokens: 8192, inputModalities: ['text'] },
};

const empty = () => new Response(null, { status: 204 });
const revisionConflict = () => Response.json({
  error: { code: 'PROVIDER_REVISION_CONFLICT', message: '已更新', requestId: 'conflict-a' },
}, { status: 409 });

function assertCall(call, method, path, body) {
  assert.equal(call.url, path);
  assert.equal(call.options.method ?? 'GET', method);
  assert.equal(call.options.credentials, 'include');
  assert.equal(call.options.headers.has('authorization'), false);
  assert.equal(call.options.headers.get('content-type'), body === undefined ? null : 'application/json');
  assert.deepEqual(call.options.body && JSON.parse(call.options.body), body);
}

test.beforeEach(() => request.setAuthSession(identity));

test('卡片、用途默认和场景目录按聚合契约原样返回，旧 OneLink 目录仍可独立读取', async () => {
  const entry = {
    modelId: model.rawModelId, modelRef: model.modelRef, providerId: provider.id,
    providerKind: 'custom', providerName: provider.displayName, category: 'chat', runnable: true,
  };
  const resolved = { usage: 'chat', modelRef: model.modelRef, source: 'user', effective: true };
  const catalog = { items: [entry], defaults: [resolved], scenes: { 'image.outpaint': { available: false } } };
  const legacy = { provider: onelink, items: [], defaults: [], scenes: {} };
  const config = aggregate({ customProvidersAllowLoopback: true });
  const calls = mockFetch([config, catalog, catalog, legacy]);
  assert.deepEqual(await api.apiGetProviders(), config);
  assert.deepEqual(await api.apiGetModels(), catalog);
  assert.deepEqual(await api.apiListModels({ category: 'chat' }), [entry]);
  assert.deepEqual(await api.apiGetProviderModels({ category: 'chat' }), legacy);
  assertCall(calls[0], 'GET', root);
  assertCall(calls[1], 'GET', `${root}/models`);
  assertCall(calls[2], 'GET', `${root}/models?category=chat`);
  assertCall(calls[3], 'GET', `${root}/onelink/models?category=chat`);
  assert.deepEqual(api.resolveEffectiveDefaultModel(catalog.items, catalog.defaults, 'chat'), {
    model: entry, defaultEntry: resolved,
  });
});

test('图片协议模板读取使用 Cookie 和取消信号，写入只接受模板标识', async t => {
  const operation = 'image.outpaint';
  const driver = 'kling-images';
  const templates = [{ name: 'Kling 原生扩图', driver, operation, submitPath: '/images/editing/expand' }];
  const image = { ...model, usage: 'image', driver, operation, isDefault: false };
  const result = { model: image, revision: 4 };
  const pending = deferred();
  const calls = mockFetch([{ templates }, result, result, () => pending.promise]);
  const controller = new AbortController();
  const changes = [];
  t.after(subscribeModelConfig(generation => changes.push(generation)));
  assert.deepEqual(await api.apiGetCustomImageTemplates({ signal: controller.signal }), { templates });
  assert.deepEqual(changes, []);
  await api.apiCreateCustomProviderModel(provider.id, {
    rawModelId: model.rawModelId, usage: 'image', driver, operation, submitPath: '/discard', requestDefaults: {},
  });
  await api.apiUpdateCustomProviderModel(provider.id, model.modelKey, {
    driver, operation, submitPath: '/discard', editPath: '/discard', paramSpec: {}, outputSpec: {},
  });
  const read = api.apiGetCustomImageTemplates({ signal: controller.signal });
  controller.abort();
  pending.resolve(Response.json({ templates }));
  await assert.rejects(read, { name: 'AbortError' });

  const models = `${custom}/${provider.id}/models`;
  assertCall(calls[0], 'GET', `${custom}/image-templates`);
  assertCall(calls[1], 'POST', models, { rawModelId: model.rawModelId, usage: 'image', driver, operation });
  assertCall(calls[2], 'PATCH', `${models}/${model.modelKey}`, { driver, operation });
  assertCall(calls[3], 'GET', `${custom}/image-templates`);
  assert.equal(calls[3].options.signal.aborted, true);
  assert.deepEqual(changes, Array(2).fill(request.getAuthSessionGeneration()));
});

test('视频模板读取使用 Cookie 与取消信号，视频绑定只提交三元选择键和模型字段', async t => {
  const template = {
    name: '服务端视频协议', driver: 'kling-videos', operation: 'video.generate', submitPath: '/videos/omni-video',
    paramSpec: { serverOnly: true }, queryPathTemplate: '/tasks/{id}', requestDefaults: { serverOnly: true }, outputSpec: {},
  };
  const templates = [template];
  const result = { model: { ...model, ...template, usage: 'video' }, revision: 4 };
  const pending = deferred();
  const calls = mockFetch([{ templates }, result, result, result, () => pending.promise]);
  const controller = new AbortController();
  const changes = [];
  t.after(subscribeModelConfig(generation => changes.push(generation)));
  assert.deepEqual(await api.apiGetCustomVideoTemplates({ signal: controller.signal }), { templates });
  assert.deepEqual(changes, []);
  await api.apiCreateCustomProviderModel(provider.id, { rawModelId: 'vendor/model', usage: 'video', ...template });
  await api.apiUpdateCustomProviderModel(provider.id, modelKey, template);
  await api.apiUpdateCustomProviderModel(provider.id, modelKey, { displayName: '仅改名称', paramSpec: {}, queryPathTemplate: '/discard' });
  const read = api.apiGetCustomVideoTemplates({ signal: controller.signal });
  controller.abort();
  pending.resolve(Response.json({ templates }));
  await assert.rejects(read, { name: 'AbortError' });
  const binding = { driver: template.driver, operation: template.operation, submitPath: template.submitPath };
  const models = `${custom}/${provider.id}/models`;
  assertCall(calls[0], 'GET', `${custom}/video-templates`);
  assertCall(calls[1], 'POST', models, { rawModelId: 'vendor/model', usage: 'video', ...binding });
  assertCall(calls[2], 'PATCH', `${models}/${modelKey}`, binding);
  assertCall(calls[3], 'PATCH', `${models}/${modelKey}`, { displayName: '仅改名称' });
  assertCall(calls[4], 'GET', `${custom}/video-templates`);
  assert.equal(calls[0].options.signal.aborted, true);
  assert.equal(calls[4].options.signal.aborted, true);
  assert.deepEqual(changes, Array(3).fill(request.getAuthSessionGeneration()));
});

test('Token 认证按卡片契约创建和修改，不增加其他认证字段', async () => {
  const calls = mockFetch([provider, provider]);
  await api.apiCreateCustomProvider({ ...input, authMode: 'token' });
  await api.apiUpdateCustomProvider(provider.id, { authMode: 'token', expectedRevision: 1 });
  assertCall(calls[0], 'POST', custom, { ...input, authMode: 'token' });
  assertCall(calls[1], 'PATCH', `${custom}/${provider.id}`, { authMode: 'token', expectedRevision: 1 });
});

test('更换密钥仅附带四项编辑字段，启停、顺位、水印及额外字段不进入 PUT', async () => {
  const fields = {
    displayName: '新中转', baseUrl: 'https://next.example.invalid/v2',
    defaultProtocol: 'anthropic-messages', authMode: 'x-api-key',
  };
  const updated = { ...provider, ...fields, revision: 2 };
  const calls = mockFetch([updated]);
  const result = await api.apiSaveCustomProviderCredential(provider.id, {
    ...input, ...fields, expectedRevision: 1, enabled: false, ownerId: 'discard',
  });
  assert.deepEqual(result, updated);
  assert.equal(calls.length, 1);
  assertCall(calls[0], 'PUT', `${custom}/${provider.id}/credential`, {
    expectedRevision: 1, apiKey: input.apiKey, ...fields,
  });
});

test('自定义卡和模型的写入只发送契约字段，测活与目录返回独立，删除无响应正文', async t => {
  const card = `${custom}/${provider.id}`;
  const models = `${card}/models`;
  const modelPath = `${models}/${model.modelKey}`;
  const updated = { ...provider, revision: 2, defaultVideoWatermark: false };
  const rotated = { ...updated, revision: 3 };
  const connected = {
    provider: rotated, status: 'connected', checkedAt: '2026-12-10T00:00:00.000Z', error: null,
    discoveryAvailable: true, ids: [model.rawModelId], suggestedIds: [model.rawModelId],
  };
  const createdModel = { model, revision: 3 };
  const defaultModel = {
    model: {
      ...model, displayName: '可见名称', declarationVersion: 2, isDefault: true,
      capabilityMetadata: { ...model.capabilityMetadata, inputModalities: ['text', 'image'] },
    },
    revision: 3,
  };
  const calls = mockFetch([
    { providers: [otherProvider] }, provider, updated, rotated,
    connected, { models: [] }, createdModel, defaultModel, empty, empty,
  ]);
  const updates = [];
  t.after(subscribeModelConfig(generation => updates.push(generation)));
  assert.deepEqual(await api.apiGetCustomProviders(), { providers: [otherProvider] });
  assert.deepEqual(await api.apiCreateCustomProvider({ ...input, ownerId: 'discard' }), provider);
  assert.equal((await api.apiUpdateCustomProvider(provider.id, {
    expectedRevision: 1, enabled: true, sortOrder: 0, defaultVideoWatermark: false, apiKey: 'discard',
  })).revision, 2);
  assert.equal((await api.apiSaveCustomProviderCredential(provider.id, {
    expectedRevision: 2, apiKey: 'rotated-fixture-only', enabled: false,
  })).revision, 3);
  assert.deepEqual(await api.apiTestCustomProvider(provider.id), connected);
  assert.deepEqual(await api.apiGetCustomProviderModels(provider.id, { category: 'chat' }), { models: [] });
  assert.deepEqual(await api.apiCreateCustomProviderModel(provider.id, {
    rawModelId: model.rawModelId, usage: 'chat', driver: 'openai-chat', vision: false, extra: 'discard',
  }), createdModel);
  assert.deepEqual(await api.apiUpdateCustomProviderModel(provider.id, model.modelKey, {
    displayName: '可见名称', vision: true, contextWindow: 128000, maxOutputTokens: 8192,
    enabled: true, isDefault: true, usage: 'discard', rawModelId: 'discard',
  }), defaultModel);
  assert.equal(await api.apiDeleteCustomProviderModel(provider.id, model.modelKey), undefined);
  assert.equal(await api.apiDeleteCustomProvider(provider.id), undefined);
  assertCall(calls[0], 'GET', custom);
  assertCall(calls[1], 'POST', custom, input);
  assertCall(calls[2], 'PATCH', card, {
    expectedRevision: 1, enabled: true, sortOrder: 0, defaultVideoWatermark: false,
  });
  assertCall(calls[3], 'PUT', `${card}/credential`, { expectedRevision: 2, apiKey: 'rotated-fixture-only' });
  assertCall(calls[4], 'POST', `${card}/test`, {});
  assertCall(calls[5], 'GET', `${models}?category=chat`);
  assertCall(calls[6], 'POST', models, {
    rawModelId: model.rawModelId, usage: 'chat', driver: 'openai-chat', vision: false,
  });
  assertCall(calls[7], 'PATCH', modelPath, {
    displayName: '可见名称', vision: true, contextWindow: 128000, maxOutputTokens: 8192,
    enabled: true, isDefault: true,
  });
  assertCall(calls[8], 'DELETE', modelPath);
  assertCall(calls[9], 'DELETE', card);
  assert.deepEqual(updates, Array(8).fill(request.getAuthSessionGeneration()));
});

test('水印按启用顺序读取，保存和冲突回读仍绑定原卡，即使另一张卡 revision 相同', async () => {
  const old = { ...provider, revision: 6 };
  const current = { ...old, revision: 7, defaultVideoWatermark: false };
  const equalRevision = { ...otherProvider, revision: 6 };
  const firstOff = { ...old, enabled: false };
  const oneOff = { ...onelink, enabled: false };
  const calls = mockFetch([
    aggregate({ onelink }),
    aggregate({ onelink: oneOff, customProviders: [firstOff, equalRevision] }),
    aggregate({ customProvidersEnabled: false }),
    aggregate({ customProvidersEnabled: false, onelink: oneOff }),
    aggregate({ onelink: oneOff }),
    aggregate({ customProviders: [old, equalRevision] }),
    revisionConflict, { providers: [equalRevision, current] },
    aggregate({ customProviders: [equalRevision, current] }),
  ]);
  assert.equal((await settings.apiGetWatermarkSettings()).id, onelink.id);
  assert.equal((await settings.apiGetWatermarkSettings()).id, equalRevision.id);
  assert.equal(await settings.apiGetWatermarkSettings(), null);
  assert.deepEqual(await settings.apiGetWatermarkSettings(), oneOff);
  assert.deepEqual(await settings.apiGetWatermarkSettings({
    providerId: oneOff.id, providerType: oneOff.type,
  }), oneOff);
  const target = await settings.apiGetWatermarkSettings();
  assert.equal(target.id, old.id);
  await assert.rejects(settings.apiUpdateWatermarkSettings({
    providerId: target.id, providerType: target.type, expectedRevision: target.revision,
    defaultImageWatermark: false, defaultVideoWatermark: true,
  }), error => {
    assert.equal(error.requestId, 'conflict-a');
    assert.deepEqual(error.currentProvider, current);
    return error.code === 'PROVIDER_REVISION_CONFLICT';
  });
  assert.equal((await settings.apiGetWatermarkSettings({
    providerId: target.id, providerType: target.type,
  })).id, old.id);
  assertCall(calls[6], 'PATCH', `${custom}/${old.id}`, {
    expectedRevision: 6, defaultImageWatermark: false, defaultVideoWatermark: true,
  });
  assertCall(calls[7], 'GET', custom);
  assertCall(calls[8], 'GET', root);
  await assert.rejects(settings.apiUpdateWatermarkSettings({ expectedRevision: 6 }), /重新读取/);
  assert.equal(calls.length, 9);
});

const unavailable = requestId => () => Response.json({
  error: { code: 'PROVIDER_UNAVAILABLE', message: '供应商服务暂不可用', requestId },
}, { status: 503 });

test('水印聚合读取失败时保留 HTTP 错误', async () => {
  const calls = mockFetch([unavailable('watermark-read')]);
  await assert.rejects(settings.apiGetWatermarkSettings(), {
    status: 503, code: 'PROVIDER_UNAVAILABLE', requestId: 'watermark-read',
  });
  assert.equal(calls.length, 1);
  assertCall(calls[0], 'GET', root);
});

for (const failed of [false, true]) {
  test(failed ? '水印保存 HTTP 失败时保留弹窗，只尝试写入原卡一次' : '水印弹窗把当前读取卡的 ID、类型和版本交给保存接口', async t => {
    const source = await readFile(new URL('../src/components/WatermarkSettingsModal.jsx', import.meta.url), 'utf8');
    const start = source.indexOf('  const handleSave =');
    const end = source.indexOf('\n  return (', start);
    assert.ok(start >= 0 && end > start);
    const result = failed
      ? unavailable('watermark-write')
      : { ...provider, revision: 2, defaultImageWatermark: true };
    const calls = mockFetch([aggregate(), result]);
    const target = await settings.apiGetWatermarkSettings();
    const toasts = [];
    const loading = [];
    const updates = [];
    t.after(subscribeModelConfig(generation => updates.push(generation)));
    let closed = false;
    const scope = {
      provider: target, readState: 'ready', conflict: null, saving: { current: false },
      ownerGeneration: request.getAuthSessionGeneration(), getAuthSessionGeneration: request.getAuthSessionGeneration,
      imageWatermark: true, videoWatermark: false, apiUpdateWatermarkSettings: settings.apiUpdateWatermarkSettings,
      setLoading: value => { loading.push(value); }, showToast: (...args) => { toasts.push(args); },
      onClose: () => { closed = true; }, setConflict: assert.fail,
    };
    const save = new Function(...Object.keys(scope), source.slice(start, end) + '\nreturn handleSave;')(...Object.values(scope));
    await save();
    assert.equal(calls.length, 2);
    assertCall(calls[0], 'GET', root);
    assertCall(calls[1], 'PATCH', `${custom}/${provider.id}`, {
      expectedRevision: 1, defaultImageWatermark: true, defaultVideoWatermark: false,
    });
    assert.deepEqual(loading, [true, false]);
    assert.deepEqual(toasts, failed ? [['供应商服务暂不可用', 'error']] : [['水印设置已保存', 'success']]);
    assert.deepEqual(updates, failed ? [] : [request.getAuthSessionGeneration()]);
    assert.equal(closed, !failed);
  });
}

test('热开关拒绝通知当前会话刷新模型目录，原写入只提交一次', async t => {
  const denied = code => () => Response.json({ error: { code, message: code, requestId: 'denied' } }, { status: 403 });
  const oneLinkModel = { modelRef: 'onelink:model:00000000-0000-4000-8000-000000000005', providerKind: 'onelink', runnable: true };
  const catalog = { items: [oneLinkModel], defaults: [], scenes: {} };
  const calls = mockFetch([denied('CUSTOM_PROVIDER_DISABLED'), catalog, denied('ORIGIN_DENIED')]);
  const generation = request.getAuthSessionGeneration();
  const updates = [];
  let refreshed;
  t.after(subscribeModelConfig(auth => {
    updates.push(auth);
    if (auth === generation) refreshed = api.apiGetModels({ category: 'chat' });
  }));

  const input = { expectedRevision: 1, enabled: false };
  await assert.rejects(api.apiUpdateCustomProvider(provider.id, input), {
    status: 403, code: 'CUSTOM_PROVIDER_DISABLED', requestId: 'denied',
  });
  assert.deepEqual(await refreshed, catalog);
  assert.deepEqual(updates, [generation]);
  assert.equal(calls.length, 2);
  assertCall(calls[0], 'PATCH', `${custom}/${provider.id}`, input);
  assertCall(calls[1], 'GET', `${root}/models?category=chat`);

  await assert.rejects(api.apiUpdateCustomProvider(provider.id, input), { status: 403, code: 'ORIGIN_DENIED' });
  assert.deepEqual(updates, [generation]);
  assert.equal(calls.length, 3);
});

test('取消或更换登录账号后，自定义渠道迟到的写入结果不发送模型刷新事件', async t => {
  const updates = [];
  t.after(subscribeModelConfig(generation => updates.push(generation)));
  for (const boundary of ['abort', 'owner']) {
    request.setAuthSession(identity);
    const started = deferred();
    const response = deferred();
    const controller = new AbortController();
    const calls = mockFetch([() => { started.resolve(); return response.promise; }]);
    const saving = api.apiUpdateCustomProvider(provider.id, { expectedRevision: 1, enabled: false }, { signal: controller.signal });
    await started.promise;
    if (boundary === 'abort') controller.abort();
    else request.setAuthSession(otherIdentity);
    assert.equal(calls[0].options.signal.aborted, true);
    response.resolve(Response.json({ ...provider, revision: 2, enabled: false }));
    await assert.rejects(saving, { name: 'AbortError' });
    assert.equal(calls.length, 1);
  }
  assert.deepEqual(updates, []);
});

test('首页消费弹窗聚合和回读结果，旧请求与上一账号的结果不会覆盖', async () => {
  const source = await readFile(new URL('../src/pages/Home.jsx', import.meta.url), 'utf8');
  const start = source.indexOf('  const readProviders =');
  const apply = source.indexOf('  const applyProviders =', start);
  const end = source.indexOf('\n\n', apply);
  assert.ok(start >= 0 && apply > start && end > apply);
  assert.match(source, /onConfigured=\{applyProviders\}/);
  const applied = [];
  const warnings = [];
  let sequence = 0;
  const applyProviders = new Function(
    'useCallback', 'hasAuthSession', 'getAuthSessionGeneration', 'latestProviderRead',
    'apiGetProviders', 'selectEnabledProvider', 'setApiConfigured', 'showToast',
    source.slice(start, end) + '\nreturn applyProviders;',
  )(
    callback => callback, request.hasAuthSession, request.getAuthSessionGeneration,
    () => { const ticket = ++sequence; return () => ticket === sequence; },
    api.apiGetProviders, api.selectEnabledProvider,
    value => { applied.push(value); }, message => { warnings.push(message); },
  );
  const early = deferred();
  const priorAccount = deferred();
  const calls = mockFetch([
    () => early.promise,
    aggregate({ customProvidersEnabled: false, onelink: { ...onelink, enabled: false } }),
    () => priorAccount.promise,
  ]);
  const initial = applyProviders();
  await applyProviders(aggregate({ onelink: { ...onelink, enabled: false } }));
  early.resolve(Response.json(aggregate({ customProvidersEnabled: false })));
  await initial;
  assert.deepEqual(applied, [true]);
  assert.equal(calls.length, 1);

  await applyProviders();
  assert.deepEqual(applied, [true, false]);
  const pending = applyProviders();
  request.setAuthSession(otherIdentity);
  priorAccount.resolve(Response.json(aggregate()));
  await pending;
  assert.deepEqual(applied, [true, false]);
  assert.deepEqual(warnings, []);
  assert.ok(calls.every(call => call.url === root));
});


test('语音模板原样读取，导入与编辑只提交服务端二元键和模型字段', async () => {
  const template = { name: 'server voice', driver: 'server-voice-driver', operation: 'audio.tts', submitPath: '/server-only' };
  const result = { model: { ...model, usage: 'voice', ...template }, revision: 5 };
  const controller = new AbortController();
  const calls = mockFetch([{ templates: [template] }, result, result]);
  assert.deepEqual(await api.apiGetCustomVoiceTemplates({ signal: controller.signal }), { templates: [template] });
  await api.apiCreateCustomProviderModel(provider.id, { rawModelId: 'voice-id', usage: 'voice', ...template, paramSpec: {} });
  await api.apiUpdateCustomProviderModel(provider.id, modelKey, { ...template, paramSpec: {}, outputSpec: {} });
  assertCall(calls[0], 'GET', custom + '/voice-templates');
  assert.equal(calls[0].options.signal.aborted, false);
  assertCall(calls[1], 'POST', custom + '/' + provider.id + '/models', { rawModelId: 'voice-id', usage: 'voice', driver: template.driver, operation: template.operation });
  assertCall(calls[2], 'PATCH', custom + '/' + provider.id + '/models/' + modelKey, { driver: template.driver, operation: template.operation });
});
