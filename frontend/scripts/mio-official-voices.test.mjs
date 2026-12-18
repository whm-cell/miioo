import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { createTestViteServer } from './lib/create-test-vite-server.mjs';
import { hookFixture, flush } from './lib/workbench-hook-harness.mjs';
import { getLanguageDisplayName, getLanguageFilterOptions, getVoiceFilterOptions } from '../src/components/creation/DubbingVoiceLanguage.js';
import { getDramaTaskError } from '../src/utils/DramaTaskError.js';

const server = await createTestViteServer({
  server: { middlewareMode: true, hmr: false, ws: false, watch: null },
  optimizeDeps: { noDiscovery: true, include: [] }, appType: 'custom',
});
after(() => server.close());
const api = await server.ssrLoadModule('/src/api/voices.js');
const { adaptModels, creationComposerInput } = await server.ssrLoadModule('/src/utils/modelAdapter.js');
const voice = { name: '新闻女声', voiceRef: 'news', generationAvailable: true, source: 'system',
  registrationModelRef: '丙', modelRefs: ['甲', '乙'], tags: ['新闻'], descriptions: ['清晰'], favorite: true };
const filterOptions = { languages: ['中文', 'zh-CN'], accents: ['川渝'], genders: ['女'], ages: ['成年'] };
const path = '/api/v1/audio/voices';
const page = { items: [voice], total: 1, nextCursor: null, filterOptions };
const response = value => Response.json(value);
const getAuthSessionGeneration = () => 1;

test('分镜保留具体错误里的镜号和角色，只有错误码时说明如何重选或补样本', () => {
  const errorCode = 'SHOT_VOICE_MODEL_MISMATCH';
  const errorMessage = '镜头 3 的角色“阿莲”与当前配音型号不匹配';
  assert.equal(getDramaTaskError({ state: 'failed', errorCode, errorMessage }, '失败'), errorMessage);
  assert.match(getDramaTaskError({ state: 'failed', errorCode }, '失败'), /更换音色或模型/);
  assert.match(getDramaTaskError({ state: 'failed', errorCode: 'SHOT_VIDEO_VOICE_SAMPLE_REQUIRED' }, '失败'), /样本/);
});

test('接管后仅匹配当前账号的精确型号，空集不再退回旧登记，未接管和自定义沿用原判断', () => {
  for (const model of [undefined, '甲', '乙']) assert.equal(api.canUseDubbingVoice(voice, model), true);
  for (const model of ['丙', '甲2']) assert.equal(api.canUseDubbingVoice(voice, model), false);
  for (const change of [{ modelRefs: [] }, { available: false }, { generationAvailable: false }]) {
    assert.equal(api.canUseDubbingVoice({ ...voice, ...change }), false);
  }
  const old = { ...voice, modelRefs: undefined };
  assert.equal(api.canUseDubbingVoice(old, '丙'), true);
  assert.equal(api.canUseDubbingVoice(old, '乙'), false);
  assert.equal(api.canUseDubbingVoice({ ...old, registrationModelRef: null }, '乙'), true);
  const custom = { providerId: 'card', generationAvailable: true };
  assert.equal(api.canUseDubbingVoice(custom, 'custom:voice', 'card'), true);
  assert.equal(api.canUseDubbingVoice(custom, 'custom:voice', 'other'), false);
  assert.equal(api.canUseDubbingVoice(custom, '甲'), false);
  const models = ['甲', '乙', 'custom:voice'].map(modelRef => ({
    modelRef, category: 'voice', model_id: modelRef, is_enabled: true, name: '同名', providerId: modelRef === 'custom:voice' ? 'card' : undefined,
  }));
  const { modelOptions } = adaptModels(models, 'dubbing');
  assert.deepEqual(modelOptions.map(option => option.modelRef), ['甲', '乙', 'custom:voice']);
  assert.equal(modelOptions[2].providerId, 'card');
  const request = creationComposerInput({ genType: 'dubbing', voiceId: voice.voiceRef, model: '乙' }, models);
  assert.deepEqual([request.modelRef, request.voiceId], ['乙', 'news']);
});

test('不选型号只读取一次，角色和官方列表重开不复用下架前的缓存，收藏用原引用', async t => {
  const calls = [];
  const answers = [page, { ...voice, favorite: false }, { ...page, items: [], total: 0 },
    { ...page, items: [{ ...voice, previewUrl: path + '/news/preview' }] }, { items: [] }];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push([url, options.method || 'GET', options.body]);
    return response(answers.shift());
  });
  const list = await api.apiGetOfficialVoices();
  assert.equal(list.items.length, 1);
  assert.equal(new URL(calls[0][0], 'http://local').searchParams.has('modelRef'), false);
  assert.equal(calls.length, 1);
  const updated = await api.apiRemoveVoiceFavorite(voice.voiceRef);
  assert.deepEqual(calls[1], [path + '/news', 'PATCH', JSON.stringify({ favorite: false })]);
  assert.deepEqual(updated.modelRefs, ['甲', '乙']);
  assert.deepEqual((await api.apiGetOfficialVoices()).items, []);
  const [role] = await api.apiGetVoices({ tab: 'all' });
  assert.equal(role.preview_url, path + '/news/preview');
  assert.equal(role.supports_generate, true);
  assert.deepEqual(await api.apiGetVoices({ tab: 'all' }), []);
  assert.equal(calls.length, 5);
});

test('工作台和画布恢复时不信草稿，切换甲乙保留同一选择，丙和提交前下架不能放行', async t => {
  const calls = [];
  let current = voice;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push([url, options.method || 'GET']);
    return response(current);
  });
  const hook = await hookFixture('../../src/hooks/useDubbingVoice.js', 'useDubbingVoice', { ...api, getAuthSessionGeneration });
  t.after(() => hook.unmount());
  const render = model => hook.render('news', model);
  assert.equal(render('甲').loading, true);
  await flush();
  assert.equal(render('甲').name, voice.name);
  assert.equal(render('乙').loading, true);
  await flush();
  assert.equal((await render('乙').checkBeforeSend()).voiceRef, voice.voiceRef);
  render('丙');
  await flush();
  assert.match(render('丙').error, /不匹配/);
  assert.equal(await render('丙').checkBeforeSend(), undefined);
  render('乙');
  await flush();
  current = { ...voice, modelRefs: [] };
  assert.equal(await render('乙').checkBeforeSend(), undefined);
  assert.match(render('乙').name, /重选/);
  current = voice;
  render('乙').reselect();
  render('乙');
  await flush();
  assert.equal(render('乙').name, voice.name);
  assert.equal(calls.every(([url, method]) => url === path + '/news' && method === 'GET'), true);
});

test('提交校验时换型号或账号使在途结果失效，重复点击不并发发送', async t => {
  let session = 1;
  const pending = [];
  const hook = await hookFixture('../../src/hooks/useDubbingVoice.js', 'useDubbingVoice', {
    getAuthSessionGeneration: () => session,
    readUsableDubbingVoice: (_id, model, _provider, signal) => new Promise(resolve => pending.push({ model, signal, resolve })),
  });
  t.after(() => hook.unmount());
  const read = model => hook.render('news', model);
  read('甲');
  pending[0].resolve(voice);
  await flush();
  const checking = read('甲').checkBeforeSend();
  assert.equal(await read('甲').checkBeforeSend(), undefined);
  assert.equal(pending.length, 2);
  read('乙');
  assert.equal(pending[1].signal.aborted, true);
  pending[1].resolve(voice);
  assert.equal(await checking, undefined);
  pending[2].resolve(voice);
  await flush();
  const switched = read('乙').checkBeforeSend();
  session++;
  pending[3].resolve(voice);
  assert.equal(await switched, undefined);
});

const element = (type, props, ...children) => ({ type, props: props || {}, children });
function nodes(tree) {
  return tree && typeof tree === 'object' ? [tree, ...tree.children.flat().flatMap(nodes)] : [];
}

async function officialPicker(t, confirmations = []) {
  const jobs = [];
  const modal = await hookFixture('../../src/components/creation/CreationDubbingVoiceModal.jsx', 'AccountDubbingVoiceModal', {
    ...api, getAuthSessionGeneration, getLanguageFilterOptions, element, document: {}, createPortal: value => value,
    useCustomVoiceStore: select => select({ jobs }), stopVoicePreview() {},
    ...Object.fromEntries(['Button', 'Checkbox', 'DubbingVoiceCard', 'DubbingVoiceFilters', 'ListLoading'].map(name => [name, name])),
  });
  t.after(() => modal.unmount());
  const render = () => nodes(modal.render({ modelRef: '乙', currentVoice: 'news', onConfirm: id => confirmations.push(id) }));
  const find = (type, text) => render().find(node => node.type === type && (!text || node.children.includes(text))).props;
  return { render, find };
}

test('真实选择弹窗使用首屏跨页选项，四维筛选和星标发到服务端，确认时复查资格', async t => {
  const calls = [], confirmations = [];
  let detail = voice;
  t.mock.method(globalThis, 'fetch', async url => {
    const { pathname, searchParams } = new URL(url, 'http://local');
    calls.push({ pathname, query: Object.fromEntries(searchParams) });
    if (pathname === path + '/news') return response(detail);
    if (searchParams.has('cursor')) return response({ items: [{ ...voice, voiceRef: 'second' }], nextCursor: null });
    return response({ ...page, nextCursor: 'next', total: 2 });
  });
  const { render, find } = await officialPicker(t, confirmations);
  render();
  await flush();
  const filters = find('DubbingVoiceFilters');
  assert.equal(filters.options.languages.length, 2);
  assert.notEqual(filters.options.languages[0].label, filters.options.languages[1].label);
  assert.deepEqual(filters.options.accents, ['川渝']);
  for (const [key, value] of Object.entries({ language: 'zh-CN', accent: '川渝', gender: '女', ageGroup: '成年' })) filters.onChange(key, value);
  find('Checkbox').onChange();
  render();
  await flush();
  assert.deepEqual(calls.at(-1).query, { source: 'system', limit: '100', modelRef: '乙', language: 'zh-CN', accent: '川渝', gender: '女', age: '成年', favorite: 'true' });
  await find('Button', '加载更多').onClick();
  assert.equal(calls.at(-1).query.cursor, 'next');
  assert.equal(render().filter(node => node.type === 'DubbingVoiceCard').length, 2);
  assert.deepEqual(find('DubbingVoiceFilters').options, filters.options);
  assert.equal(find('DubbingVoiceCard').voice.unavailable, false);
  detail = { ...voice, modelRefs: [] };
  await find('Button', '确认').onClick();
  assert.deepEqual(confirmations, []);
  assert.ok(render().some(node => node.props.role === 'alert'));
  detail = voice;
  await find('Button', '确认').onClick();
  assert.deepEqual(confirmations, ['news']);
});

test('画布带原型号和音色，确认不自动发送，切换乙正常提交，换丙或下架阻止执行', async t => {
  const generated = [];
  let draft = {};
  let detail = voice;
  t.mock.method(globalThis, 'fetch', async () => response(detail));
  const state = await hookFixture('../../src/hooks/useDubbingVoice.js', 'useDubbingVoice', { ...api, getAuthSessionGeneration });
  const panel = await hookFixture('../../src/components/canvas/CanvasAudioCreationPanel.jsx', 'CanvasAudioCreationPanel', {
    element, Fragment: 'fragment', DEFAULT_DUBBING_EFFECTS: {}, useDubbingVoice: (...args) => state.render(...args),
    useCreationPromptInteraction: () => ({ editorRef: {}, getPromptSnapshot: () => ({ requestText: '台词', text: '台词', html: '台词' }) }),
    MutationObserver: class { observe() {} disconnect() {} },
    ...Object.fromEntries(['Button', 'ComposerSurface', 'CreationDubbingAdvancedToolbar', 'CreationDubbingParams',
      'CanvasMediaControls', 'CreationSendButton', 'CreationPromptEditor', 'DubbingVoiceModal'].map(name => [name, name])),
  });
  t.after(() => { panel.unmount(); state.unmount(); });
  const render = model => {
    const controls = { model, options: ['甲', '乙', '丙'].map(value => ({ value, modelRef: value })) };
    const tree = panel.render({ draft, controls, nodeId: 'node', onDraftChange: change => { draft = change(draft); },
      onGenerate: request => generated.push(request) });
    const send = nodes(tree.children[0].props.toolbar).find(node => node.type === 'CreationSendButton').props;
    return { modal: nodes(tree).find(node => node.type === 'DubbingVoiceModal').props, send };
  };
  assert.equal(render('甲').modal.modelRef, '甲');
  render('甲').modal.onConfirm(voice.voiceRef, voice.name, 'official', 'system');
  assert.equal(draft.voice.modelRef, '甲');
  assert.deepEqual(generated, []);
  assert.equal(render('乙').modal.currentVoice, 'news');
  await flush();
  await render('乙').send.onClick();
  assert.deepEqual([generated[0].model, generated[0].params.voiceId], ['乙', 'news']);
  render('丙');
  await flush();
  await render('丙').send.onClick();
  assert.equal(render('丙').modal.open, true);
  render('乙');
  await flush();
  detail = { ...voice, modelRefs: [] };
  await render('乙').send.onClick();
  assert.equal(generated.length, 1);
  assert.equal(draft.voice.id, 'news');
  assert.equal(render('已删除').send.disabled, true);
});

test('分镜下架后保留原绑定，逐句重选不改角色或旁白默认，允许主动清除', async t => {
  const saves = [], defaults = [];
  const modal = await hookFixture('../../src/components/storyboard/VoiceDubModal.jsx', 'VoiceDubModal', {
    element, createPortal: value => value, document: {}, getAuthSessionGeneration,
    Select: 'select', TextField: 'text', Button: 'button', DubbingVoiceModal: 'picker',
  });
  t.after(() => modal.unmount());
  const render = () => nodes(modal.render({ chars: [], initialData: { voice_id: 'retired', role: '旁白', lines: '原文' },
    globalVoices: new Map([['旁白', 'old-default']]), onVoiceChange: (...args) => defaults.push(args), onConfirm: value => saves.push(value) }));
  const button = label => render().find(node => node.type === 'button' && node.children.includes(label)).props;
  const picker = () => render().find(node => node.type === 'picker').props;
  assert.equal(picker().currentVoice, 'retired');
  await button('确定').onClick();
  assert.equal(saves[0].voiceRef, 'retired');
  picker().onConfirm('chosen');
  await button('确定').onClick();
  assert.equal(saves[1].voiceRef, 'chosen');
  assert.deepEqual(defaults, []);
  button('使用默认音色').onClick();
  assert.equal(picker().currentVoice, 'old-default');
  await button('清除默认音色').onClick();
  assert.deepEqual(defaults, [['旁白', null, null]]);
  await button('确定').onClick();
  assert.equal(saves[2].voiceRef, null);
});

test('工作台校验音色期间编辑下一句，POST 和受理只对应点击时的原文与版本', async t => {
  const drafts = await import('../src/components/creation/CreationDraftStorage.js');
  const { buildDubbingVoiceModify, readDubbingEffects } = await import('../src/utils/DubbingVoiceSettings.js');
  const { conversationSubmission } = await import('../src/components/creation/CreationConversationSubmission.js');
  const { creationConversationTransport: transport } = await server.ssrLoadModule('/src/api/CreationConversationHttp.js');
  const scope = { ownerId: 'user', sessionKey: 'current' };
  const draftStorage = drafts.createScopedCreationDraftStorage(scope);
  const voiceModify = { pitch: -3, intensity: 4, soundEffects: 'robotic' };
  const range = { min: -100, max: 100 };
  const creationParams = { emotions: ['calm', 'happy'], voiceModify: {
    pitch: range, intensity: range, timbre: range, soundEffects: ['robotic'], formats: ['mp3'],
  } };
  await draftStorage.save('dubbing', { prompt: '上一句', selectedVoiceId: voice.voiceRef, model: '甲',
    dubbingEmotion: 'happy', dubbingEffects: readDubbingEffects(voiceModify) });
  let text = '', accept;
  const calls = [], errors = [];
  const pending = Promise.withResolvers();
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push([url, options.method || 'GET', options.body && JSON.parse(options.body)]);
    if (options.method === 'POST') return response({
      requestId: 'req', session: { id: 'current', title: '台词', lastAcceptedAt: '2026-12-18T12:00:00Z' },
      turn: { id: 'turn', requestId: 'req', sessionId: 'current', taskId: 'job', state: 'processing',
        mediaType: 'audio', cards: [], sequence: 1, input: calls.at(-1)[2].input },
    });
    if (calls.length === 2) await pending.promise;
    return response(voice);
  });
  const state = await hookFixture('../../src/hooks/useDubbingVoice.js', 'useDubbingVoice', { ...api, getAuthSessionGeneration });
  const files = [];
  const panel = await hookFixture('../../src/components/creation/CreationInputCard.jsx', 'InputCard', {
    ...drafts, buildDubbingVoiceModify, readDubbingEffects, element, Fragment: 'fragment', CreationInputSurface: 'surface',
    window: new EventTarget(), useDubbingVoice: (...args) => state.render(...args), useCreationParamsState: () => ({}),
    useCreationReferenceAvailability: () => ({ decorate: value => value }),
    getCreationAcceptAttr() {}, getCreationUploadExtensions() {},
    useCreationInputFiles: () => ({ files, replaceFiles() {}, setFirstFrameFile() {}, setLastFrameFile() {}, getCurrentFiles: () => ({ files }) }),
    useCreationPromptInteraction: () => ({
      handleInput() {}, hasContent: true, restoreContent: value => { text = value.text; },
      getPromptSnapshot: () => ({ text, requestText: text, html: '<p>' + text + '</p>' }),
    }),
  });
  t.after(() => { panel.unmount(); state.unmount(); draftStorage.dispose(); });
  const render = () => nodes(panel.render({
    genType: 'dubbing', model: '甲', modelOptions: [{ value: '甲' }], submissionMode: true, draftStorage, creationParams,
    onRegisterAcceptance: callback => { accept = callback; }, showToast: (...args) => errors.push(args),
    onGenerate: async payload => {
      const input = creationComposerInput(payload, [{ model_id: '甲', modelRef: '甲', is_enabled: true }]);
      const request = conversationSubmission(input, { sessionKey: scope.sessionKey, sessionId: scope.sessionKey, requestId: 'req', submissions: {} });
      await transport.submit({ ...request, input: await transport.prepareSubmission(request) });
      await drafts.acceptCreationDraftScope({ ...scope, fromKey: scope.sessionKey, toKey: scope.sessionKey,
        submittedRevision: request.draftContext.revision, mediaType: 'dubbing' });
      accept(request.draftContext.revision);
    },
  })).find(node => node.type === 'surface').props;
  render();
  render();
  await flush();
  const editor = render();
  editor.send.onClick();
  await flush();
  assert.equal(calls.length, 2);
  text = '下一句';
  editor.prompt.onInput();
  pending.resolve();
  await flush();
  assert.deepEqual(errors, []);
  assert.deepEqual(calls.map(item => item[1]), ['GET', 'GET', 'POST']);
  assert.equal(calls[2][2].input.text, '上一句');
  assert.deepEqual(calls[2][2].input.parameters, { emotion: 'happy', format: 'mp3', voiceModify });
  assert.equal(draftStorage.readMemory('dubbing').dubbingEmotion, 'happy');
  assert.equal(text, '下一句');
  assert.equal(draftStorage.readMemory('dubbing').prompt, '下一句');
  assert.equal(draftStorage.readMemory('dubbing').promptHTML, '<p>下一句</p>');
});

test('原句没有角色 ID 或角色已改名，文本编辑保留身份，显式换人时才改变实际 PATCH', async t => {
  const { offlineSession } = await import('./lib/mio-offline-session.mjs');
  const { setAuthSession } = await server.ssrLoadModule('/src/api/request.js');
  const { listStoryboardV1, updateStoryboardV1 } = await server.ssrLoadModule('/src/api/StoryboardV1Adapter.js');
  const { normalizeStoryboardList, toBackendStoryboard } = await server.ssrLoadModule('/src/utils/storyboardDataAdapter.js');
  const chars = [{ id: 'a', name: '阿莲' }, { id: 'b', name: '改名后' }];
  const set = { id: 'set', projectId: 'p', episodeId: 'ep', revision: 3 };
  const raw = { id: crypto.randomUUID(), revision: 3, setId: set.id, projectId: 'p', episodeId: 'ep',
    shotNumber: 1, durationSeconds: 4, dialogues: [
      { speaker: '阿莲', text: '旧句', voiceRef: 'retired' },
      { speaker: '改名前', subjectId: 'b', text: '另一句', voiceRef: 'retired' },
    ] };
  const patches = [];
  offlineSession(t, setAuthSession, async (url, options) => {
    if (options.method !== 'PATCH') return response({ set, shots: [raw] });
    assert.equal(url, '/api/v1/drama-shots/' + raw.id);
    const body = JSON.parse(options.body);
    patches.push(body.dialogues);
    return response({ ...raw, revision: raw.revision + patches.length, dialogues: body.dialogues });
  });
  const [shot] = normalizeStoryboardList(await listStoryboardV1('p', { episode_id: 'ep' }), chars);
  const col = await hookFixture('../../src/components/storyboard/NarrationCol.jsx', 'NarrationCol', {
    element, NarrationAddButton: 'add', NarrationItem: 'item', VoiceDubModal: 'dialog',
  });
  t.after(() => col.unmount());
  let patch;
  const column = () => nodes(col.render({ chars, globalVoiceParams: new Map(), segments: shot.narration.segments,
    onChange: segments => {
      shot.narration.segments = segments;
      patch = updateStoryboardV1('p', raw.id, toBackendStoryboard(shot));
    },
  }));
  async function edit(index, text, nextRole) {
    const dialog = await hookFixture('../../src/components/storyboard/VoiceDubModal.jsx', 'VoiceDubModal', {
      getAuthSessionGeneration, createPortal: value => value, element, document: {}, Select: 'role', TextField: 'input',
      DubbingVoiceModal: 'picker', Button: 'button',
    });
    column().filter(node => node.type === 'item')[index].props.onEdit();
    const render = () => nodes(dialog.render(column().find(node => node.type === 'dialog').props));
    if (nextRole) render().find(node => node.type === 'role').props.onChange(nextRole);
    render().find(node => node.props.label === '台词').props.onChange({ target: { value: text } });
    await render().find(node => node.type === 'button' && node.children.includes('确定')).props.onClick();
    await patch;
    dialog.unmount();
    return patches.at(-1);
  }
  const original = { speaker: '阿莲', text: '新句', voiceRef: 'retired' };
  const renamed = { speaker: '改名前', subjectId: 'b', text: '另一句', voiceRef: 'retired' };
  assert.deepEqual(await edit(0, '新句'), [original, renamed]);
  renamed.text = '改另一句';
  assert.deepEqual(await edit(1, renamed.text), [original, renamed]);
  assert.deepEqual(await edit(0, '换角色', 'b'), [{ speaker: '改名后', subjectId: 'b', text: '换角色' }, renamed]);
});

test('角色目录第二页失败时只显示状态待确认，完整重读后才显示已失效', async t => {
  const { readFile } = await import('node:fs/promises');
  const source = await readFile(new URL('../src/pages/SubjectPage.jsx', import.meta.url), 'utf8');
  const load = source.slice(source.indexOf('    if (voiceModalChar) return;'), source.indexOf('  }, [projectId, voiceModalChar]'));
  const grid = await hookFixture('../../src/components/subject/SubjectGrid.jsx', 'SubjectGrid', {
    element, Fragment: 'fragment', SubjectCard: 'card', AddSubjectCard: 'add', ListLoading: 'loading',
  });
  t.after(() => grid.unmount());
  const props = { activeTab: 'char', chars: [{ id: 'role', name: '阿莲', voice_preview_url: '/stale' }],
    charVoices: { role: 'news' }, voiceList: [{ voice_id: 'news', name: '原声', preview_url: '/old' }] };
  const errors = [];
  const deps = { voiceModalChar: null, apiGetVoices: api.apiGetVoices,
    setVoiceList: list => { props.voiceList = list; }, setVoiceListError: failed => { props.voiceListError = failed; },
    showGlobalToast: message => errors.push(message) };
  const failedPage = Response.json({ error: { code: 'UNAVAILABLE', message: '读取失败' } }, { status: 503 });
  const answers = [response({ items: [], nextCursor: 'next' }), failedPage, response({ items: [] }), response(page)];
  t.mock.method(globalThis, 'fetch', async () => answers.shift());
  async function refresh() {
    const cleanup = new Function(...Object.keys(deps), load)(...Object.values(deps));
    await flush();
    cleanup();
    return nodes(grid.render(props)).find(node => node.type === 'card').props;
  }
  const failed = await refresh();
  assert.match(failed.voiceName, /待确认/);
  assert.equal(failed.voice, 'news');
  assert.equal(failed.voicePreviewUrl, undefined);
  assert.equal(errors.length, 1);
  assert.match((await refresh()).voiceName, /不可用/);
  assert.equal((await refresh()).voiceName, voice.name);
});

test('普通话的中英文别名显示一致，且与中文共存时保留原始筛选值', () => {
  const mandarin = '中文（普通话）';
  for (const value of ['Chinese (Mandarin)', mandarin, '中文-普通话', '中文普通话']) {
    assert.equal(getLanguageDisplayName(value), mandarin);
    assert.deepEqual(getLanguageFilterOptions([value]), [{ value, label: mandarin }]);
  }
  assert.deepEqual(getLanguageFilterOptions(['中文', mandarin]), [
    { value: '中文', label: '中文' },
    { value: mandarin, label: mandarin },
  ]);
});

test('官方目录翻至 592 条，中文筛选按原值查询，清空后重回第一页', async t => {
  const model = '乙';
  const { render, find } = await officialPicker(t);
  const menu = await hookFixture('../../src/components/creation/DubbingVoiceFilters.jsx', 'DubbingVoiceFilters', {
    ...api, element, Select: 'Select', getLanguageDisplayName, getVoiceFilterOptions,
  });
  t.after(() => menu.unmount());
  const catalog = { languages: ['Chinese (Mandarin)', 'Chinese (Cantonese)'], accents: [], genders: ['female', 'male'], ages: ['adult', 'young'] };
  const records = Array.from({ length: 592 }, (_, id) => ({
    voiceRef: String(id), name: '音色' + id, generationAvailable: true, modelRefs: ['甲', model],
    source: 'system', previewUrl: '/api/v1/audio/voices/' + id + '/preview',
  }));
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const { pathname, searchParams } = new URL(url, 'http://local');
    const query = Object.fromEntries(searchParams);
    calls.push({ pathname, method: options.method ?? 'GET', query });
    const list = query.language ? records.slice(-1) : records;
    const offset = Number(query.cursor ?? 0);
    const end = offset + Number(query.limit);
    return Response.json({ items: list.slice(offset, end), total: list.length, nextCursor: end < list.length ? String(end) : null,
      filterOptions: offset === 0 ? catalog : undefined });
  });
  const hasCount = count => render().some(node => node.children?.includes('已加载 ' + count));
  const fields = () => nodes(menu.render(find('DubbingVoiceFilters'))).filter(node => node.type === 'Select').map(node => node.props);
  render();
  await flush();
  assert.ok(hasCount('100 / 592'));
  for (let index = 0; index < 5; index++) {
    await find('Button', '加载更多').onClick();
    await flush();
  }
  assert.equal(calls.length, 6);
  assert.ok(hasCount('592 / 592'));
  const cards = render().filter(node => node.type === 'DubbingVoiceCard').map(node => node.props.voice);
  assert.deepEqual(cards.map(item => item.id), records.map(item => item.voiceRef));
  assert.equal(cards.at(-1).audioUrl, records.at(-1).previewUrl);
  assert.equal(cards.at(-1).unavailable, false);
  assert.equal(render().some(node => node.children?.includes('加载更多')), false);
  const [language, , gender, age] = fields();
  for (const [field, label] of [[language, '中文（粤语）'], [gender, '女'], [age, '中年']]) {
    field.onChange(field.options.find(item => item.label === label).value);
  }
  render();
  await flush();
  assert.deepEqual(calls.at(-1).query, { ...calls[0].query, language: 'Chinese (Cantonese)', gender: 'female', age: 'adult' });
  assert.ok(hasCount('1 / 1'));
  assert.deepEqual(fields().map(item => item.displayValue), ['中文（粤语）', '不限', '女', '中年']);
  for (const field of fields()) field.onChange(field.options[0]);
  render();
  await flush();
  assert.ok(hasCount('100 / 592'));
  assert.deepEqual(calls.at(-1).query, calls[0].query);
  assert.ok(calls.every(call => call.pathname === '/api/v1/audio/voices' && call.method === 'GET'));
});
