import { trackProjectWrite } from '../src/api/projectWriteTracker.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = file => readFileSync(new URL('../src/' + file, import.meta.url), 'utf8')
  .replace(/^import .*;$/gm, '').replaceAll('export ', '').replace('import.meta.env.VITE_API_BASE_URL', 'undefined');
const run = (source, env, result) => new Function(...Object.keys(env), source + '\nreturn ' + result)(...Object.values(env));
const modal = read('components/storyboard/VoiceDubModal.jsx');
const column = read('components/storyboard/NarrationCol.jsx');
const selection = modal.slice(modal.indexOf('  const [speaker, setSpeaker]'), modal.indexOf('  const handleVoiceFieldClick'));
const write = column.slice(column.indexOf('  function handleConfirm'), column.indexOf('  function handleDelete'));
const chars = [{ id: 'a', name: '角色' }, { id: 'b', name: '角色' }];
const globalVoices = new Map([['b', 'subject-voice'], ['旁白', 'narrator-voice']]);
const chosen = initialData => run(selection, { initialData, chars, globalVoices, useState: value => [value] }, 'currentVoiceId');

test('分镜不把主体 ID 或台词 ID 当作音色，明确指定的音色优先于默认值', () => {
  assert.equal(chosen({ id: 'subject-id', name: '角色' }), undefined);
  assert.equal(chosen({ id: 'line-id', lines: '台词', voice_id: null }), undefined);
  assert.equal(chosen({ id: 'subject-id', voice_id: 'voice-ref' }), 'voice-ref');
  assert.equal(chosen({ role: '旁白', voiceRef: 'stable', voice_id: 'legacy' }), 'stable');
  assert.equal(chosen({ role: '旁白' }), 'narrator-voice');
  assert.equal(chosen({ role: '角色', subject_id: 'b' }), 'subject-voice');
  assert.equal(chosen({ role: '角色', subject_id: 'a' }), undefined);
  assert.equal(chosen({ role: '角色', subject_id: 'missing' }), undefined);
  assert.equal(chosen({ role: '角色' }), undefined);
});

test('编辑台词时不把默认音色固化到台词，保留台词的角色身份、语速和情绪', () => {
  const original = { id: 'line-id', lines: '旧', role: '角色', subject_id: 'missing', speed: 1.2, emotion: 'happy' };
  let saved;
  const confirm = run(write, { list: [original], editingIdx: 0, onChange: value => { saved = value[0]; } }, 'handleConfirm');
  confirm({ role: '角色', voiceRef: null, lines: '新' });
  assert.deepEqual(saved, { lines: '新', role: '角色', role_type: 'subject', subject_id: 'missing',
    speed: 1.2, emotion: 'happy', voice_id: null });
  confirm({ role: '旁白', voiceRef: 'ref', lines: '旁白台词' });
  assert.equal(saved.subject_id, null);
  assert.equal(saved.voice_id, 'ref');
});

const voiceSource = read('api/voices.js');
const voices = requestJson => run(voiceSource.slice(voiceSource.indexOf('const AUDIO_VOICES'),
  voiceSource.indexOf('function normalizeLegacyVoice')), { requestJson }, '{ apiGetAudioVoice, apiResolveVoicePreview }');

test('按所选音色查姓名和试听资产，只通过资产详情 GET 接收本人试听地址', async () => {
  const calls = [];
  const api = voices(async (url, options) => {
    calls.push([url, options]);
    return calls.length === 1 ? { voiceRef: 'ref', name: '女声', previewAssetId: 'sample' }
      : { assetId: 'sample', playbackUrl: '/signed', downloadUrl: '/download' };
  });
  const { signal } = new AbortController();
  const voice = await api.apiGetAudioVoice('ref', { signal });
  assert.equal(voice.name, '女声');
  assert.equal(await api.apiResolveVoicePreview(voice.previewAssetId, { signal }), '/signed');
  assert.deepEqual(calls, [['/api/v1/audio/voices/ref', { signal }], ['/api/v1/assets/sample', { signal }]]);
  await assert.rejects(voices(() => ({ voiceRef: 'other', name: '另一个' })).apiGetAudioVoice('ref'), /音色响应/);
  await assert.rejects(voices(() => ({ assetId: 'other', playbackUrl: '/wrong' })).apiResolveVoicePreview('sample'), /试听/);
  await assert.rejects(voices(() => ({ assetId: 'sample', downloadUrl: '/file' })).apiResolveVoicePreview('sample'), /试听/);
});

function storyboard(requestJson, apiUpdateSubject, shared = chars) {
  const env = { trackProjectWrite, requestJson, getAuthSessionGeneration: () => 1, assertAuthSessionGeneration() {},
    invalidate() {}, K: { projectsPrefix: () => 'projects', project: id => id } };
  const project = run(read('api/project.js'), env, '{ apiGetProjectRecord, apiUpdateProjectRecord }');
  const state = [], lifetime = {}, toasts = [];
  let index, cleanup;
  const render = run(read('hooks/useStoryboardVoices.js'), {
    ...env, ...project, apiUpdateSubject, showGlobalToast: (...args) => toasts.push(args),
    useRef: () => lifetime, useCallback: fn => fn, useMemo: fn => fn(),
    useEffect: effect => { cleanup ??= effect(); },
    useState: initial => {
      const i = index++;
      state[i] ??= initial;
      return [state[i], next => { state[i] = typeof next === 'function' ? next(state[i]) : next; }];
    },
  }, 'useStoryboardVoices');
  return {
    page: () => { index = 0; return render('p', shared, update => { shared = update(shared); }); },
    subjects: () => shared, unmount: () => cleanup(), toasts,
  };
}

const afterRead = () => new Promise(resolve => setImmediate(resolve));
test('项目读写不解析封面，旁白 PATCH 提交上一次已读修订；同名角色保存按主体 ID 隔离', async () => {
  const calls = [];
  const h = storyboard((url, options) => {
    calls.push([url, options]);
    return { id: 'p', revision: calls.length, coverAssetId: 'cover', narratorVoiceRef: options.body?.narratorVoiceRef ?? 'old' };
  }, async (projectId, id, data) => {
    assert.deepEqual([projectId, id, data], ['p', 'b', { voiceRef: 'new-role' }]);
    return { id, ...data };
  });
  h.page();
  await afterRead();
  assert.equal(h.page().globalVoiceParams.get('旁白'), 'old');
  assert.equal(await h.page().handleStoryboardVoiceChange('旁白', 'new'), true);
  assert.equal(h.page().globalVoiceParams.get('旁白'), 'new');
  assert.equal(await h.page().handleStoryboardVoiceChange('旁白', 'last'), true);
  assert.equal(await h.page().handleStoryboardVoiceChange('角色', 'new-role', chars[1]), true);
  assert.equal(h.page().globalVoiceParams.get('a'), undefined);
  assert.equal(h.page().globalVoiceParams.get('b'), 'new-role');
  const signal = calls[0][1].signal;
  assert.deepEqual(calls, [
    ['/api/v1/drama-projects/p', { signal }],
    ['/api/v1/drama-projects/p', { signal, method: 'PATCH', body: { baseRevision: 1, narratorVoiceRef: 'new' } }],
    ['/api/v1/drama-projects/p', { signal, method: 'PATCH', body: { baseRevision: 2, narratorVoiceRef: 'last' } }],
  ]);
  h.unmount();
  assert.equal(signal.aborted, true);
});

test('旁白冲突保留原音色，不自动重试；再次手动保存先重读修订', async () => {
  const calls = [];
  const h = storyboard((url, { body }) => {
    calls.push(body);
    if (calls.length === 2) throw Object.assign(new Error('冲突'), { status: 409 });
    return { id: 'p', revision: calls.length, narratorVoiceRef: body?.narratorVoiceRef ?? 'old' };
  });
  h.page();
  await afterRead();
  assert.equal(await h.page().handleStoryboardVoiceChange('旁白', 'new'), false);
  assert.equal(calls.length, 2);
  assert.equal(h.page().globalVoiceParams.get('旁白'), 'old');
  assert.equal(await h.page().handleStoryboardVoiceChange('旁白', 'new'), true);
  assert.deepEqual(calls[3], { baseRevision: 3, narratorVoiceRef: 'new' });
});

test('离开页面后的迟到保存结果不能覆盖音色或弹出成功提示', async () => {
  let finish;
  const h = storyboard((url, { body }) => body ? new Promise(resolve => { finish = resolve; })
    : { id: 'p', revision: 1, narratorVoiceRef: 'old' });
  h.page();
  await afterRead();
  const pending = h.page().handleStoryboardVoiceChange('旁白', 'new');
  await afterRead();
  h.unmount();
  finish({ id: 'p', revision: 2, narratorVoiceRef: 'new' });
  assert.equal(await pending, false);
  assert.equal(h.page().globalVoiceParams.get('旁白'), 'old');
  assert.deepEqual(h.toasts, []);
});

test('点击试听才签名，切换账号后迟到的试听地址不播放', async () => {
  let generation = 1, finish;
  const played = [], request = {};
  const preview = modal.slice(modal.indexOf('  const handlePreviewClick'), modal.indexOf('  const inputBackground'));
  const click = run(preview, {
    request, previewKey: 'voice', voice: { previewAssetId: 'sample' }, getVoicePreviewState: () => ({}),
    getAuthSessionGeneration: () => generation, session: generation, setLoading() {}, setVoice() {},
    toggleVoicePreview: args => played.push(args), showGlobalToast: message => assert.fail(message),
    apiResolveVoicePreview: id => new Promise(resolve => { assert.equal(id, 'sample'); finish = resolve; }),
  }, 'handlePreviewClick');
  assert.equal(finish, undefined);
  const pending = click({ stopPropagation() {} });
  generation++;
  finish('/late');
  await pending;
  assert.deepEqual(played, []);
});

test('分镜换音色回写共享角色，切回分镜保留结果，解绑不恢复旧音色', async () => {
  const home = read('pages/Home.jsx');
  const storyboardProps = home.slice(home.indexOf('<StoryboardPage'), home.indexOf('/>', home.indexOf('<StoryboardPage')));
  assert.match(storyboardProps, /onCharsChange=\{setSharedChars\}/);
  const project = () => ({ id: 'p', revision: 1 });
  const save = async (_, id, data) => ({ id, ...data });
  const h = storyboard(project, save, [chars[0], {
    ...chars[1], voiceRef: 'old', voice_id: 'old', voice_name: '旧', voice_preview_url: '/old',
  }]);
  assert.equal(h.page().globalVoiceParams.get('b'), 'old');
  assert.equal(await h.page().handleStoryboardVoiceChange('角色', 'new', chars[1]), true);
  h.unmount();
  assert.deepEqual(h.subjects()[1], { ...chars[1], voiceRef: 'new', voice_id: 'new', voice_name: null, voice_preview_url: null });
  const back = storyboard(project, save, h.subjects());
  assert.equal(back.page().globalVoiceParams.get('b'), 'new');
  assert.equal(await back.page().handleStoryboardVoiceChange('角色', null, chars[1]), true);
  assert.equal(back.page().globalVoiceParams.get('b'), null);
  back.unmount();
});

test('离开分镜后旧角色保存回执不写回共享主体', async () => {
  let finish;
  const h = storyboard(() => ({ id: 'p', revision: 1 }), () => new Promise(resolve => { finish = resolve; }));
  const pending = h.page().handleStoryboardVoiceChange('角色', 'new', chars[1]);
  h.unmount();
  finish({ id: 'b', voiceRef: 'new' });
  assert.equal(await pending, false);
  assert.equal(h.subjects(), chars);
});
