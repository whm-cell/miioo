import * as mediaFormats from '../src/utils/MediaInputFormats.js';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { flush, hookFixture } from './lib/workbench-hook-harness.mjs';
import { deferred, mockFetch, request } from './lib/mio-contract-harness.mjs';

const { apiListWorkbenchAudioModels, apiSubmitWorkbenchAudio } = await import('../src/api/creation.js');
const { apiCreateCanvasExecution } = await import('../src/api/canvas.js');
const { canUseDubbingVoice, readUsableDubbingVoice } = await import('../src/api/voices.js');
const { buildCanvasExecution } = await import('../src/components/canvas/CanvasExecutionParams.js');
const { selectWorkbenchModel } = await import('../src/components/creation/useWorkbenchModels.js');
const drafts = await import('../src/components/creation/CreationDraftStorage.js');
const { migrateWorkbenchDraft, resolveWorkbenchDraft } = await import('../src/components/creation/WorkbenchDraft.js');
const parameters = await import('../src/utils/WorkbenchParameters.js');
const tasks = await import('../src/utils/DramaShotMediaTasks.js');
const { showGlobalToast, useToastStore } = await import('../src/stores/toastStore.js');

const model = providerId => ({
  modelRef: (providerId ? 'custom:model:' : 'onelink:model:') + crypto.randomUUID(),
  providerId, parameters: { pitch: { min: -12, max: 12 }, textMaxCodePoints: 3000, textMaxBytes: 8192 },
});
const first = model(crypto.randomUUID()), second = model(first.providerId), other = model(crypto.randomUUID());
const oneLink = model(), registered = model();
const models = [first, second, other, oneLink, registered];
const voiceRef = crypto.randomUUID();
const voice = { id: voiceRef, voiceRef, name: '阿莲', providerId: first.providerId, generationAvailable: true, manual: true };
const prompt = ' 停一下 ';
const getPromptSnapshot = () => ({ text: prompt, requestText: prompt, html: prompt });
const components = {
  element: (type, props, ...children) => ({ type, props, children }), Fragment: 'fragment',
  useCreationPromptInteraction: () => ({ getPromptSnapshot, editorRef: { current: {} }, hasContent: true }),
  interjectionLabels: () => [], canUseDubbingVoice, readUsableDubbingVoice, DubbingVoiceModal: 'modal',
};
const choose = (modal, item = voice) => modal.onConfirm(item.id, item.name, 'official', item.source, item);
const body = call => JSON.parse(call.options.body);
test.beforeEach(() => request.setAuthSession({ userId: crypto.randomUUID(), sessionId: crypto.randomUUID() }));

async function workbench(t, snapshot = getPromptSnapshot) {
  const replace = () => {};
  const input = await hookFixture('../../src/components/creation/CreationInputCard.jsx', 'CreationInputCard', {
    ...components, ...parameters, ...mediaFormats, ...drafts, selectWorkbenchModel, migrateWorkbenchDraft, resolveWorkbenchDraft,
    useCreationPromptInteraction: () => ({ ...components.useCreationPromptInteraction(), handleInput() {}, getPromptSnapshot: snapshot }),
    getAuthRequestSignal: request.getAuthRequestSignal, legacyDubbingPrompt: value => value,
    useWorkbenchReferences: () => ({ items: [], replace }), useWorkbenchVideoCapabilities: () => ({}),
    CreationInputSurface: 'surface', DubbingParameterSettings: 'params', TextButton: 'button',
  });
  const overlays = await hookFixture('../../src/components/creation/CreationInputOverlays.jsx', 'CreationInputOverlays', {
    ...components, CreationAssetPickerModal: 'assets',
  });
  t.after(input.unmount);
  const render = (catalog = models) => {
    const { props } = input.render({
      genType: 'dubbing', apiConfigured: true, modelDirectory: { models: catalog },
      onSubmit: async (type, prepare) => {
        assert.equal(type, 'audio');
        return apiSubmitWorkbenchAudio({ ...await prepare(), requestId: crypto.randomUUID() });
      },
    });
    return { ...props, modal: overlays.render(props.overlays).children.find(node => node.type === 'modal').props };
  };
  render();
  await flush();
  return render;
}

test('工作台同卡换型保留音色，跨卡或删除当前音色后先补选，模型和音色只提交各自引用', async t => {
  const calls = mockFetch([{ jobId: crypto.randomUUID() }]);
  const render = await workbench(t);
  assert.equal(render().modal.providerId, first.providerId);
  choose(render().modal);
  render().controls.onModelChange(second.modelRef);
  assert.equal(render().upload.voiceId, voiceRef);
  await render().send.onClick();
  assert.equal(calls[0].url, '/api/v1/audio/jobs');
  assert.deepEqual(body(calls[0]), { requestId: body(calls[0]).requestId, mode: 'standard', modelRef: second.modelRef,
    voiceRef, text: prompt, parameters: {} });
  render().controls.onModelChange(other.modelRef);
  await render().send.onClick();
  assert.equal(render().modal.open, true);
  assert.equal(render().modal.currentVoice, undefined);
  const next = { ...voice, id: 'next', voiceRef: 'next', providerId: other.providerId };
  choose(render().modal, next);
  render().modal.onDeleted(voiceRef);
  assert.equal(render().upload.voiceId, next.id);
  render().modal.onDeleted(next.id);
  assert.equal(render().upload.voiceId, undefined);
  await render().send.onClick();
  assert.equal(calls.length, 1);
});

test('工作台草稿重读当前音色，旧卡停用、恢复后跨卡与 OneLink 登记限制都不沿用旧音色', async t => {
  const scope = drafts.captureCreationDraftScope();
  await drafts.saveCreationDraft('dubbing', { voiceRef, prompt, parameters: { pitch: 0 }, references: [] }, scope);
  const calls = mockFetch([voice]);
  const render = await workbench(t);
  assert.equal(render().upload.voiceId, voiceRef);
  assert.equal(render([other]).upload.voiceId, undefined);
  await render([other]).send.onClick();
  assert.equal(render([other]).modal.open, true);
  assert.equal(render([]).send.disabled, true);
  await render([]).send.onClick();
  const bound = { voiceRef, generationAvailable: true, registrationModelRef: registered.modelRef };
  render().controls.onModelChange(registered.modelRef);
  choose(render().modal, bound);
  assert.equal(render().upload.voiceId, voiceRef);
  render().controls.onModelChange(oneLink.modelRef);
  assert.equal(render().upload.voiceId, undefined);
  assert.deepEqual(calls.map(call => call.url), ['/api/v1/audio/voices/' + voiceRef]);
});

test('工作台恢复草稿以详情的可用性为准，不使用旧选择伪造资格', async t => {
  const scope = drafts.captureCreationDraftScope();
  await drafts.saveCreationDraft('dubbing', { modelRef: first.modelRef, voiceRef, prompt, parameters: {} }, scope);
  const calls = mockFetch([{ ...voice, generationAvailable: false }]);
  const render = await workbench(t);
  assert.equal(render().modal.currentVoice, undefined);
  await render().send.onClick();
  assert.equal(render().modal.open, true);
  assert.deepEqual(calls.map(call => call.url), ['/api/v1/audio/voices/' + voiceRef]);
});

test('画布同卡保留、停用切卡补选、删除清空，隐藏效果且请求仅带实际支持的配音参数', async t => {
  let catalog = models, draft = {};
  const node = { type: 'audio', id: 'a', data: {} };
  const generated = [];
  const controls = await hookFixture('../../src/components/canvas/UseCanvasMediaControls.js', 'useCanvasMediaControls', {
    ...parameters, useMemo: compute => compute(), useCreationParamsState: () => ({ dubbingPitch: 0 }),
    useWorkbenchModelDirectory: () => ({ models: catalog }), useWorkbenchVideoCapabilities: () => ({}),
  });
  const panel = await hookFixture('../../src/components/canvas/CanvasAudioCreationPanel.jsx', 'CanvasAudioCreationPanel', {
    ...components, ComposerSurface: 'surface', Button: 'button', CreationPromptEditor: 'editor', CanvasMediaControls: 'models',
    CreationDubbingAdvancedToolbar: 'actions', CreationDubbingParams: 'params', CreationSendButton: 'send',
    MutationObserver: class { observe() {} disconnect() {} },
  });
  t.after(panel.unmount);
  const render = item => {
    const tree = panel.render({ nodeId: node.id, prompt, expanded: true, draft, onDraftChange: change => { draft = change(draft); },
      controls: controls.render('audio', item.modelRef, undefined, true), onGenerate: input => generated.push(input) });
    const [actions, row] = tree.children[0].props.toolbar.children;
    return { modal: tree.children.find(child => child?.type === 'modal').props, send: row.children[1].props,
      params: row.children[0].children[1].props, actions: actions.children[0].props };
  };
  const before = render(first);
  await flush();
  assert.equal(before.params.effectSpec, null);
  assert.equal(before.actions.showEmotion, false);
  assert.equal(before.actions.showPause, false);
  assert.equal(before.actions.showInterjections, false);
  before.send.onClick();
  choose(render(first).modal);
  assert.equal(generated.length, 0);
  assert.equal(render(second).modal.currentVoice, voiceRef);
  render(second).send.onClick();
  const execution = buildCanvasExecution(node, [node], generated[0]);
  const calls = mockFetch([{}]);
  await apiCreateCanvasExecution(crypto.randomUUID(), { ...execution, nodeId: node.id, baseRevision: 0, expectedOutputVersion: 0 });
  assert.equal(body(calls[0]).modelRef, second.modelRef);
  assert.deepEqual(body(calls[0]).parameters, { voiceRef, text: prompt, parameters: { pitch: 0 } });
  catalog = [other];
  assert.equal(render(first).modal.currentVoice, undefined);
  assert.equal(render(first).send.disabled, true);
  render(first).send.onClick();
  assert.equal(render(first).modal.open, false);
  render(other).send.onClick();
  assert.equal(render(other).modal.open, true);
  choose(render(other).modal, { ...voice, providerId: other.providerId });
  render(other).modal.onDeleted(voiceRef);
  assert.equal(draft.voice, null);
  render(first).send.onClick();
  assert.equal(generated.length, 1);
});

test('分镜受理前 409 直接展示具体镜头及角色，不留下待查任务或自动重发', async t => {
  const [projectId, episodeId, ownerId, shotId] = Array.from({ length: 4 }, () => crypto.randomUUID());
  const message = '镜头 3 的角色“阿莲”音色与配音模型不匹配，请重新选择音色';
  const hook = await hookFixture('../../src/hooks/useDramaShotMedia.js', 'useDramaShotMedia', {
    ...tasks, getAuthRequestSignal: request.getAuthRequestSignal, showGlobalToast,
  });
  const state = hook.render({ projectId, episodeId, ownerId, apply: () => assert.fail('不应合入未受理的候选') });
  t.after(() => { hook.unmount(); useToastStore.getState().hideToast(); });
  await flush();
  const calls = mockFetch([{ items: [first, other], defaultModelRef: other.modelRef }, () =>
    Response.json({ error: { code: 'SHOT_VOICE_MODEL_MISMATCH', message, requestId: 'fixture' } }, { status: 409 })]);
  const source = await readFile(new URL('../src/pages/StoryboardPage.jsx', import.meta.url), 'utf8');
  const handler = source.slice(source.indexOf('  function generateShotAudio('), source.indexOf('  async function generateShotVisual('));
  const env = { archived: false, isGenerating: false, flushCreationFormSave: async () => ({ revision: 3 }),
    getLatestShot: () => ({ revision: 2 }), shotMediaTasks: state, apiListWorkbenchAudioModels };
  const generate = new Function(...Object.keys(env), handler + '\nreturn generateShotAudio;')(...Object.values(env));
  generate({ id: shotId });
  await flush();
  assert.deepEqual(calls.map(call => call.url), ['/api/v1/audio/models?operation=tts', '/api/v1/drama-shots/' + shotId + '/audio-generations']);
  assert.deepEqual(body(calls[1]), { requestId: body(calls[1]).requestId, baseRevision: 3, modelRef: other.modelRef });
  const { toast } = useToastStore.getState();
  assert.deepEqual([toast.type, toast.message], ['error', message]);
  assert.deepEqual(tasks.getDramaShotMediaTasks(projectId, episodeId, ownerId), []);
});

function descendants(node) {
  if (Array.isArray(node)) return node.flatMap(descendants);
  return node?.type ? [node, ...descendants(node.children)] : [];
}

for (const replaceVoice of [false, true]) test(`删除同镜共用音色，${replaceVoice ? '关闭重开后手动重选' : '直接确认再重开'}，仅确定时整组提交`, async t => {
  const { dramaShotFieldChanges } = await import('../src/utils/DramaShotFields.js');
  const { apiPatchDramaShot } = await import('../src/api/dramaStoryboard.js');
  const chars = [{ id: 'role-a', name: '阿莲' }, { id: 'role-b', name: '小王' }];
  const defaults = { 'role-a': { voice_id: voiceRef }, 'role-b': { voice_id: 'other' } };
  const shot = { id: crypto.randomUUID(), params: {}, mainRefs: [] };
  const calls = mockFetch([{}]);
  const changed = [];
  let patch;
  const col = await hookFixture('../../src/components/storyboard/NarrationCol.jsx', 'NarrationCol', {
    ...components, NarrationAddButton: 'add', NarrationItem: 'item', VoiceDubModal: 'dialog',
  });
  const openDialog = () => hookFixture('../../src/components/storyboard/VoiceDubModal.jsx', 'VoiceDubModal', {
    ...components, createPortal: node => node, document: { body: {} }, Select: 'role', Button: 'button', TextField: 'input',
  });
  let dialog = await openDialog();
  t.after(() => { col.unmount(); dialog.unmount(); });
  const audioByVoice = { other: { url: 'playback.mp3' } };
  const props = { chars, globalVoiceParams: defaults, onVoiceChange: () => assert.fail('不应修改角色默认音色'),
    segments: [{ role: '阿莲', subjectId: 'role-a', lines: prompt, voiceRef }, { role: '阿莲', lines: '等等', voiceRef, speed: 1.1 },
      { role: '小王', lines: '走吧', voiceRef: 'other', audioByVoice }],
    onChange: segments => {
      const fields = dramaShotFieldChanges({ ...shot, narration: { segments: props.segments } }, { ...shot, narration: { segments } });
      patch = apiPatchDramaShot(shot.id, { baseRevision: 3, fields });
      props.segments = segments;
      changed.push(segments);
    } };
  const column = () => descendants(col.render(props));
  column().find(node => node.type === 'item').props.onEdit();
  const render = () => {
    const tree = descendants(dialog.render(column().find(node => node.type === 'dialog').props));
    return { field: tree.find(node => node.type.name === 'VoiceField').props,
      modal: tree.find(node => node.type === 'modal').props, role: tree.find(node => node.type === 'role').props,
      cancel: tree.find(node => node.type === 'button' && node.children.includes('取消')).props.onClick,
      confirm: tree.find(node => node.type === 'button' && node.children.includes('确定')).props.onClick };
  };
  render().field.onClick();
  choose(render().modal);
  render().field.onClick();
  render().modal.onDeleted('unrelated');
  assert.equal(render().field.voice.voice_name, voice.name);
  render().modal.onDeleted(voiceRef);
  render().modal.onClose();
  assert.equal(render().modal.currentVoice, null);
  assert.equal(render().field.voice, null);
  assert.deepEqual(changed, []);
  const reopen = async () => {
    dialog.unmount();
    assert.equal(column().some(node => node.type === 'dialog'), false);
    column().find(node => node.type === 'item').props.onEdit();
    dialog = await openDialog();
    assert.equal(render().field.voice, null);
  };
  if (replaceVoice) {
    render().role.onChange('role-b');
    assert.equal(render().field.voice.voice_id, 'other');
    render().role.onChange('role-a');
    assert.equal(render().field.voice, null);
    render().cancel();
    await reopen();
    render().field.onClick();
    choose(render().modal, { id: 'replacement', name: '新音色' });
  }
  assert.deepEqual(calls, []);
  await render().confirm();
  await patch;
  if (!replaceVoice) await reopen();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, '/api/v1/drama-shots/' + shot.id);
  assert.equal(calls[0].options.method, 'PATCH');
  assert.deepEqual(changed[0].map(row => [row.lines, row.voiceRef]),
    [[prompt, replaceVoice ? 'replacement' : null], ['等等', null], ['走吧', 'other']]);
  assert.deepEqual(body(calls[0]).dialogues, [
    { speaker: '阿莲', text: prompt, subjectId: 'role-a', ...(replaceVoice ? { voiceRef: 'replacement' } : {}) },
    { speaker: '阿莲', text: '等等', speed: 1.1 }, { speaker: '小王', text: '走吧', voiceRef: 'other' },
  ]);
  assert.equal(changed[0][2].audioByVoice, audioByVoice);
  assert.equal(column().find(node => node.type === 'audio').props.src, 'playback.mp3');
  assert.equal(defaults['role-a'].voice_id, voiceRef);
});

for (const late of [false, true]) test(`主体删除音色后${late ? '迟到的绑定回执不恢复旧名称' : '更新同一引用的名称'}，仅手动解绑才清空绑定`, async t => {
  const { apiUpdateSubject } = await import('../src/api/subject.js');
  const { normalizeSubjects } = await import('../src/utils/subjectAdapter.js');
  const ownerId = request.getAuthSessionUserId(), projectId = crypto.randomUUID();
  const role = { id: crypto.randomUUID(), kind: 'character', name: '阿莲', voiceRef, revision: 3 };
  const otherRole = { ...role, id: crypto.randomUUID(), name: '小王', voiceRef: 'other' };
  let chars = [role, otherRole];
  const delayed = deferred();
  const revision = late ? 4 : 3;
  const calls = mockFetch([...(late ? [() => delayed.promise] : []), { ...role, voiceRef: null, revision: revision + 1 }]);
  const page = await hookFixture('../../src/pages/SubjectPage.jsx', 'SubjectPage', {
    ...components, apiUpdateSubject, normalizeSubjects, getAuthSessionGeneration: request.getAuthSessionGeneration,
    useLayoutEffect: run => run(), useMemo: compute => compute(), useAvailableModels: () => ({ models: [] }),
    normalizeSubjectImageModels: () => [], useDramaSubjectTasks: () => ({ active: {}, outcomes: {} }),
    SubjectWorkspace: 'workspace', SubjectEmptyIcons: {}, showGlobalToast() {},
    apiGetVoices: async () => [{ voice_id: voiceRef, name: voice.name }, { voice_id: 'other', name: '别的声音' }],
  });
  const grid = await hookFixture('../../src/components/subject/SubjectGrid.jsx', 'SubjectGrid', {
    ...components, SubjectCard: 'card', AddSubjectCard: 'add',
  });
  t.after(() => { page.unmount(); grid.unmount(); });
  const render = () => {
    const tree = page.render({ ownerId, projectId, chars, onCharsChange: update => { chars = update(chars); } });
    const cards = descendants(grid.render(tree.props.gridProps)).filter(node => node.type === 'card');
    return { role: cards.find(node => node.props.name === role.name).props, other: cards.find(node => node.props.name === otherRole.name).props,
      modal: tree.children.find(node => node?.type === 'modal')?.props };
  };
  render().role.onVoiceClick();
  await flush();
  assert.equal(render().role.voiceName, voice.name);
  const binding = late && choose(render().modal);
  if (late) await flush();
  render().modal.onDeleted(voiceRef);
  if (late) {
    assert.deepEqual(body(calls[0]), { baseRevision: 3, voiceRef });
    delayed.resolve(Response.json({ ...role, revision }));
    await binding;
  } else {
    render().modal.onClose();
  }
  assert.equal(render().role.voiceName, '音色已删除');
  assert.equal(render().role.voice, voiceRef);
  assert.equal(render().other.voiceName, '别的声音');
  render().role.onVoiceClick();
  assert.equal(render().modal.currentVoice, null);
  render().modal.onClose();
  assert.equal(calls.length, late ? 1 : 0);
  await render().role.onVoiceRemove();
  assert.equal(calls.length, late ? 2 : 1);
  assert.equal(calls.at(-1).options.method, 'PATCH');
  assert.deepEqual(body(calls.at(-1)), { baseRevision: revision, voiceRef: null });
  assert.equal(render().role.voice, null);
});

test('平台音色优先按完整集合判断，空集合不退回旧登记或同名型号', () => {
  const managed = { generationAvailable: true, modelRefs: [oneLink.modelRef, registered.modelRef], registrationModelRef: 'old' };
  assert.equal(canUseDubbingVoice(managed), true);
  assert.equal(canUseDubbingVoice(managed, registered.modelRef), true);
  assert.equal(canUseDubbingVoice(managed, 'old'), false);
  assert.equal(canUseDubbingVoice({ ...managed, modelRefs: [] }), false);
  assert.equal(canUseDubbingVoice({ ...managed, modelRefs: [] }, 'old'), false);
  assert.equal(canUseDubbingVoice({ ...managed, available: false }, oneLink.modelRef), false);
  assert.equal(canUseDubbingVoice({ generationAvailable: true }, oneLink.modelRef), true);
  assert.equal(canUseDubbingVoice(voice, first.modelRef, other.providerId), false);
});

test('工作台草稿甲乙可切换，丙保留草稿并阻止，重新提交前下架不创建任务', async t => {
  const managed = { voiceRef, name: '播报', generationAvailable: true, modelRefs: [oneLink.modelRef, registered.modelRef] };
  await drafts.saveCreationDraft('dubbing', { modelRef: oneLink.modelRef, voiceRef, prompt, parameters: {} }, drafts.captureCreationDraftScope());
  const calls = mockFetch([managed, managed, { jobId: crypto.randomUUID() }, { ...managed, modelRefs: [] }]);
  const render = await workbench(t);
  assert.equal(render().modal.currentVoice, voiceRef);
  render().controls.onModelChange(registered.modelRef);
  assert.equal(render().modal.currentVoice, voiceRef);
  await render().send.onClick();
  assert.equal(body(calls[2]).modelRef, registered.modelRef);
  assert.equal(body(calls[2]).voiceRef, voiceRef);
  render().controls.onModelChange(first.modelRef);
  await render().send.onClick();
  assert.equal(render().modal.open, true);
  assert.equal(render().modal.currentVoice, undefined);
  render().modal.onClose();
  render().controls.onModelChange(oneLink.modelRef);
  assert.equal(render().modal.currentVoice, voiceRef);
  await assert.rejects(render().send.onClick(), /不可用/);
  assert.deepEqual(calls.map(call => call.options.method ?? 'GET'), ['GET', 'GET', 'POST', 'GET']);
});

test('画布官方选声记录原型号，默认值变化或原型号消失时不可自动换成另一个兼容型号', async () => {
  let catalog = [oneLink, registered];
  const controls = await hookFixture('../../src/components/canvas/UseCanvasMediaControls.js', 'useCanvasMediaControls', {
    ...parameters, useMemo: compute => compute(), useCreationParamsState: () => ({}),
    useWorkbenchModelDirectory: () => ({ models: catalog, defaultModel: registered }), useWorkbenchVideoCapabilities: () => ({}),
  });
  const render = selected => controls.render('audio', selected, undefined, true, undefined, undefined, oneLink.modelRef);
  assert.equal(render('').model, oneLink.modelRef);
  assert.equal(render(registered.modelRef).model, registered.modelRef);
  catalog = [registered];
  assert.equal(controls.render('audio', oneLink.modelRef, undefined, true).model, undefined);
  assert.equal(controls.render('audio', registered.modelRef, undefined, true).model, registered.modelRef);
  assert.equal(render('').model, undefined);
  assert.equal(render(oneLink.modelRef).model, undefined);
  assert.equal(render(registered.modelRef).model, registered.modelRef);
});

test('画布保留同一官方音色，已知错配与发送前最新下架均不会执行', async t => {
  const managed = { id: voiceRef, voiceRef, name: '新闻', generationAvailable: true, modelRefs: [oneLink.modelRef, registered.modelRef] };
  const calls = mockFetch([managed, { ...managed, modelRefs: [] }]);
  const generated = [];
  const panel = await hookFixture('../../src/components/canvas/CanvasAudioCreationPanel.jsx', 'CanvasAudioCreationPanel', {
    ...components, ComposerSurface: 'surface', Button: 'button', CreationPromptEditor: 'editor', CanvasMediaControls: 'models',
    CreationDubbingAdvancedToolbar: 'actions', CreationDubbingParams: 'params', CreationSendButton: 'send',
    MutationObserver: class { observe() {} disconnect() {} },
  });
  t.after(panel.unmount);
  const render = model => {
    const controls = { model, options: [oneLink, registered, first].map(entry => ({ value: entry.modelRef })) };
    const tree = panel.render({ nodeId: 'a', controls, prompt, draft: { voice: managed }, onDraftChange() {},
      onGenerate: input => generated.push(input) });
    return { send: tree.children[0].props.toolbar.children[1].children[1].props.onClick,
      modal: tree.children.find(node => node?.type === 'modal').props };
  };
  assert.equal(render(oneLink.modelRef).modal.currentVoice, voiceRef);
  await render(registered.modelRef).send();
  assert.equal(generated[0].model, registered.modelRef);
  assert.equal(generated[0].params.voiceRef, voiceRef);
  await render(first.modelRef).send();
  assert.equal(render(first.modelRef).modal.open, true);
  await render(oneLink.modelRef).send();
  assert.equal(generated.length, 1);
  assert.equal(calls.length, 2);
});

test('失效的角色、旁白和逐句指定保持绑定并允许重选，缺试听只禁用播放', async t => {
  const { apiGetAudioVoice } = await import('../src/api/voices.js');
  const detail = { voiceRef, name: '新闻', generationAvailable: true, modelRefs: [] };
  const calls = mockFetch([detail]);
  const field = await hookFixture('../../src/components/storyboard/VoiceDubModal.jsx', 'VoiceField', {
    ...components, Button: 'button', apiGetAudioVoice, getAuthSessionGeneration: request.getAuthSessionGeneration,
    getVoicePreviewState: () => ({ key: '' }), subscribeVoicePreviewState() {}, stopVoicePreview() {},
  });
  t.after(field.unmount);
  let reselect = false;
  const props = { voice: { voice_id: voiceRef, voice_name: '快照', voice_preview_url: '/old' }, onClick: () => { reselect = true; } };
  field.render(props);
  await flush();
  const nodes = descendants(field.render(props));
  assert.equal(nodes.some(node => node.children.includes('音色不可用，请重选')), true);
  assert.equal(nodes.find(node => node.props?.title === '暂无试听音频').props.disabled, true);
  nodes.find(node => node.children.includes('重选')).props.onClick();
  assert.equal(reselect, true);
  assert.equal(props.voice.voice_id, voiceRef);
  assert.equal(calls.length, 1);
  const grid = await hookFixture('../../src/components/subject/SubjectGrid.jsx', 'SubjectGrid', {
    ...components, SubjectCard: 'card', AddSubjectCard: 'add',
  });
  const old = { activeTab: 'char', chars: [{ id: 'role', voice_name: '旧名称', voice_preview_url: '/old' }],
    charVoices: { role: voiceRef }, voiceList: [] };
  const role = descendants(grid.render(old)).find(node => node.type === 'card').props;
  assert.equal(role.voiceName, '音色不可用，请重选');
  assert.equal(role.voicePreviewUrl, undefined);
  assert.equal(role.voice, voiceRef);
});

test('甲乙都可用时，工作台仍冻结点击时的台词，不把音色校验期间的下一句发送或清空', async t => {
  const managed = { voiceRef, generationAvailable: true, modelRefs: [oneLink.modelRef, registered.modelRef] };
  const scope = drafts.captureCreationDraftScope();
  await drafts.saveCreationDraft('dubbing', { modelRef: oneLink.modelRef, voiceRef, prompt, parameters: {} }, scope);
  const delayed = deferred();
  const calls = mockFetch([managed, () => delayed.promise, { jobId: crypto.randomUUID() }]);
  let content = prompt;
  const render = await workbench(t, () => ({ text: content, requestText: content, html: content }));
  const sending = render().send.onClick();
  await flush();
  assert.equal(calls.length, 2);
  content = '下一句';
  render().prompt.onInput();
  render();
  delayed.resolve(Response.json(managed));
  await sending;
  assert.equal(body(calls[2]).text, prompt);
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal((await drafts.readCreationDraft('dubbing', scope)).prompt, '下一句');
});

test('修改旧台词只发送原说话人和原角色引用，明确换人时才提交新 ID', async t => {
  const { dramaShotFieldChanges } = await import('../src/utils/DramaShotFields.js');
  const { apiPatchDramaShot } = await import('../src/api/dramaStoryboard.js');
  const chars = [{ id: 'a', name: '阿莲' }, { id: 'b', name: '改名后' }];
  const shot = { id: crypto.randomUUID(), params: {}, mainRefs: [] };
  const calls = mockFetch([{}, {}, {}]);
  let patch;
  const col = await hookFixture('../../src/components/storyboard/NarrationCol.jsx', 'NarrationCol', {
    ...components, NarrationAddButton: 'add', NarrationItem: 'item', VoiceDubModal: 'dialog',
  });
  t.after(() => col.unmount());
  const props = { chars, segments: [
    { role: '阿莲', lines: '旧句', voiceRef }, { role: '改名前', subjectId: 'b', lines: '另一句', voiceRef },
  ], onChange: segments => {
    const fields = dramaShotFieldChanges({ ...shot, narration: { segments: props.segments } }, { ...shot, narration: { segments } });
    patch = apiPatchDramaShot(shot.id, { baseRevision: 3, fields });
    props.segments = segments;
  } };
  const column = () => descendants(col.render(props));
  async function edit(index, text, nextRole) {
    const dialog = await hookFixture('../../src/components/storyboard/VoiceDubModal.jsx', 'VoiceDubModal', {
      ...components, createPortal: node => node, document: {}, Select: 'role', Button: 'button', TextField: 'input',
    });
    column().filter(node => node.type === 'item')[index].props.onEdit();
    const render = () => descendants(dialog.render(column().find(node => node.type === 'dialog').props));
    if (nextRole) render().find(node => node.type === 'role').props.onChange(nextRole);
    render().find(node => node.props?.label === '台词').props.onChange({ target: { value: text } });
    await render().find(node => node.type === 'button' && node.children.includes('确定')).props.onClick();
    await patch;
    dialog.unmount();
    assert.equal(calls.at(-1).options.method, 'PATCH');
    return body(calls.at(-1)).dialogues;
  }
  const original = { speaker: '阿莲', text: '新句', voiceRef };
  const renamed = { speaker: '改名前', subjectId: 'b', text: '另一句', voiceRef };
  assert.deepEqual(await edit(0, '新句'), [original, renamed]);
  renamed.text = '改另一句';
  assert.deepEqual(await edit(1, renamed.text), [original, renamed]);
  assert.deepEqual(await edit(0, '换角色', 'b'), [{ speaker: '改名后', subjectId: 'b', text: '换角色' }, renamed]);
});
