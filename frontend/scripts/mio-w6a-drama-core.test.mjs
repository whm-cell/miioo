import { firstFormatIssue } from '../src/utils/MediaInputFormats.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { transformWithOxc } from 'vite';
import { act, createElement } from 'react';
import { createTestViteServer } from './lib/create-test-vite-server.mjs';
import { mountMedia } from './lib/media-dom.mjs';
import { deferred, mockFetch, request, storage } from './lib/mio-contract-harness.mjs';
import { flush, hookFixture } from './lib/workbench-hook-harness.mjs';
import { subjectTaskHarness, record as subjectTaskRecord, taskId as previousSubjectTaskId } from './lib/mio-subject-task-harness.mjs';
import { subjectExtractionHarness } from './lib/mio-subject-extraction-harness.mjs';
import { OUTPAINT_DEFAULT_PROMPT, OUTPAINT_SCENE, SMART_UPSCALE_OPERATION, SMART_UPSCALE_SCENE } from '../src/utils/MediaEditPolicy.js';

const project = await import('../src/api/project.js');
const subject = await import('../src/api/subject.js');
const style = await import('../src/api/user-styles.js');
const dialogue = await import('../src/api/conversations.js');
const { materialFailureMessage } = await import('../src/components/assets/SeedanceMaterialView.js');
const materials = await import('../src/api/liveMaterials.js');
const { dramaCompleted, dramaId, dramaRevision, followDramaWork } = await import('../src/api/dramaRequest.js');
const { buildSubjectEditParams, buildSubjectGenerationParams } = await import('../src/components/subject/SubjectGenerationParams.js');
const { normalizeSubjectImageModels } = await import('../src/components/subject/SubjectModelAdapter.js');
const { mapSubjectImageResponse } = await import('../src/components/subject/SubjectImageMappers.js');
const { dramaDefaultChatModelError } = await import('../src/utils/DramaDefaultChatModel.js');
const { scriptOutlineView, scriptHistoryView } = await import('../src/utils/DramaScriptView.js');
const { openScriptTaskJournal, readOrSubmitScriptTask, readActiveScriptTask } = await import('../src/utils/DramaScriptTasks.js');
const { rememberScriptView, restoreScriptView } = await import('../src/utils/ScriptViewPreference.js');
const { buildEpisodeStatusMap } = await import('../src/utils/episodeStatusAdapter.js');
const { resolveEpisodeSteps } = await import('../src/utils/EpisodeEditingProgress.js');
const { apiResolveAssetDownload } = await import('../src/api/AssetDownloads.js');
const { apiGetModels, resolveEffectiveDefaultModel } = await import('../src/api/config.js');
const { getProviderModelMessage, IMAGE_EDIT_SCENES, isUnsupportedScene, resolvePublicErrorMessage, sceneSourceLabel, WORKBENCH_MASK_EDIT_UNAVAILABLE } = await import('../src/utils/ProviderModelMessages.js');
const { canShowImageEditTool, imageEditToolScene, keepImageEditToolVisible, openImageEditTool, OPEN_ONELINK_CONFIG_EVENT } = await import('../src/components/image-edit/ImageSceneActions.js');
const { showGlobalToast, useToastStore } = await import('../src/stores/toastStore.js');
const { groupProviderModelOptions, toProviderModelOption } = await import('../src/utils/ProviderModelOptions.js');
const { prepareImageEditCommand, resolveImageEditSelection } = await import('../src/api/ImageEdit.js');
const { dispatchSubjectTask } = await import('../src/hooks/useDramaSubjectTasks.js');
const { normalizeSubjects } = await import('../src/utils/subjectAdapter.js');

const uuid = value => `60000000-0000-4000-8000-${String(value).padStart(12, '0')}`;
const projectId = uuid(1), episodeId = uuid(2), itemId = uuid(3), subjectId = uuid(4);
const assetId = uuid(5), candidateId = uuid(6), taskId = uuid(7), opId = uuid(8);
const requestId = uuid(9), ownerId = uuid(10), styleId = uuid(11), conversationId = uuid(12);
const base = `/api/v1/drama-projects/${projectId}`;
const subjectPath = `/api/v1/drama-subjects/${subjectId}`;
const modelRef = 'onelink:model:fixture';
function imageCatalogItem(modelRef, {
  name = '图片模型', allowedSizes = null, defaultSize = null, maxReferenceImages = 0,
  modes = ['generate'], asyncOperations = [],
} = {}) {
  return { modelRef, name, image: {
    runnable: true,
    parameters: { allowedAspectRatios: ['1:1'], allowedSizes, defaultSize, maxN: 1, maxReferenceImages },
    adaptation: { metadata: { image: {
      modes,
      ...(maxReferenceImages > 0 && { references: { maxImages: maxReferenceImages } }),
      ...(asyncOperations.length > 0 && { async: { operations: asyncOperations, maxQueries: 12, maxAgeSeconds: 120 } }),
    } } },
  } };
}
const asJson = (data, status) => Response.json(data, { status });
const requestBody = call => JSON.parse(call.options.body);
const checkCall = (call, url, method, body) => {
  assert.equal(call.url, url);
  assert.equal(call.options.method ?? 'GET', method);
  assert.equal(call.options.credentials, 'include');
  assert.equal(call.options.headers.has('Authorization'), false);
  if (body !== undefined) assert.deepEqual(requestBody(call), body);
  else assert.equal(call.options.body, undefined);
};
const projectRow = (overrides = {}) => ({
  id: projectId, ownerId, name: '样片', description: '', coverAssetId: null,
  narratorVoiceRef: null, aspectRatio: '16:9', visualStyle: `custom:${styleId}`,
  creationMode: 'dialogue', language: 'zh-CN', notes: '', status: 'active', revision: 1,
  createdAt: '2026-12-03T01:00:00.000Z', updatedAt: '2026-12-03T01:00:00.000Z', ...overrides,
});
const episode = {
  id: episodeId, projectId, episodeNumber: 7, title: '集标题', summary: '', text: '手工正文',
  itemId: null, status: 'scripted', revision: 2,
};
const structure = {
  schema: 'mio.drama.structure.v1',
  scriptDesign: {
    storySynopsis: '寻找失踪的人', storyBackground: '雨夜山城',
    worldSetting: '城门夜间关闭', coreConflict: '主角寻找证据，商会销毁线索',
  },
  subjects: [
    { kind: 'character', name: '角色', displayRole: '主角', description: '人物说明' },
    { kind: 'scene', name: '渡口', displayRole: '', description: '城外渡口' },
    { kind: 'prop', name: '纸条', displayRole: '', description: '失踪者留下的纸条' },
  ],
  items: [{
    itemId, title: '集标题', keyPlotPoints: ['雨夜赶路', '发现纸条'],
    characters: ['角色'], scenes: ['渡口'], props: ['纸条'],
    cliffhanger: '主角在雨夜到达渡口时发现了新的线索。', summary: '集摘要', text: '分集正文',
  }],
};
const workspace = (overrides = {}) => ({
  stage: 'draft', text: '这是剧本', revision: 2, conversationId: null, sources: [],
  structure: null, activeTasks: [], ...overrides,
});
const subjectRow = (overrides = {}) => ({
  id: subjectId, projectId, kind: 'character', name: '角色', description: '',
  attributes: { 外观: '棕色头发' }, displayPrompt: '服饰描述', generationMode: 'three_view',
  voiceRef: null, materialId: null, revision: 3, primaryCandidateId: null, ...overrides,
});
const task = (action, state = 'pending', overrides = {}) => ({
  id: taskId, projectId, requestId, baseRevision: 2, action, itemId: null, state, modelRef,
  templateVersion: `drama.${action}@v1`, output: null, observations: null, errorCode: null,
  settledRevision: null, ...overrides,
});

test('场景描述梳理提交单栏范围并重新读取原主体字段', async () => {
  const scene = subjectRow({ kind: 'scene', name: '渡口', description: '旧描述',
    attributes: { atmosphere: '料峭', other: '自定义' }, displayPrompt: '既有图像词' });
  const extracted = { ...scene, description: '渡口的栈板微湿', revision: 4, references: [] };
  const calls = mockFetch([
    () => asJson(task('subject_fields', 'pending', { baseRevision: 3 }), 202),
    task('subject_fields', 'succeeded', { settledRevision: 4 }), extracted,
  ]);
  const accepted = await subject.apiExtractSubjectFields(subjectId, { requestId, baseRevision: 3, modelRef,
    field: 'description', episodeId });
  await subject.apiGetScriptTask(projectId, accepted.id);
  const updated = await subject.apiReadSubject(subjectId);
  checkCall(calls[0], `${subjectPath}/extract-fields`, 'POST', { requestId, baseRevision: 3, modelRef, field: 'description', episodeId });
  checkCall(calls[1], `${base}/tasks/${taskId}`, 'GET');
  checkCall(calls[2], subjectPath, 'GET');
  assert.equal(updated.description, extracted.description);
  assert.deepEqual(updated.attributes, scene.attributes);
  assert.equal(updated.displayPrompt, scene.displayPrompt);
});
const overview = {
  project: projectRow(), script: { hasText: true, revision: 2, stage: 'published' },
  episodes: [{ id: episodeId, projectId, episodeNumber: 7, title: '集标题', summary: '', itemId,
    status: 'scripted', revision: 2, hasScript: true }],
  progress: { episodes: 1, scripted: 1, edited: 0 },
  subjects: { character: { total: 1, finalized: 1 }, scene: { total: 0, finalized: 0 }, prop: { total: 0, finalized: 0 } },
  media: {
    subjects: [{ subjectId, kind: 'character', name: '角色', candidateId, assetId }],
    shots: [{ shotId: uuid(16), episodeId, shotNumber: 1, sortOrder: 0, imageAssetId: null, videoAssetId: uuid(17) }],
    audio: [{ clipId: uuid(18), assetId: uuid(19), episodeId, shotId: uuid(16), dialogueIndex: 0, durationMs: 400 }],
    films: [{ renderId: uuid(20), compositionId: uuid(21), episodeId, assetId: uuid(22), version: 1, completedAt: '2026-12-03T00:00:00Z' }],
  },
};

const compiledComponents = new Map();

async function componentFixture(path, name, inputs = {}) {
  if (!compiledComponents.has(path)) {
    const source = readFileSync(new URL(`../src/${path}.jsx`, import.meta.url), 'utf8')
      .replace(/^import[\s\S]*? from ['"][^'"]+['"];\n/gm, '')
      .replace(/^export (?:default )?function /gm, 'function ')
      .replace(/^export default \w+;$/gm, '');
    const { code } = await transformWithOxc(source, `${path}.jsx`, { jsx: { runtime: 'classic' } });
    compiledComponents.set(path, code);
  }
  const slots = [], effects = [];
  let index = 0;
  const sameDeps = (a, b) => a?.length === b?.length && a?.every((value, i) => Object.is(value, b[i]));
  const environment = {
    React: { createElement: (type, props, ...children) => ({ type, props, children }), Fragment: 'fragment' },
    useState(initial) {
      const slot = index++;
      slots[slot] ??= { value: typeof initial === 'function' ? initial() : initial };
      return [slots[slot].value, update => {
        slots[slot].value = typeof update === 'function' ? update(slots[slot].value) : update;
      }];
    },
    useRef(current) { return slots[index++] ??= { current }; },
    useCallback(callback, deps) {
      const slot = index++;
      if (!sameDeps(slots[slot]?.deps, deps)) slots[slot] = { callback, deps };
      return slots[slot].callback;
    },
    useEffect(effect, deps) {
      const slot = index++;
      if (!sameDeps(slots[slot]?.deps, deps)) effects.push(() => {
        slots[slot]?.cleanup?.();
        slots[slot] = { deps, cleanup: effect() };
      });
    },
    useLayoutEffect(effect, deps) { environment.useEffect(effect, deps); },
    ...inputs,
  };
  const component = new Function(...Object.keys(environment), `${compiledComponents.get(path)}\nreturn ${name};`)(...Object.values(environment));
  return {
    render(props) {
      index = 0;
      const output = component(props);
      while (effects.length) effects.shift()();
      return output;
    },
    unmount() { slots.forEach(slot => slot.cleanup?.()); },
  };
}

const nodes = tree => Array.isArray(tree) ? tree.flatMap(nodes) : tree && typeof tree === 'object'
  ? [tree, ...nodes(tree.children)] : [];
const tags = (...names) => Object.fromEntries(names.map(name => [name, name]));
const findNode = (tree, type, text) => nodes(tree).find(node => node.type === type &&
  (text === undefined || node.children.includes(text)));

test('工作流项目按 Mio 游标翻页，保留实际视图字段并严格处理错误', async () => {
  const copiedId = uuid(32);
  const calls = mockFetch([{ items: [projectRow()], nextCursor: 'opaque+c==' },
    { items: [projectRow({ id: copiedId })], nextCursor: null },
    () => asJson({ error: { code: 'PROJECT_NOT_FOUND', message: '找不到项目', requestId } }, 404)]);
  const items = await project.apiGetWorkflowProjects();
  assert.deepEqual(items.map(item => item.id), [projectId, copiedId]);
  await assert.rejects(project.apiGetProject(projectId), { status: 404, code: 'PROJECT_NOT_FOUND', requestId });
  checkCall(calls[0], '/api/v1/drama-projects?limit=100', 'GET');
  checkCall(calls[1], '/api/v1/drama-projects?limit=100&cursor=opaque%2Bc%3D%3D', 'GET');
  checkCall(calls[2], base, 'GET');
});

test('首页视口签发封面仅在当前列表内去重，提前 30 秒重签，切号和换封面丢弃旧回执', async t => {
  const server = await createTestViteServer({ server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom' });
  t.after(() => server.close());
  const { default: ProjectList } = await server.ssrLoadModule('/src/pages/ProjectList.jsx');
  const api = await server.ssrLoadModule('/src/api/project.js');
  const auth = await server.ssrLoadModule('/src/api/request.js');
  const dom = mountMedia(t);
  const before = { ResizeObserver: globalThis.ResizeObserver, IntersectionObserver: globalThis.IntersectionObserver };
  t.after(() => Object.assign(globalThis, before));
  const observers = new Map();
  globalThis.ResizeObserver = class { observe() {} disconnect() {} };
  globalThis.IntersectionObserver = class {
    constructor(callback, options) {
      assert.equal(options.rootMargin, '80px');
      this.enter = () => act(async () => callback([{ isIntersecting: true }]));
    }
    observe(node) { this.node = node; observers.set(node.textContent, this.enter); }
    disconnect() { observers.delete(this.node.textContent); }
  };
  auth.setAuthSession({ userId: ownerId, sessionId: uuid(601) });
  const first = projectRow({ coverAssetId: assetId });
  const second = projectRow({ id: uuid(602), name: '第二项', coverAssetId: assetId });
  const updated = { ...first, coverAssetId: uuid(603) };
  const opened = projectRow({ id: uuid(604), coverAssetId: uuid(605) });
  const response = (project, name) => ({ materials: [], assets: [{ assetId: project.coverAssetId, available: true,
    expiresIn: 600, originalUrl: 'https://original.test/' + name, thumbnailUrl: 'https://small.test/' + name }] });
  const late = deferred(), otherAccount = deferred();
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const renewal = deferred();
  const calls = mockFetch([
    response(opened, 'opened'), { items: [first, second, projectRow({ id: uuid(606), name: '无封面' })], nextCursor: null },
    () => late.promise, response(second, 'second'), response(updated, 'updated'), () => otherAccount.promise,
    response(updated, 'new-owner'),
    () => asJson({ error: { code: 'TEMPORARY', message: '封面暂时不可用', requestId } }, 503),
    response(first, 'recovered'),
    () => renewal.promise,
    response(first, 'after-expiry'),
  ]);
  await api.resolveProjectCover(opened);
  const projects = await api.apiGetWorkflowProjects();
  const actions = [];
  const render = (items, loading = false) => dom.render(createElement(ProjectList, {
    projects: items, loading, resolveCover: api.resolveProjectCover, onCoverError: assert.fail, onOpenProject: item => actions.push(item.id),
  }));
  const enter = name => [...observers].find(([text]) => text.includes(name))[1]();
  const signed = () => dom.all('img').map(node => node.src).filter(url => url.startsWith('https://small.test/'));
  await render(projects);
  assert.match(dom.root.textContent, /样片.*第二项.*无封面/);
  assert.equal(observers.size, 2);
  assert.equal(calls.length, 2);
  await dom.fire(dom.all('span').find(node => node.textContent === '样片'), 'click');
  assert.deepEqual(actions, [first.id]);
  await enter('样片');
  assert.equal(calls.length, 3);
  checkCall(calls[2], '/api/v1/assets/resolve', 'POST', { assetIds: [assetId], materialIds: [], dramaProjectId: first.id });
  await render([second]);
  await render(projects);
  await enter('样片');
  assert.equal(calls.length, 3);
  await enter('第二项');
  assert.deepEqual(signed(), ['https://small.test/second']);
  assert.equal(requestBody(calls[3]).dramaProjectId, second.id);
  await render([updated, second]);
  await enter('样片');
  await act(async () => late.resolve(asJson(response(first, 'stale'))));
  assert.deepEqual(signed().sort(), ['https://small.test/second', 'https://small.test/updated']);
  assert.equal((await api.resolveProjectCover(opened)).cover, 'https://small.test/opened');
  assert.equal(calls.length, 5, '列表解析不挤占当前项目的单槽媒体缓存');
  await render([updated], true);
  await render([{ ...updated, cover: 'https://small.test/previous-visit' }]);
  await enter('样片');
  await act(async () => auth.setAuthSession({ userId: uuid(607), sessionId: uuid(608) }));
  assert.equal(observers.size, 0);
  assert.deepEqual(signed(), []);
  await render([{ ...updated, ownerId: uuid(607) }]);
  await enter('样片');
  await act(async () => otherAccount.resolve(asJson(response(updated, 'old-owner'))));
  assert.deepEqual(signed(), ['https://small.test/new-owner']);
  assert.equal(calls.length, 7);
  const retryCard = () => dom.render(createElement(ProjectList, {
    projects: [{ ...first, ownerId: uuid(607) }], resolveCover: api.resolveProjectCover,
  }));
  await retryCard();
  await enter('样片');
  assert.equal(calls.length, 8);
  assert.deepEqual(signed(), []);
  await render([]);
  await retryCard();
  await enter('样片');
  assert.equal(calls.length, 9);
  assert.deepEqual(requestBody(calls[8]), requestBody(calls[7]));
  assert.deepEqual(signed(), ['https://small.test/recovered']);
  now += 569999;
  await enter('样片');
  assert.equal(calls.length, 9);
  now++;
  await enter('样片');
  await enter('样片');
  assert.equal(calls.length, 10, '到达提前失效时间后并发读取只重签一次');
  assert.deepEqual(requestBody(calls[9]), requestBody(calls[8]));
  await act(async () => renewal.resolve(asJson(response(first, 'renewed'))));
  assert.deepEqual(signed(), ['https://small.test/renewed']);
  now += 600001;
  await render([]);
  await retryCard();
  await enter('样片');
  assert.equal(calls.length, 11);
  assert.deepEqual(signed(), ['https://small.test/after-expiry']);
  await act(async () => auth.clearAuthSession());
  assert.deepEqual(signed(), []);
});

test('项目新增、修改、归档带合同字段和正版本，409 由原请求报出', async () => {
  const calls = mockFetch([() => asJson(projectRow(), 201),
    () => asJson({ error: { code: 'REVISION_CONFLICT', message: '版本变化', requestId } }, 409),
    projectRow({ status: 'archived', revision: 2 })]);
  const editable = { name: '样片', description: '描述', aspectRatio: '16:9', creationMode: 'dialogue',
    visualStyle: `custom:${styleId}`, coverAssetId: assetId };
  await project.apiCreateProject({ ...editable, requestId, cover_url: 'https://external.invalid' });
  await assert.rejects(project.apiUpdateProject(projectId, { baseRevision: 1, name: '新名称' }), { code: 'REVISION_CONFLICT', requestId });
  assert.equal((await project.apiDeleteProject(projectId, { baseRevision: 1 })).status, 'archived');
  assert.throws(() => project.apiUpdateProject(projectId, { baseRevision: 0 }), /当前修订/);
  checkCall(calls[0], '/api/v1/drama-projects', 'POST', { requestId, ...editable });
  checkCall(calls[1], base, 'PATCH', { baseRevision: 1, name: '新名称' });
  checkCall(calls[2], base, 'DELETE', { baseRevision: 1 });
});

test('复制按 operationId 等待状态，仅成功后读取目标项目，失败不重发', async () => {
  const target = uuid(36);
  const pending = { id: opId, projectId: target, state: 'pending', errorCode: null };
  const calls = mockFetch([() => asJson(pending, 202), pending, { ...pending, state: 'succeeded' },
    projectRow({ id: target }), { ...pending, state: 'failed', errorCode: 'PROJECT_ARCHIVED' }]);
  const accepted = await project.apiCopyProject(projectId, { requestId, baseRevision: 1 });
  const result = await project.followProjectCopy(accepted, { interval: 0 });
  assert.equal(result.id, target);
  await assert.rejects(project.followProjectCopy(accepted, { interval: 0 }), { state: 'failed', code: 'PROJECT_ARCHIVED' });
  checkCall(calls[0], `${base}/copies`, 'POST', { requestId, baseRevision: 1 });
  for (const call of [calls[1], calls[2], calls[4]]) checkCall(call, `/api/v1/drama-operations/${opId}`, 'GET');
  checkCall(calls[3], `/api/v1/drama-projects/${target}`, 'GET');
});

test('总览单一响应展示统计与四类媒体，短期封面按项目及资产身份解析', async () => {
  const signed = 'https://media.invalid/signed';
  const calls = mockFetch([overview, { assets: [{ assetId, available: true, thumbnailUrl: signed }], materials: [] }]);
  const result = await project.apiGetProjectOverview(projectId);
  assert.deepEqual(result, overview);
  assert.deepEqual(Object.keys(result.media), ['subjects', 'shots', 'audio', 'films']);
  assert.deepEqual(buildEpisodeStatusMap(result, [episode]), { 0: 'storyboarded' });
  assert.ok(resolveEpisodeSteps([], [episode]).has('subject'));
  assert.equal(resolveEpisodeSteps([], [episode]).has('storyboard'), false);
  assert.equal((await project.resolveProjectCover(projectRow({ coverAssetId: assetId }))).cover, signed);
  checkCall(calls[0], `${base}/overview`, 'GET');
  checkCall(calls[1], '/api/v1/assets/resolve', 'POST', { assetIds: [assetId], materialIds: [], dramaProjectId: projectId });
});

test('正式分集新增、正文写入、摘要修改和删除严格分开，关系按正式 episodeId 维护', async () => {
  const initial = { ...episode, text: '', status: 'draft', revision: 1 };
  const calls = mockFetch([{ items: [episode] }, initial, episode, { ...episode, revision: 3, summary: '新摘要' },
    { episodeId, subjectIds: [subjectId], revision: 4 }, { id: episodeId, deleted: true }]);
  assert.equal((await subject.apiGetEpisodes(projectId))[0].text, '手工正文');
  await subject.apiCreateEpisode(projectId, { requestId, episodeNumber: 7, title: initial.title });
  await subject.apiSaveEpisodeScript(episodeId, { requestId, baseRevision: 1, text: episode.text });
  await subject.apiUpdateEpisode(episodeId, { baseRevision: 2, summary: '新摘要' });
  await subject.apiSetEpisodeSubjects(projectId, episodeId, { baseRevision: 3, subjectIds: [subjectId] });
  await subject.apiDeleteEpisode(episodeId, { baseRevision: 4 });
  const path = `/api/v1/drama-episodes/${episodeId}`;
  checkCall(calls[0], `${base}/episodes`, 'GET');
  checkCall(calls[1], `${base}/episodes`, 'POST', { requestId, episodeNumber: 7, title: initial.title });
  checkCall(calls[2], `${path}/script`, 'PUT', { requestId, baseRevision: 1, text: episode.text });
  checkCall(calls[3], path, 'PATCH', { baseRevision: 2, summary: '新摘要' });
  checkCall(calls[4], `${path}/subjects`, 'PUT', { baseRevision: 3, subjectIds: [subjectId] });
  checkCall(calls[5], path, 'DELETE', { baseRevision: 4 });
});

test('自定义风格严格使用 profile，已使用的风格删除冲突保留错误及编号', async () => {
  const row = { id: styleId, name: '画风', profile: '复古画风', revision: 1 };
  const calls = mockFetch([{ items: [row] }, row, { ...row, revision: 2 },
    () => asJson({ error: { code: 'STYLE_IN_USE', message: '仍使用', requestId } }, 409)]);
  assert.deepEqual(await style.apiGetVisualStyles(), [row]);
  await style.apiCreateUserStyle({ requestId, name: row.name, profile: row.profile });
  await style.apiUpdateUserStyle(styleId, { profile: '新的画风', baseRevision: 1 });
  await assert.rejects(style.apiDeleteUserStyle(styleId, { baseRevision: 2 }), { code: 'STYLE_IN_USE', requestId });
  const path = '/api/v1/visual-styles';
  checkCall(calls[0], path, 'GET');
  checkCall(calls[1], path, 'POST', { requestId, name: row.name, profile: row.profile });
  checkCall(calls[2], `${path}/${styleId}`, 'PATCH', { baseRevision: 1, profile: '新的画风' });
  checkCall(calls[3], `${path}/${styleId}`, 'DELETE', { baseRevision: 2 });
});

test('整稿与 Excel 原件使用 W1 私有直传，登记完成后按 assetId 进入独立导入操作', async () => {
  const uploadUrl = 'https://fixture.invalid/object';
  const uploadHeaders = { 'x-cos-acl': 'private', 'x-cos-forbid-overwrite': 'true' };
  const done = { assetId, status: 'ready' };
  const calls = mockFetch([
    workspace(), workspace({ revision: 3 }),
    { assetId, uploadUrl, uploadHeaders }, () => new Response(null, { status: 200 }), done,
    workspace({ revision: 4, source: { assetId, kind: 'upload' } }),
    { assetId, uploadUrl, uploadHeaders }, () => new Response(null, { status: 200 }), done,
    workspace({ stage: 'published', revision: 5, episodes: [{ episodeId, episodeNumber: 7, title: '集标题',
      storyboardSetId: uuid(30), version: 1, shotCount: 2 }] }),
  ]);
  await subject.apiGetScriptWorkspace(projectId);
  await subject.apiSaveScriptWorkspace(projectId, { text: '手写稿', baseRevision: 2, requestId });
  await subject.apiUploadScriptWorkspace(projectId, new File(['abc'], '稿件.md'), { requestId, baseRevision: 3 });
  const imported = await subject.apiImportStoryboardXlsx(projectId, new File(['def'], '分镜.xlsx'), { requestId, baseRevision: 4 });
  assert.equal(imported.episodes[0].episodeId, episodeId);
  checkCall(calls[1], `${base}/script/text`, 'PUT', { text: '手写稿', requestId, baseRevision: 2 });
  checkCall(calls[2], '/api/v1/assets/uploads', 'POST', { filename: '稿件.md', contentType: 'text/markdown', size: 3 });
  assert.equal(calls[3].url, uploadUrl);
  assert.equal(calls[3].options.credentials, 'omit');
  assert.deepEqual(calls[3].options.headers, uploadHeaders);
  checkCall(calls[4], `/api/v1/assets/${assetId}/complete`, 'POST', {});
  checkCall(calls[5], `${base}/script/sources`, 'POST', { requestId, baseRevision: 3, assetId });
  checkCall(calls[6], '/api/v1/assets/uploads', 'POST', { filename: '分镜.xlsx',
    contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', size: 3 });
  checkCall(calls[9], `${base}/storyboard-imports`, 'POST', { requestId, baseRevision: 4, assetId });
  await assert.rejects(subject.apiUploadScriptWorkspace(projectId, new File(['abc'], 'other.rtf'), { requestId, baseRevision: 3 }), /不支持/);
});

test('剧本和分镜在直传前拦截跨模式格式、空文件、超大原件与超过 256 KiB 的 UTF-8 文本', async () => {
  const calls = mockFetch([]);
  const events = [];
  const upload = (name, data, importer = subject.apiUploadScriptWorkspace) =>
    importer(projectId, new File([data], name), { requestId, baseRevision: 1,
      onValidated: () => events.push('validated'), reopen: () => events.push('reopen') });
  await assert.rejects(upload('旧版.DOC', 'a'), { message: '不支持 .doc 格式，请先转换为 .docx 再上传' });
  await assert.rejects(upload('分镜.xlsx', 'a'), /不支持/);
  await assert.rejects(upload('txt', 'a'), /不支持/);
  await assert.rejects(upload('剧本.docx', 'a', subject.apiImportStoryboardXlsx), /仅支持 .xlsx/);
  await assert.rejects(upload('空.txt', ''), /1 字节/);
  await assert.rejects(upload('过大.xlsx', new Uint8Array(16 * 1024 ** 2 + 1), subject.apiImportStoryboardXlsx), /16 MiB/);
  for (const extension of ['txt', 'md', 'markdown']) {
    await assert.rejects(upload('剧本.' + extension, '剧'.repeat(87381) + '!!'), /UTF-8.*256 KiB/);
  }
  assert.deepEqual(events, []);
  assert.equal(calls.length, 0);
});

test('允许 1 字节、256 KiB 文本和 16 MiB 原件，不在前端读取二进制正文', async () => {
  for (const [name, data, size] of [
    ['短剧.txt', 'a', 1], ['长剧.MD', 'a'.repeat(256 * 1024), 256 * 1024],
    ['中文.markdown', '剧'.repeat(87381) + '!', 256 * 1024], ['剧本.docx', new Uint8Array(16 * 1024 ** 2), 16 * 1024 ** 2],
  ]) {
    const file = new File([data], name);
    if (name.endsWith('.docx')) file.text = () => assert.fail('不能解析 DOCX');
    const calls = mockFetch([{ assetId, uploadUrl: 'https://fixture.invalid/object', uploadHeaders: {} },
      () => new Response(null), { assetId, status: 'ready' }, workspace()]);
    const validated = [];
    await subject.apiUploadScriptWorkspace(projectId, file, { requestId, baseRevision: 1, onValidated: () => validated.push(calls.length) });
    assert.deepEqual(validated, [0]);
    assert.equal(requestBody(calls[0]).size, size);
    checkCall(calls[3], base + '/script/sources', 'POST', { assetId, requestId, baseRevision: 1 });
  }
});

test('DOCX 与 Markdown 原件进入同一私有导入，保留名称和 MIME', async () => {
  const uploadUrl = 'https://fixture.invalid/object';
  for (const [filename, contentType] of [['剧本.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'], ['未定稿.markdown', 'text/markdown']]) {
    const calls = mockFetch([{ assetId, uploadUrl, uploadHeaders: {} }, () => new Response(null), { assetId, status: 'ready' }, workspace()]);
    await subject.apiUploadScriptWorkspace(projectId, new File(['正文'], filename), { requestId, baseRevision: 3 });
    checkCall(calls[0], '/api/v1/assets/uploads', 'POST', { filename, contentType, size: 6 });
    assert.equal(calls[1].options.body.name, filename);
    assert.equal(calls[1].options.body.type, contentType);
    checkCall(calls[3], `${base}/script/sources`, 'POST', { requestId, baseRevision: 3, assetId });
  }
});

test('剧本编排直接映射 mio.drama.structure.v1 的设计、主体和分集字段，保留手工条目的空值', () => {
  assert.deepEqual(scriptOutlineView(structure, 6), {
    revision: 6,
    scriptDesign: {
      synopsis: '寻找失踪的人', background: '雨夜山城',
      world: '城门夜间关闭', conflict: '主角寻找证据，商会销毁线索',
    },
    subjects: {
      characters: [structure.subjects[0]], scenes: [structure.subjects[1]], props: [structure.subjects[2]],
    },
    episodes: [{
      itemId, id: itemId, title: '集标题', summary: '集摘要', text: '分集正文', content: '分集正文',
      keyPlotPoints: ['雨夜赶路', '发现纸条'], characters: ['角色'], scenes: ['渡口'], props: ['纸条'],
      cliffhanger: '主角在雨夜到达渡口时发现了新的线索。',
    }],
  });
  assert.equal(scriptOutlineView(null, 6), null);
  const manualItem = {
    itemId: uuid(33), title: '手工新增', summary: '', text: '',
    keyPlotPoints: [], characters: [], scenes: [], props: [], cliffhanger: '',
  };
  const blank = {
    ...structure,
    scriptDesign: { storySynopsis: '', storyBackground: '', worldSetting: '', coreConflict: '' },
    subjects: [],
    items: [manualItem],
  };
  assert.deepEqual(scriptOutlineView(blank, 7), {
    revision: 7,
    scriptDesign: { synopsis: '', background: '', world: '', conflict: '' },
    subjects: { characters: [], scenes: [], props: [] },
    episodes: [{ ...manualItem, id: manualItem.itemId, content: '' }],
  });
});

test('解构异步回执使用 id 与 state，按工作区 revision 补丁并对受保护旧分集显式发布', async () => {
  const snapshot = { revision: 4, data: structure, publishedRevision: null, publishedData: null };
  const calls = mockFetch([() => asJson(task('script_confirm'), 202), task('script_confirm', 'succeeded'), snapshot,
    workspace({ stage: 'structured', revision: 7, structure }), task('script_resplit'), task('episode_regenerate'),
    () => asJson({ error: { code: 'STRUCTURE_DOWNSTREAM_CONFLICT', message: '有下游持有', requestId } }, 409),
    () => asJson(workspace({ stage: 'published', revision: 8 }), 201)]);
  const input = { requestId, baseRevision: 2, modelRef, episodeCount: 3, episodeDurationSeconds: 90 };
  const accepted = await subject.apiConfirmScriptWorkspace(projectId, input);
  await followDramaWork(accepted, (id, options) => subject.apiGetScriptTask(projectId, id, options), { interval: 0 });
  const read = await subject.apiGetScriptStructure(projectId);
  assert.equal(read.data.schema, 'mio.drama.structure.v1');
  assert.equal(scriptOutlineView(read.data, 6).episodes[0].itemId, itemId);
  const itemId2 = uuid(33);
  const operations = [
    { op: 'add', index: 1, item: { itemId: itemId2, title: '新增', summary: '', text: '' } },
    { op: 'update', itemId, changes: { summary: '' } },
    { op: 'reorder', itemIds: [itemId2, itemId] },
    { op: 'remove', itemId },
  ];
  await subject.apiPatchScriptStructure(projectId, { requestId, baseRevision: 6, operations });
  await subject.apiResplitScriptStructure(projectId, { requestId, baseRevision: 7, modelRef });
  await subject.apiRegenerateScriptEpisode(projectId, itemId2, { requestId, baseRevision: 7, modelRef, instruction: '重写' });
  await assert.rejects(subject.apiPublishScriptStructure(projectId, { requestId, baseRevision: 7, impactPolicy: 'preserve_downstream' }),
    { code: 'STRUCTURE_DOWNSTREAM_CONFLICT' });
  await subject.apiPublishScriptStructure(projectId, { requestId: uuid(34), baseRevision: 7, impactPolicy: 'archive_removed' });
  checkCall(calls[0], `${base}/script/confirm`, 'POST', input);
  checkCall(calls[1], `${base}/tasks/${taskId}`, 'GET');
  checkCall(calls[2], `${base}/script/structure`, 'GET');
  checkCall(calls[3], `${base}/script/structure`, 'PATCH', { requestId, baseRevision: 6, operations });
  checkCall(calls[4], `${base}/script/structure/resplit`, 'POST', { requestId, baseRevision: 7, modelRef });
  checkCall(calls[5], `${base}/script/structure/items/${itemId2}/regenerate`, 'POST', { requestId, baseRevision: 7, modelRef, instruction: '重写' });
  checkCall(calls[6], `${base}/script/structure/publish`, 'POST', { requestId, baseRevision: 7, impactPolicy: 'preserve_downstream' });
  checkCall(calls[7], `${base}/script/structure/publish`, 'POST', { requestId: uuid(34), baseRevision: 7, impactPolicy: 'archive_removed' });
});

test('修订列表按持久 ID 读取单版，恢复和 reopen 使用当前工作区版本', async () => {
  const id = uuid(44);
  const row = { id, revision: 3, source: 'confirm', stage: 'structured', restoredFrom: null, createdAt: '2026-12-03T00:00:00Z' };
  const calls = mockFetch([{ items: [row] }, { ...row, text: '旧稿', structure }, workspace({ revision: 9 }), workspace({ stage: 'dialogue', revision: 10 })]);
  assert.deepEqual(await subject.apiGetScriptRevisions(projectId), [row]);
  assert.equal((await subject.apiGetScriptRevision(projectId, id)).text, '旧稿');
  await subject.apiRestoreScriptRevision(projectId, { requestId, baseRevision: 8, revisionId: id });
  await subject.apiReopenScriptDialogue(projectId, { requestId, baseRevision: 9 });
  checkCall(calls[0], `${base}/script/revisions`, 'GET');
  checkCall(calls[1], `${base}/script/revisions/${id}`, 'GET');
  checkCall(calls[2], `${base}/script/restore`, 'POST', { requestId, baseRevision: 8, revisionId: id });
  checkCall(calls[3], `${base}/script/reopen`, 'POST', { requestId, baseRevision: 9 });
});

test('混合项目任务可找到实际剧本任务，丢回执时只使用原 requestId 和载荷恢复', async () => {
  const otherId = uuid(45);
  const calls = mockFetch([task('subject_image', 'running', { id: otherId }), task('script_confirm', 'running'),
    () => { throw new TypeError('模拟回执丢失'); }, task('script_confirm'), task('script_confirm', 'unknown')]);
  const active = await readActiveScriptTask(projectId, [{ id: otherId, state: 'running' }, { id: taskId, state: 'running' }]);
  assert.equal(active.id, taskId);
  const local = storage();
  const journal = openScriptTaskJournal(ownerId, projectId, local);
  const draft = { action: 'script_confirm', input: { requestId, baseRevision: 2, modelRef, episodeCount: 3 } };
  await assert.rejects(readOrSubmitScriptTask(projectId, journal, draft), { isNetworkError: true });
  assert.deepEqual(journal.read().input, draft.input);
  assert.equal(openScriptTaskJournal(uuid(46), projectId, local).read(), null);
  await readOrSubmitScriptTask(projectId, journal, journal.read());
  assert.deepEqual(requestBody(calls[2]), requestBody(calls[3]));
  const original = await readOrSubmitScriptTask(projectId, journal, journal.read());
  await assert.rejects(followDramaWork(original, () => { assert.fail('unknown 不应再派发'); }), { state: 'unknown' });
  checkCall(calls[4], `${base}/tasks/${taskId}`, 'GET');
});

const turn = (status, id = requestId) => ({ conversationId, requestId: id, status });
const chatPath = `/api/v1/conversations/${conversationId}`;
const history = (items, nextAfterSeq, hasMore = false) => ({ items, nextAfterSeq, hasMore });

test('剧本对话、多轮持久历史、取消、选模和采纳使用同一会话与原 turnRequestId', async () => {
  const truncate = { reason: 'max-tokens', message: '已达输出上限' };
  const calls = mockFetch([{ conversationId, purpose: 'drama-script' },
    { id: conversationId, modelRef }, () => asJson(turn('accepted'), 202), turn('input-persisted'),
    () => asJson({ requested: true, requestId }, 202), { ...turn('completed'), truncation: truncate },
    history([{ seq: 0, role: 'user', text: '写剧本' }, { seq: 2, role: 'assistant', text: '已写' }], 2, true),
    history([{ seq: 5, role: 'status', status: 'completed', truncation: truncate }], 5),
    workspace({ stage: 'dialogue', revision: 7, conversationId, truncation: truncate })]);
  await subject.apiGetOrCreateScriptDialogue(projectId, { modelRef });
  await dialogue.apiSetConversationModel(conversationId, { modelRef });
  await dialogue.apiSendConversationMessage(conversationId, { requestId, text: '写剧本', ignored: projectId });
  assert.equal((await dialogue.apiGetConversationRequest(conversationId, requestId)).status, 'input-persisted');
  assert.equal((await dialogue.apiCancelConversation(conversationId)).requested, true);
  assert.equal((await dialogue.followConversationRequest(conversationId, requestId)).truncation.reason, 'max-tokens');
  const { items: durable, nextAfterSeq } = await dialogue.apiGetConversationHistory(conversationId);
  assert.equal(nextAfterSeq, 5);
  assert.equal(scriptHistoryView(durable)[1].content, '已写');
  assert.equal(scriptHistoryView(durable)[1].errorMessage, '已达输出上限');
  await subject.apiAdoptScriptTurn(projectId, { baseRevision: 6, requestId: uuid(47), conversationId, turnRequestId: requestId });
  checkCall(calls[0], `${base}/script/dialogue`, 'POST', { modelRef });
  checkCall(calls[1], `${chatPath}/model`, 'PUT', { modelRef });
  checkCall(calls[2], `${chatPath}/messages`, 'POST', { requestId, text: '写剧本' });
  checkCall(calls[3], `${chatPath}/requests/${requestId}`, 'GET');
  checkCall(calls[4], `${chatPath}/cancel`, 'POST', {});
  checkCall(calls[7], `${chatPath}/history?afterSeq=2&limit=100`, 'GET');
  checkCall(calls[8], `${base}/script/adoptions`, 'POST', {
    baseRevision: 6, requestId: uuid(47), conversationId, turnRequestId: requestId,
  });
});

test('对话 SSE 解析 CRLF 及跨字节分片，AbortSignal 结束流且始终保留原请求 ID', async () => {
  const events = [];
  const controller = new AbortController();
  let cancelled = false;
  const encoder = new TextEncoder();
  const snapshot = { type: 'snapshot', conversationId, activeRequestId: requestId, receipt: turn('accepted') };
  const text = { type: 'text', requestId, text: '剧本内容' };
  const bytes = encoder.encode(`event: snapshot\r\ndata: ${JSON.stringify(snapshot)}\r\n\r\nevent: text\r\ndata: ${JSON.stringify(text)}\r\n\r\n`);
  const calls = mockFetch([() => new Response(new ReadableStream({
    start(stream) { for (let index = 0; index < bytes.length; index += 3) stream.enqueue(bytes.slice(index, index + 3)); },
    cancel() { cancelled = true; },
  }), { headers: { 'content-type': 'text/event-stream; charset=utf-8' } })]);
  await assert.rejects(dialogue.apiSubscribeConversation(conversationId, {
    signal: controller.signal, onEvent: event => {
      events.push(event);
      if (event.type === 'text') controller.abort();
    },
  }), { name: 'AbortError' });
  assert.deepEqual(events, [snapshot, text]);
  assert.ok(cancelled);
  assert.equal(calls[0].url, `${chatPath}/events`);
  assert.equal(calls[0].options.headers.get('Accept'), 'text/event-stream');
  assert.ok(calls[0].options.signal.aborted);
});

test('轮询只采纳同轮回执，迟到的较早状态不会覆盖终态', async () => {
  const persisted = turn('input-persisted');
  const final = turn('completed');
  const foreign = turn('completed', uuid(902));
  assert.equal(dialogue.mergeConversationReceipt(conversationId, requestId, persisted, foreign), persisted);
  assert.equal(dialogue.mergeConversationReceipt(conversationId, requestId, persisted, turn('accepted')), persisted);
  assert.equal(dialogue.mergeConversationReceipt(conversationId, requestId, final, persisted), final);
  const calls = mockFetch([persisted, final]);
  const result = await dialogue.followConversationRequest(conversationId, requestId, {
    interval: 0, initial: persisted, observedReceipt: () => foreign,
  });
  assert.deepEqual(result, final);
  assert.equal(calls.length, 2);
  calls.forEach(call => checkCall(call, `${chatPath}/requests/${requestId}`, 'GET'));
});

async function createDialogueHook(overrides = {}) {
  return hookFixture('../../src/hooks/useScriptDialogue.js', 'useScriptDialogue', {
    ...dialogue, scriptHistoryView, getProviderModelMessage, getAuthRequestSignal: request.getAuthRequestSignal,
    apiGetScriptWorkspace: async () => workspace({ conversationId }),
    apiGetOrCreateScriptDialogue: async () => ({ conversationId }),
    apiSetConversationModel: async () => ({ modelRef }),
    apiGetConversationHistory: async () => ({ items: [], nextAfterSeq: -1 }),
    apiSubscribeConversation: async (id, { onEvent }) => onEvent({ type: 'snapshot', conversationId: id }),
    ...overrides,
  });
}

test('实时预览仅接收本轮文本，完成后按历史展示', async () => {
  let event, id;
  const finalText = '本轮完整正文';
  const hook = await createDialogueHook({
    apiSubscribeConversation: async (conversationId, { onEvent }) => {
      event = onEvent;
      event({ type: 'snapshot', conversationId });
    },
    apiSendConversationMessage: async (_cid, input) => {
      id = input.requestId;
      event({ type: 'state', receipt: turn('input-persisted', id) });
      event({ type: 'state', receipt: turn('completed', uuid(905)) });
      event({ type: 'text', requestId: uuid(905), text: '其他回合' });
      event({ type: 'text', requestId: id, text: '当前预览' });
      return turn('accepted', id);
    },
    apiGetConversationHistory: async () => ({ items: [{ seq: 9, role: 'assistant', text: finalText }], nextAfterSeq: 9 }),
  });
  const view = () => hook.render(projectId, ownerId);
  const finish = deferred();
  const calls = mockFetch([() => finish.promise]);
  try {
    const sending = view().send('写剧本', modelRef);
    await flush();
    assert.deepEqual(view().messages.filter(item => item.role === 'assistant').map(item => item.content), ['当前预览']);
    finish.resolve(Response.json(turn('completed', id)));
    assert.equal(await sending, true);
    assert.deepEqual(view().messages.map(item => item.content), [finalText]);
    assert.equal(view().receipt.requestId, id);
    assert.equal(calls.length, 1);
  } finally { hook.unmount(); localStorage.removeItem(scriptTurnKey); }
});

test('点击停止早于 202 时保留意图，获回执再中断并查终态；新轮设置服务端模型', async () => {
  const pending = deferred(), calls = [];
  let original;
  const hook = await createDialogueHook({
    apiSetConversationModel: async (id, input) => { calls.push(['model', id, input.modelRef]); return { modelRef }; },
    apiSendConversationMessage: async (_, input) => { original = input.requestId; calls.push(['post', original]); return pending.promise; },
    apiGetConversationRequest: async (_id, id) => { calls.push(['lookup', id]); return turn('input-persisted', id); },
    apiCancelConversation: async id => { calls.push(['cancel', id]); return { requested: true, requestId: original }; },
    followConversationRequest: async (_id, id) => { calls.push(['settle', id]); return turn('cancelled', id); },
  });
  const view = () => hook.render(projectId, ownerId);
  try {
    const sending = view().send('写一个新故事', modelRef);
    await flush();
    await view().stop();
    assert.deepEqual(calls, [['model', conversationId, modelRef], ['post', original]]);
    pending.resolve(turn('accepted', original));
    assert.equal(await sending, true);
    assert.deepEqual(calls.slice(2), [['lookup', original], ['cancel', conversationId], ['settle', original]]);
    assert.equal(view().activeMessageId, null);
    assert.equal(view().receipt.status, 'cancelled');
  } finally { hook.unmount(); }
});

test('POST 回包丢失与查原 ID 的 503 保留编号，刷新查到原终态且零新 POST', async () => {
  let original;
  let posts = 0;
  let lookedUp = 0;
  const input = {
    apiSendConversationMessage: async (_, body) => {
      posts++;
      original = body.requestId;
      assert.equal(body.text, '【目标集数：自动；单集时长：80秒】\n只应发一次');
      throw Object.assign(new Error('模拟断线'), { isNetworkError: true });
    },
    apiGetConversationRequest: async (id, originalId) => {
      assert.equal(id, conversationId);
      assert.equal(originalId, original);
      if (++lookedUp === 1) throw Object.assign(new Error('模拟 503'), { status: 503 });
      return turn('completed', originalId);
    },
    apiGetConversationHistory: async () => ({ items: [{ seq: 1, role: 'assistant', text: '原轮正文' }], nextAfterSeq: 1 }),
  };
  const first = await createDialogueHook(input);
  const next = await createDialogueHook(input);
  try {
    assert.equal(await first.render(projectId, ownerId).send('只应发一次', modelRef, { episodeDuration: 80 }), true);
    const saved = JSON.parse(localStorage.getItem(`miioo:script-turn:${ownerId}:${projectId}`));
    assert.equal(saved.requestId, original);
    assert.equal(Object.hasOwn(saved, 'text'), false);
    assert.equal(Object.hasOwn(saved, 'input'), false);
    assert.equal(await first.render(projectId, ownerId).send('重复点击', modelRef), false);
    first.unmount();
    await next.render(projectId, ownerId).restore(conversationId, new AbortController().signal);
    assert.equal(posts, 1);
    assert.equal(next.render(projectId, ownerId).messages[0].content, '原轮正文');
    assert.equal(next.render(projectId, ownerId).receipt.requestId, original);
  } finally { first.unmount(); next.unmount(); }
});

test('GET history 后 snapshot 已结算时补读历史，再提供原轮采纳回执', async () => {
  let reads = 0;
  const hook = await createDialogueHook({
    apiGetConversationHistory: async () => ++reads === 1 ? { items: [], nextAfterSeq: -1 }
      : { items: [{ seq: 7, role: 'assistant', text: '新结算正文' }], nextAfterSeq: 7 },
    apiGetConversationRequest: async (_, id) => turn('completed', id),
    apiSubscribeConversation: async (id, { onEvent }) =>
      onEvent({ type: 'snapshot', conversationId: id, activeRequestId: null, receipt: turn('completed') }),
  });
  try {
    await hook.render(projectId, ownerId).restore(conversationId, new AbortController().signal);
    assert.equal(reads, 2);
    assert.equal(hook.render(projectId, ownerId).messages[0].content, '新结算正文');
    assert.equal(hook.render(projectId, ownerId).receipt.requestId, requestId);
  } finally { hook.unmount(); }
});

const truncation = { reason: 'max-tokens', message: '已达输出上限' };
const scriptPath = `${base}/script`;
const chatHistoryPath = afterSeq => `${chatPath}/history?afterSeq=${afterSeq}&limit=100`;
const chatModelsPath = '/api/v1/providers/models?category=chat';
const chatModel = { modelRef, modelId: 'shared/model-id', name: '示例模型', runnable: true, isDefault: true,
  providerId: 'onelink-card', providerName: 'OneLinkAI', providerKind: 'onelink', adaptation: { metadata: { contextWindow: 32000 } } };
const chatDefault = (target, options) => ({ usage: 'chat', source: 'platform', modelRef: target, effective: true, ...options });
const chatCatalog = (items = [chatModel], defaults = [chatDefault(modelRef)]) => ({ items, defaults });
const completeHistory = (text, seq = 33) => history([{ seq, role: 'assistant', text }], seq);
const conversationStream = (receipt = null, id = conversationId) => () => new Response(
  `data: ${JSON.stringify({ type: 'snapshot', conversationId: id, activeRequestId: null, receipt })}\n\n`,
  { headers: { 'content-type': 'text/event-stream' } },
);
const mutationWorkspace = (stage, text, revision, extra = {}) => ({ stage, text, revision, conversationId, ...extra });
const adoptedWorkspace = (text, revision, episodeCount = null, episodeDurationSeconds = null) =>
  mutationWorkspace('dialogue', text, revision, { applied: true, dialogueSettings: { episodeCount, episodeDurationSeconds } });
const scriptStructure = (revision, published = false) => ({ revision, data: structure,
  publishedRevision: published ? revision : null, publishedData: published ? structure : null });
const conflict = code => () => asJson({ error: { code, message: code, requestId } }, 409);
const unavailable = () => asJson({ error: { code: 'DRAMA_UNAVAILABLE', message: '暂时无法读取', requestId } }, 503);
const scriptTurnKey = `miioo:script-turn:${ownerId}:${projectId}`;

test('原始历史跨页、跨刷新合并后再配对取消和截断，空末页保留游标', async t => {
  const cancelled = turn('cancelled');
  const calls = mockFetch([
    history([{ seq: 0, role: 'user', text: '第一轮' }, { seq: 3, role: 'assistant', text: '被取消' }], 3),
    conversationStream(cancelled), cancelled,
    history([{ seq: 5, role: 'status', status: 'cancelled' }], 5, true),
    history([{ seq: 8, role: 'user', text: '第二轮' }, { seq: 9, role: 'assistant', text: '未写完' }], 9),
    history([{ seq: 11, role: 'status', status: 'completed', truncation }], 11), conversationStream(),
    history([], 11), conversationStream(),
  ]);
  const hook = await createDialogueHook(dialogue);
  t.after(hook.unmount);
  const read = () => hook.render(projectId, ownerId);
  const restore = () => read().restore(conversationId, new AbortController().signal);
  await restore();
  assert.equal(read().messages[1].status, 'interrupted');
  await restore();
  assert.equal(read().messages[3].errorMessage, truncation.message);
  await restore();
  assert.deepEqual(read().messages.map(m => m.id), [0, 3, 8, 9]);
  assert.equal(read().messages[1].status, 'interrupted');
  assert.equal(read().messages[3].errorMessage, truncation.message);
  assert.deepEqual(calls.map(c => c.url).filter(url => url.includes('/history?')), [-1, 3, 5, 9, 11].map(chatHistoryPath));
});

test('中间页成功而末页异常时保留原记录与游标，重试仍从上次成功序号继续', async t => {
  const delta = history([{ seq: 7, role: 'assistant', text: '新正文' }], 7, true);
  const calls = mockFetch([
    completeHistory('旧正文', 3), delta, history([], 9),
    delta, history([{ seq: 8, role: 'status', status: 'cancelled' }], 8),
  ]);
  const hook = await createDialogueHook({ apiGetConversationHistory: dialogue.apiGetConversationHistory });
  t.after(hook.unmount);
  const read = () => hook.render(projectId, ownerId);
  const restore = () => read().restore(conversationId, new AbortController().signal);
  await restore();
  await restore();
  assert.match(read().error, /游标无效/);
  assert.deepEqual(read().messages.map(m => m.content), ['旧正文']);
  await restore();
  assert.deepEqual(read().messages.map(m => m.content), ['旧正文', '新正文']);
  assert.equal(read().messages[1].status, 'interrupted');
  assert.deepEqual(calls.map(c => c.url), [-1, 3, 7, 3, 7].map(chatHistoryPath));
});

test('恢复旧轮次时终页游标异常，切换到空会话后仍能发送并读取新正文', async t => {
  const cancelled = turn('cancelled');
  const other = uuid(893);
  const calls = mockFetch([
    completeHistory('旧正文', 3), conversationStream(cancelled), cancelled, history([], 4),
    history([], -1), conversationStream(null, other), { modelRef }, conversationStream(null, other),
    call => asJson({ ...turn('completed', requestBody(call).requestId), conversationId: other }, 202),
    completeHistory('新正文', 1),
  ]);
  const hook = await createDialogueHook({ ...dialogue, apiGetScriptWorkspace: async () => workspace({ conversationId: other }) });
  t.after(hook.unmount);
  const read = () => hook.render(projectId, ownerId);
  await read().restore(conversationId, new AbortController().signal);
  assert.match(read().error, /游标无效/);
  await read().restore(other, new AbortController().signal);
  assert.deepEqual(read().messages, []);
  assert.equal(await read().send('下一轮', modelRef), true);
  assert.deepEqual(read().messages.map(m => m.content), ['新正文']);
  assert.equal(calls[8].url, `/api/v1/conversations/${other}/messages`);
  assert.equal(calls[9].url, `/api/v1/conversations/${other}/history?afterSeq=-1&limit=100`);
});

test('对话历史拒绝重复序号、倒退、缺失、空中间页和不符的末页游标，均不回退全量', async () => {
  for (const page of [history([{ seq: 5 }], 5), history([{ seq: 6 }, { seq: 6 }], 6),
    history([{ seq: 8 }, { seq: 7 }], 7), history([], 5, true), history([], undefined),
    history([{ seq: 9 }], 10), history([], 5, null)]) {
    const calls = mockFetch([page]);
    await assert.rejects(dialogue.apiGetConversationHistory(conversationId, { afterSeq: 5 }), /历史(游标|序号)无效/);
    assert.deepEqual(calls.map(c => c.url), [chatHistoryPath(5)]);
  }
});

test('切换会话、项目、账号或登录代次均从 -1 开始，迟到页不能污染新会话', async t => {
  const late = deferred();
  const calls = mockFetch([completeHistory('原对话', 1), () => late.promise, completeHistory('新对话', 4),
    completeHistory('新项目', 5), completeHistory('新账号', 6), completeHistory('重登录', 7)]);
  const hook = await createDialogueHook({ apiGetConversationHistory: dialogue.apiGetConversationHistory });
  t.after(hook.unmount);
  const other = uuid(890);
  const restore = (id, project = projectId, owner = ownerId, generation = 1) =>
    hook.render(project, owner, generation).restore(id, new AbortController().signal);
  await restore(conversationId);
  const slow = restore(conversationId);
  await flush();
  await restore(other);
  late.resolve(asJson(completeHistory('迟到页', 2)));
  await slow;
  assert.deepEqual(hook.render(projectId, ownerId, 1).messages.map(m => m.content), ['新对话']);
  await restore(other, uuid(891));
  await restore(other, uuid(891), uuid(892));
  await restore(other, uuid(891), uuid(892), 2);
  assert.deepEqual(hook.render(uuid(891), uuid(892), 2).messages.map(m => m.content), ['重登录']);
  assert.deepEqual(calls.map(c => c.url.split('afterSeq=')[1]), [-1, 1, -1, -1, -1, -1].map(seq => seq + '&limit=100'));
});

async function scriptPageFixture({ models = [chatModel], defaultModel = models.find(model => model.modelRef === modelRef) ?? null, ...props } = {}) {
  const notices = [], downloads = [];
  let catalog = { models, defaultModel, loading: false, error: '', retry() {} };
  const useAvailableModels = () => catalog;
  const hook = await createDialogueHook({ ...subject, ...dialogue });
  const page = await componentFixture('pages/ScriptPage', 'ScriptPage', {
    ...subject, ...project, apiGetModels, resolveEffectiveDefaultModel, dramaDefaultChatModelError,
    followDramaWork, resolvePublicErrorMessage, getAuthSessionGeneration: request.getAuthSessionGeneration,
    rememberScriptView, restoreScriptView, openScriptTaskJournal, readActiveScriptTask, readOrSubmitScriptTask, scriptOutlineView,
    useScriptDialogue: (...args) => hook.render(...args),
    ...tags('Button', 'ConfirmDialog', 'ScriptEmptyState', 'InputCard', 'ScriptMessageArea', 'ScriptOutlineLoading',
      'ScriptOutlineWorkspace', 'ScriptModifyConfirmModal', 'ScriptEpisodeRecovery'),
    showGlobalToast: (...entry) => notices.push(entry), downloadBlob: (blob, name) => downloads.push({ blob, name }),
    startDownloadFeedback: () => ({ complete() {}, fail(message) { assert.fail(message); } }),
  });
  const messageArea = await componentFixture('components/script/ScriptMessageArea', 'ScriptMessageArea',
    tags('ReactMarkdown', 'TextButton', 'ScriptMessageLoading'));
  const inputCard = await componentFixture('components/script/InputCard', 'InputCard', {
    useAvailableModels, groupProviderModelOptions, toProviderModelOption,
    ...tags('ComposerSurface', 'Select', 'EpisodeCountSelector', 'EpisodeDurationSelector', 'SendButton', 'ModelReadStatus'),
  });
  const currentProps = { projectId, ownerId, projectName: '测试剧本', ...props };
  const render = (overrides = {}) => page.render(Object.assign(currentProps, overrides));
  const composer = () => {
    const tree = render();
    return inputCard.render((findNode(tree, 'InputCard') ?? findNode(tree, 'ScriptEmptyState')).props);
  };
  const messageTree = () => {
    const message = findNode(render(), 'ScriptMessageArea');
    return message ? messageArea.render(message.props) : null;
  };
  const links = () => nodes(messageTree()).filter(node => node.type === 'TextButton');
  const send = (text, count, duration) => {
    findNode(composer().props.toolbar, 'EpisodeCountSelector').props.onChange(count);
    findNode(composer().props.toolbar, 'EpisodeDurationSelector').props.onChange(duration);
    findNode(composer(), 'textarea').props.onChange({ target: { value: text } });
    const button = findNode(composer().props.toolbar, 'SendButton');
    assert.equal(button.props.disabled, false);
    return button.props.onClick();
  };
  return { render, composer, links, messageTree, send, notices, downloads,
    setCatalog(changes) { catalog = { ...catalog, ...changes }; },
    unmount() { page.unmount(); hook.unmount(); messageArea.unmount(); inputCard.unmount(); } };
}

const workbookFile = new File(['workbook'], 'mj_template.xlsx');
const workbook = (revision = 3, data = structure) => workspace({
  text: '', stage: 'published', revision, structure: { ...scriptStructure(revision, true), data, publishedData: data },
  sources: [{ kind: 'xlsx_import', assetId, filename: workbookFile.name }],
});
const uploadResponses = [{ assetId, uploadUrl: 'https://fixture.invalid/object', uploadHeaders: {} },
  () => new Response(null), { assetId, status: 'ready' }];
const storyboardEpisodes = [{ ...episode, status: 'storyboarded' }];
const workbookUpload = revision => [...uploadResponses, () => asJson({ revision, stage: 'published' }, 201)];
const importResponses = (revision = 3) => [...workbookUpload(revision),
  workbook(revision, { ...structure, scriptDesign: {}, subjects: [] }), { items: storyboardEpisodes }];
const blueprintPath = scriptPath + '/structure/blueprint/extractions';
const blueprintReceipt = (state, errorCode = null) => call => {
  const { requestId, baseRevision } = requestBody(call);
  return asJson(task('script_blueprint_refresh', state, { requestId, baseRevision, errorCode }), 202);
};
const storyboardOutline = () => componentFixture('components/script/ScriptOutlineWorkspace', 'ScriptOutlineWorkspace', {
  ...tags('ScriptEpisodeOutline', 'ScriptStoryboardDocument', 'ScriptBlueprintEditor', 'TextButton'),
  getCreationTypeLabel: value => value, getVisualStyleLabel: value => value,
});

const uploadLabel = '正在上传并导入分镜表…';
const blueprintLabel = '正在根据分镜表梳理剧本设计与主体…';
const viewKey = 'miioo:script-view:' + projectId;

async function checkStoryboardLoading(view, label) {
  const loading = findNode(view, 'ScriptOutlineLoading');
  assert.equal(loading?.props.finalSectionTitle, '分镜脚本');
  const skeleton = await componentFixture('components/script/ScriptOutlineLoading', 'ScriptOutlineLoading', tags('ShimmerEffect'));
  const status = nodes(skeleton.render(loading.props)).find(node => node.props?.role === 'status');
  assert.ok(nodes(status).some(node => node.children.includes(label)));
  skeleton.unmount();
}

test('预检拒绝文件时留在创作入口，不闪骨架、不上传、不改变视图偏好', async () => {
  const calls = mockFetch([workspace({ text: '' })]);
  const ui = await scriptPageFixture();
  try {
    ui.render();
    await flush();
    const entry = findNode(ui.render(), 'ScriptEmptyState').props;
    for (const [select, file, reason] of [
      [entry.onStoryboardFileSelect, new File(['x'], '剧本.docx'), /仅支持 .xlsx/],
      [entry.onStoryboardFileSelect, new File([], '空表.xlsx'), /1 字节/],
      [entry.onScriptFileSelect, new File(['x'], '旧稿.doc'), /不支持 .doc/],
      [entry.onScriptFileSelect, new File(['文'.repeat(90000)], '超长.txt'), /256 KiB/],
    ]) {
      const rejected = select(file);
      assert.equal(findNode(ui.render(), 'ScriptOutlineLoading'), undefined);
      await rejected;
      assert.ok(findNode(ui.render(), 'ScriptEmptyState'));
      assert.match(ui.notices.at(-1)[0], reason);
    }
    assert.equal(calls.length, 1);
    assert.equal(localStorage.getItem(viewKey), null);
  } finally { ui.unmount(); }
});

test('分镜表预检通过立即显示导入骨架，上传或导入失败回到入口，视图偏好不变', async () => {
  const uploading = deferred(), importing = deferred();
  const calls = mockFetch([workspace({ text: '' }), () => uploading.promise, ...uploadResponses, () => importing.promise]);
  const ui = await scriptPageFixture();
  const start = () => findNode(ui.render(), 'ScriptEmptyState').props.onStoryboardFileSelect(workbookFile);
  try {
    ui.render();
    await flush();
    const first = start();
    await checkStoryboardLoading(ui.render(), uploadLabel);
    assert.equal(localStorage.getItem(viewKey), null);
    uploading.resolve(unavailable());
    await first;
    assert.ok(findNode(ui.render(), 'ScriptEmptyState'));
    assert.equal(localStorage.getItem(viewKey), null);
    assert.deepEqual(ui.notices.at(-1), ['暂时无法读取', 'error']);
    const second = start();
    await flush();
    assert.equal(calls.at(-1).url, base + '/storyboard-imports');
    await checkStoryboardLoading(ui.render(), uploadLabel);
    const message = '工作簿中没有包含有效镜头的工作表';
    importing.resolve(asJson({ error: { code: 'IMPORT_INVALID', message, requestId } }, 400));
    await second;
    assert.ok(findNode(ui.render(), 'ScriptEmptyState'));
    assert.equal(findNode(ui.render(), 'ScriptOutlineLoading'), undefined);
    assert.equal(localStorage.getItem(viewKey), null);
    assert.deepEqual(ui.notices.at(-1), [message, 'error']);
    assert.equal(calls.length, 6);
  } finally { ui.unmount(); localStorage.removeItem(viewKey); }
});

test('已返回对话的分镜表再次上传中止，保留原入口偏好和原编排', async () => {
  const upload = deferred();
  const calls = mockFetch([workbook(), uploadResponses[0], () => upload.promise]);
  const ui = await scriptPageFixture();
  try {
    ui.render();
    await flush();
    await findNode(ui.render(), 'Button', '返回对话').props.onClick();
    const importing = findNode(ui.render(), 'ScriptEmptyState').props.onStoryboardFileSelect(new File(['新表'], '新版.xlsx'));
    await flush();
    await checkStoryboardLoading(ui.render(), uploadLabel);
    assert.equal(localStorage.getItem(viewKey), 'dialogue');
    upload.reject(new DOMException('上传已中止', 'AbortError'));
    await importing;
    assert.deepEqual(ui.notices, [['上传已中止', 'error']]);
    assert.equal(localStorage.getItem(viewKey), 'dialogue');
    const entry = findNode(ui.render(), 'ScriptEmptyState');
    assert.equal(entry.props.hasBackToOutline, true);
    entry.props.onBackToOutline();
    assert.equal(findNode(ui.render(), 'ScriptOutlineWorkspace').props.storyboardFileName, workbookFile.name);
    assert.equal(calls.length, 3);
  } finally { ui.unmount(); localStorage.removeItem(viewKey); }
});

test('分镜表 201 后三路并行读回，模型未返回也先解锁，梳理复用唯一一次目录读取', async () => {
  const script = deferred(), episodes = deferred(), models = deferred(), receipt = deferred();
  const calls = mockFetch([workspace({ text: '' }), ...workbookUpload(3),
    () => script.promise, () => episodes.promise, () => models.promise, () => receipt.promise, workbook(4)]);
  const changed = [], published = [];
  const ui = await scriptPageFixture({ onEpisodesChange: value => changed.push(value), onScriptPublished: value => published.push(value) });
  try {
    ui.render();
    await flush();
    const importing = findNode(ui.render(), 'ScriptEmptyState').props.onStoryboardFileSelect(workbookFile);
    await flush();
    assert.deepEqual(calls.slice(5).map(call => call.url), [scriptPath, base + '/episodes', chatModelsPath]);
    script.resolve(asJson(workbook(), 200));
    await flush();
    assert.equal(changed.length, 0);
    assert.equal(localStorage.getItem(viewKey), null);
    episodes.resolve(asJson({ items: storyboardEpisodes }, 200));
    await flush();
    assert.deepEqual(changed, [subject.normalizeEpisodeListResponse(storyboardEpisodes)]);
    assert.deepEqual(published, changed);
    assert.equal(localStorage.getItem(viewKey), 'outline');
    assert.deepEqual(ui.notices, [['文件已导入', 'success']]);
    assert.equal(calls.length, 8);
    models.resolve(asJson(chatCatalog(), 200));
    await flush();
    await checkStoryboardLoading(ui.render(), blueprintLabel);
    checkCall(calls[8], blueprintPath, 'POST', { requestId: dramaId(requestBody(calls[8]).requestId), baseRevision: 3, modelRef });
    receipt.resolve(blueprintReceipt('succeeded')(calls[8]));
    await importing;
    assert.equal(calls.filter(call => call.url === chatModelsPath).length, 1);
    assert.equal(findNode(ui.render(), 'ScriptOutlineWorkspace').props.data.revision, 4);
  } finally { ui.unmount(); openScriptTaskJournal(ownerId, projectId).clear(); localStorage.removeItem(viewKey); }
});

test('模型目录先失败也等待分集解锁，在编排页内联报错且不自动重试', async () => {
  const episodes = deferred(), published = [];
  const calls = mockFetch([workspace({ text: '' }), ...workbookUpload(3), workbook(), () => episodes.promise, unavailable]);
  const ui = await scriptPageFixture({ onScriptPublished: value => published.push(value) });
  try {
    ui.render();
    await flush();
    const importing = findNode(ui.render(), 'ScriptEmptyState').props.onStoryboardFileSelect(workbookFile);
    await flush();
    assert.equal(calls.at(-1).url, chatModelsPath);
    assert.equal(published.length, 0);
    episodes.resolve(asJson({ items: storyboardEpisodes }, 200));
    await importing;
    assert.deepEqual(published, [subject.normalizeEpisodeListResponse(storyboardEpisodes)]);
    assert.deepEqual(ui.notices, [['文件已导入', 'success']]);
    const view = ui.render();
    assert.ok(findNode(view, 'ScriptOutlineWorkspace'));
    const alert = nodes(view).find(node => node.props?.role === 'alert');
    const reason = findNode(alert, 'span');
    assert.deepEqual(reason.children, ['暂时无法读取']);
    assert.equal(reason.props.title, '暂时无法读取');
    assert.ok(findNode(alert, 'Button', '重试梳理蓝图'));
    assert.equal(calls.length, 8);
  } finally { ui.unmount(); localStorage.removeItem(viewKey); }
});

test('新项目导入 XLSX 先解锁主体与分镜，再按最新版本自动梳理蓝图，下一步不再发布结构', async () => {
  const home = readFileSync(new URL('../src/pages/Home.jsx', import.meta.url), 'utf8');
  const steps = new Set(), navigation = [];
  const deps = {
    useCallback: callback => callback, getAuthSessionGeneration: () => 1, projectDetailOwner: { current: { id: projectId, session: 1 } },
    handleUnlockStep: step => steps.add(step), setEpisodesReadProjectId() {}, setConfirmedEditingEpisodes() {},
    apiGetProjectOverview: async () => overview, setProjectOverview() {}, showToast: assert.fail,
  };
  const published = new Function(...Object.keys(deps), [
    home.match(/^const STORYBOARD_STATUSES = .+;$/m)[0],
    home.slice(home.indexOf('  const handleScriptPublished ='), home.indexOf('  const handleNavChange =')),
    'return handleScriptPublished;',
  ].join('\n'))(...Object.values(deps));
  const updated = [], journal = openScriptTaskJournal(ownerId, projectId);
  const calls = mockFetch([workspace({ text: '' }), ...importResponses(), chatCatalog(), blueprintReceipt('pending'),
    () => asJson(task('script_blueprint_refresh', 'succeeded', { ...journal.read().input, settledRevision: 4 }), 200), workbook(4)]);
  const ui = await scriptPageFixture({ onEpisodesChange: items => updated.push(items), onScriptPublished: items => published(projectId, items),
    onGoToSubject: (...args) => navigation.push(args) });
  try {
    ui.render();
    await flush();
    const importing = findNode(ui.render(), 'ScriptEmptyState').props.onStoryboardFileSelect(workbookFile);
    await flush();
    assert.deepEqual(updated, [subject.normalizeEpisodeListResponse(storyboardEpisodes)]);
    assert.deepEqual([...steps], ['subject', 'storyboard']);
    assert.ok(findNode(ui.render(), 'ScriptOutlineLoading'));
    assert.equal(journal.read().taskId, taskId);
    checkCall(calls[8], blueprintPath, 'POST', { requestId: journal.read().input.requestId, baseRevision: 3, modelRef });
    await importing;
    assert.equal(journal.read(), null);
    const view = ui.render({ isSubjectUnlocked: steps.has('subject') });
    const outline = findNode(view, 'ScriptOutlineWorkspace').props;
    assert.equal(outline.outlineType, 'storyboard');
    assert.equal(outline.storyboardFileName, workbookFile.name);
    assert.equal(outline.data.scriptDesign.synopsis, structure.scriptDesign.storySynopsis);
    assert.deepEqual(outline.data.subjects.characters, [structure.subjects[0]]);
    assert.deepEqual(nodes(view).filter(node => node.type === 'Button').map(node => node.children[0]),
      ['返回对话', '下载剧本', '下一步：生成主体']);
    await findNode(view, 'Button', '下一步：生成主体').props.onClick();
    assert.deepEqual(navigation, [['char']]);
    assert.deepEqual(calls.slice(4).map(call => call.url), [base + '/storyboard-imports', scriptPath, base + '/episodes',
      chatModelsPath, blueprintPath, base + '/tasks/' + taskId, scriptPath]);
    assert.deepEqual(ui.notices, [['文件已导入', 'success']]);
    for (const status of ['scripted', 'editing', 'edited']) {
      steps.clear();
      published(projectId, [episode, { ...episode, id: uuid(29), status }]);
      assert.deepEqual([...steps], status === 'scripted' ? ['subject'] : ['subject', 'storyboard']);
    }
  } finally { ui.unmount(); journal.clear(); localStorage.removeItem('miioo:script-view:' + projectId); }
});

for (const [message, responses] of [
  ['请先在模型配置中设置默认对话模型', [chatCatalog([], [])]],
  ['模型上下文预算不足', [chatCatalog(), () => asJson({ error: {
    code: 'MODEL_CONTEXT_BUDGET_INSUFFICIENT', message: '模型上下文预算不足', requestId,
  } }, 409)]],
  ['另一窗口已更新蓝图', [chatCatalog(), () => asJson({ error: {
    code: 'REVISION_CONFLICT', message: '另一窗口已更新蓝图', requestId,
  } }, 409)]],
  ['暂时无法读取', [chatCatalog(), unavailable]],
  ['模型返回的内容不符合要求，请调整输入或切换模型后重试', [chatCatalog(), blueprintReceipt('failed', 'MODEL_OUTPUT_INVALID')]],
]) {
  test('自动梳理失败保留分镜原件、编辑和下一步，内联提示并可重试 ' + message, async () => {
    const calls = mockFetch([workspace({ text: '' }), ...importResponses(), ...responses]);
    const ui = await scriptPageFixture(), outline = await storyboardOutline();
    const journal = openScriptTaskJournal(ownerId, projectId);
    try {
      ui.render();
      await flush();
      await findNode(ui.render(), 'ScriptEmptyState').props.onStoryboardFileSelect(workbookFile);
      const view = ui.render();
      const alert = nodes(view).find(node => node.props?.role === 'alert');
      assert.ok(nodes(alert).some(node => node.children.some(value => typeof value === 'string' && value.includes(message))));
      const retry = findNode(alert, 'Button', '重试梳理蓝图');
      assert.ok(retry && !retry.props.disabled);
      assert.ok(findNode(view, 'Button', '下载剧本'));
      assert.ok(findNode(view, 'Button', '下一步：生成主体'));
      assert.equal(findNode(view, 'Button', '修改剧本'), undefined);
      const props = findNode(view, 'ScriptOutlineWorkspace').props;
      assert.equal(props.data.episodes[0].itemId, itemId);
      const content = outline.render(props);
      assert.equal(findNode(content, 'ScriptStoryboardDocument').props.fileName, workbookFile.name);
      assert.ok(findNode(content, 'TextButton', '编辑设计'));
      assert.deepEqual(calls.slice(7).map(call => call.url), [chatModelsPath, blueprintPath].slice(0, responses.length));
      if (message === '模型返回的内容不符合要求，请调整输入或切换模型后重试') {
        assert.equal(journal.read(), null);
        const retryCalls = mockFetch([workbook(), chatCatalog(), blueprintReceipt('succeeded'), workbook(4)]);
        await retry.props.onClick();
        assert.deepEqual(retryCalls.map(call => call.url), [scriptPath, chatModelsPath, blueprintPath, scriptPath]);
        assert.notEqual(requestBody(retryCalls[2]).requestId, requestBody(calls[8]).requestId);
        assert.equal(findNode(ui.render(), 'ScriptOutlineWorkspace').props.data.revision, 4);
        assert.equal(findNode(ui.render(), 'Button', '重试梳理蓝图'), undefined);
      } else if (message === '暂时无法读取') {
        const retryCalls = mockFetch([blueprintReceipt('succeeded'), workbook(4)]);
        await retry.props.onClick();
        checkCall(retryCalls[0], blueprintPath, 'POST', requestBody(calls[8]));
        assert.equal(journal.read(), null);
        assert.equal(findNode(ui.render(), 'ScriptOutlineWorkspace').props.data.revision, 4);
      }
    } finally { ui.unmount(); outline.unmount(); journal.clear(); localStorage.removeItem('miioo:script-view:' + projectId); }
  });
}

test('分镜蓝图按活动任务或原请求续接，刷新期间只读，终态失败清理后不重跑', async () => {
  const journal = openScriptTaskJournal(ownerId, projectId);
  const action = 'script_blueprint_refresh';
  const input = { modelRef, requestId, baseRevision: 3 };
  for (const source of ['active', 'journal', 'failed', 'reload']) {
    const details = deferred();
    const finalRead = deferred();
    const current = source === 'active' ? { ...workbook(), activeTasks: [{ id: taskId, state: 'running' }] } : workbook();
    if (source === 'journal' || source === 'failed') journal.save({ action, taskId, input });
    const calls = mockFetch([current, source === 'failed' ? task(action, 'failed', { ...input, errorCode: 'MODEL_OUTPUT_INVALID' })
      : () => details.promise, () => finalRead.promise]);
    const ui = await scriptPageFixture();
    try {
      ui.render();
      await flush();
      if (source === 'active' || source === 'journal') {
        assert.ok(findNode(ui.render(), 'ScriptOutlineLoading'));
        assert.equal(findNode(ui.render(), 'Button', '下一步：生成主体'), undefined);
        details.resolve(asJson(task(action, 'succeeded', { ...input, settledRevision: 4 }), 200));
        await flush();
        await checkStoryboardLoading(ui.render(), blueprintLabel);
        finalRead.resolve(asJson(workbook(4), 200));
        await flush();
        assert.equal(findNode(ui.render(), 'ScriptOutlineWorkspace').props.data.revision, 4);
      } else {
        assert.ok(findNode(ui.render(), 'ScriptOutlineWorkspace'));
        assert.equal(Boolean(findNode(ui.render(), 'Button', '重试梳理蓝图')), source === 'failed');
      }
      assert.equal(journal.read(), null);
      const paths = [scriptPath, base + '/tasks/' + taskId, scriptPath];
      assert.deepEqual(calls.map(call => call.url), paths.slice(0, source === 'reload' ? 1 : source === 'failed' ? 2 : 3));
      assert.ok(calls.every(call => (call.options.method ?? 'GET') === 'GET'));
    } finally { ui.unmount(); localStorage.removeItem('miioo:script-view:' + projectId); }
  }
});

test('分镜表查询活动任务详情失败只允许重新读取，读回主体任务后释放编排', async () => {
  const current = { ...workbook(), activeTasks: [{ id: taskId, state: 'running' }] };
  const calls = mockFetch([current, unavailable, current, task('subject_extract', 'running')]);
  const ui = await scriptPageFixture();
  try {
    ui.render();
    await flush();
    const failed = ui.render();
    assert.ok(findNode(failed, 'ScriptOutlineWorkspace'));
    assert.equal(findNode(failed, 'Button', '重试梳理蓝图'), undefined);
    findNode(failed, 'Button', '重新读取').props.onClick();
    ui.render();
    await flush();
    assert.ok(findNode(ui.render(), 'Button', '下一步：生成主体'));
    assert.deepEqual(calls.map(call => call.url), [scriptPath, base + '/tasks/' + taskId, scriptPath, base + '/tasks/' + taskId]);
    assert.ok(calls.every(call => (call.options.method ?? 'GET') === 'GET'));
  } finally { ui.unmount(); }
});

test('分镜表手动重梳终态失败后，内联重试沿用指令并按最新版本重新提交', async () => {
  const calls = mockFetch([workbook(), workbook(), chatCatalog(), blueprintReceipt('failed', 'MODEL_OUTPUT_INVALID'),
    workbook(4), chatCatalog(), blueprintReceipt('succeeded'), workbook(5)]);
  const ui = await scriptPageFixture();
  try {
    ui.render();
    await flush();
    const instruction = '突出侦探最后的发现';
    const outline = findNode(ui.render(), 'ScriptOutlineWorkspace');
    const refreshing = outline.props.onBlueprintExtract({ instruction, baseRevision: 3 });
    await checkStoryboardLoading(ui.render(), blueprintLabel);
    assert.equal(await refreshing, false);
    await findNode(ui.render(), 'Button', '重试梳理蓝图').props.onClick();
    checkCall(calls[6], blueprintPath, 'POST', {
      requestId: dramaId(requestBody(calls[6]).requestId), baseRevision: 4, modelRef, instruction,
    });
    assert.notEqual(requestBody(calls[3]).requestId, requestBody(calls[6]).requestId);
    assert.equal(findNode(ui.render(), 'ScriptOutlineWorkspace').props.data.revision, 5);
  } finally { ui.unmount(); openScriptTaskJournal(ownerId, projectId).clear(); }
});

test('已发布分镜表可直接改设计、编辑主体与重梳，归档或快照只读', async () => {
  const patch = { op: 'updateDesign', changes: { worldSetting: '修订的人造山城' } };
  const edited = workbook(4, { ...structure, scriptDesign: { ...structure.scriptDesign, ...patch.changes } });
  const snapshot = workbook();
  snapshot.structure.data = null;
  const calls = mockFetch([workbook(), edited, edited, edited, chatCatalog(), blueprintReceipt('succeeded'), workbook(5), snapshot]);
  const ui = await scriptPageFixture({ isSubjectUnlocked: true }), outline = await storyboardOutline();
  const view = () => outline.render(findNode(ui.render(), 'ScriptOutlineWorkspace').props);
  const editor = () => findNode(view(), 'ScriptBlueprintEditor').props;
  try {
    ui.render();
    await flush();
    assert.equal(findNode(view(), 'ScriptEpisodeOutline'), undefined);
    const group = nodes(view()).find(node => node.props?.title === '角色').props;
    group.onAdd();
    assert.equal(editor().editor.kind, 'character');
    group.onEdit(group.items[0]);
    assert.equal(editor().editor.subject.name, '角色');
    editor().onClose();
    findNode(view(), 'TextButton', '编辑设计').props.onClick();
    assert.equal(await editor().onPatch(patch), true);
    checkCall(calls[1], scriptPath + '/structure', 'PATCH', {
      requestId: dramaId(requestBody(calls[1]).requestId), baseRevision: 3, operations: [patch],
    });
    assert.equal(editor().design.world, patch.changes.worldSetting);
    editor().onClose();
    findNode(view(), 'TextButton', '重新梳理蓝图').props.onClick();
    assert.equal(await editor().onExtract('按分镜重梳'), true);
    checkCall(calls[5], blueprintPath, 'POST', {
      requestId: dramaId(requestBody(calls[5]).requestId), baseRevision: 4, modelRef, instruction: '按分镜重梳',
    });
    assert.deepEqual(calls.slice(2).map(call => call.url), [scriptPath, scriptPath, chatModelsPath, blueprintPath, scriptPath]);
    ui.render({ archived: true });
    assert.equal(findNode(view(), 'TextButton', '编辑设计'), undefined);
  } finally { ui.unmount(); outline.unmount(); openScriptTaskJournal(ownerId, projectId).clear(); }
  const readOnly = await scriptPageFixture(), content = await storyboardOutline();
  try {
    readOnly.render();
    await flush();
    const tree = content.render(findNode(readOnly.render(), 'ScriptOutlineWorkspace').props);
    assert.equal(findNode(tree, 'TextButton', '重新梳理蓝图'), undefined);
    assert.equal(nodes(tree).find(node => node.props?.title === '角色').props.onEdit, undefined);
    assert.ok(findNode(tree, 'ScriptStoryboardDocument'));
  } finally { readOnly.unmount(); content.unmount(); }
});

test('工作区已发布且未进入修改时，解锁状态同步前也可直接进入主体', async () => {
  const calls = mockFetch([workspace({ stage: 'published', structure: scriptStructure(2, true) })]);
  const navigation = [];
  const ui = await scriptPageFixture({ onGoToSubject: tab => navigation.push(tab) });
  try {
    ui.render();
    await flush();
    await findNode(ui.render(), 'Button', '下一步：生成主体').props.onClick();
    assert.deepEqual(navigation, ['char']);
    assert.equal(calls.length, 1);
  } finally { ui.unmount(); }
});

test('文本剧本通过预检后、重开完成前卡片已禁用点击和键盘，导入失败后恢复', async () => {
  const reopening = deferred(), uploading = deferred();
  const calls = mockFetch([workbook(), () => reopening.promise, () => uploading.promise]);
  const ui = await scriptPageFixture();
  const empty = await componentFixture('components/script/ScriptEmptyState', 'ScriptEmptyState', tags('Button', 'ScriptCreationEntry'));
  const entry = await componentFixture('components/script/ScriptCreationEntry', 'ScriptCreationEntry', tags('ScriptUploadCard', 'InputCard'));
  const card = await componentFixture('components/script/ScriptUploadCard', 'ScriptUploadCard', tags('IconButton'));
  const renderCard = () => {
    const state = empty.render(findNode(ui.render(), 'ScriptEmptyState').props);
    const choices = entry.render(findNode(state, 'ScriptCreationEntry').props);
    return card.render(findNode(choices, 'ScriptUploadCard').props);
  };
  const trigger = button => {
    button.props.onClick();
    for (const key of ['Enter', ' ']) button.props.onKeyDown({ key, preventDefault() {} });
  };
  try {
    ui.render();
    await flush();
    await findNode(ui.render(), 'Button', '返回对话').props.onClick();
    let clicks = 0;
    const input = findNode(renderCard(), 'input');
    input.props.ref.current = { click: () => { clicks++; } };
    const file = new File(['正文'], '新稿.txt');
    input.props.onChange({ target: { files: [file], value: file.name } });
    await flush();
    assert.equal(calls[1].url, scriptPath + '/reopen');
    const busy = renderCard();
    assert.equal(busy.props['aria-busy'], true);
    assert.equal(busy.props['aria-disabled'], true);
    assert.equal(findNode(busy, 'input').props.disabled, true);
    assert.ok(nodes(busy).some(node => node.children.includes('正在上传并导入…')));
    trigger(busy);
    assert.equal(clicks, 0);
    reopening.resolve(asJson({ stage: 'dialogue', revision: 4, text: '', conversationId: null }, 201));
    await flush();
    assert.equal(calls[2].url, '/api/v1/assets/uploads');
    assert.equal(renderCard().props['aria-busy'], true);
    uploading.resolve(unavailable());
    await flush();
    const ready = renderCard();
    assert.ok(!ready.props['aria-busy'] && !ready.props['aria-disabled']);
    trigger(ready);
    assert.equal(clicks, 3);
    assert.equal(calls.length, 3);
    assert.deepEqual(ui.notices, [['暂时无法读取', 'error']]);
  } finally {
    ui.unmount(); empty.unmount(); entry.unmount(); card.unmount(); localStorage.removeItem(viewKey);
  }
});

test('上传卡片透传原文件，剧本页统一提示旧版 DOC 和后端 PDF 正文超限', async () => {
  const calls = mockFetch([workspace({ text: '' }), { assetId, uploadUrl: 'https://fixture.invalid/object', uploadHeaders: {} },
    () => new Response(null), { assetId, status: 'ready' },
    () => asJson({ error: { code: 'SCRIPT_TOO_LARGE', message: 'SCRIPT_TOO_LARGE', requestId } }, 413)]);
  const ui = await scriptPageFixture();
  const card = await componentFixture('components/script/ScriptUploadCard', 'ScriptUploadCard', tags('IconButton'));
  try {
    ui.render();
    await flush();
    const select = findNode(ui.render(), 'ScriptEmptyState').props.onScriptFileSelect;
    const input = findNode(card.render({ onFileSelect: select }), 'input');
    const target = { files: [new File(['doc'], '剧本.doc')], value: '剧本.doc' };
    input.props.onChange({ target });
    await flush();
    assert.equal(target.value, '');
    assert.equal(calls.length, 1);
    const pdf = new File(['pdf'], '剧本.pdf');
    pdf.text = () => assert.fail('不能解析 PDF');
    await select(pdf);
    assert.deepEqual(ui.notices, [['不支持 .doc 格式，请先转换为 .docx 再上传', 'error'],
      ['剧本正文按 UTF-8 编码不能超过 256 KiB', 'error']]);
  } finally { ui.unmount(); card.unmount(); }
});

test('主体页只读一次首集，工作簿直接进入，读取失败留在原页，普通分镜仍需确认', async () => {
  const lookup = deferred();
  const calls = mockFetch([() => lookup.promise, unavailable, { set: { sourceId: null }, shots: [] }]);
  const notices = [], regenerate = [];
  const page = await componentFixture('pages/SubjectPage', 'SubjectPage', {
    useMemo: compute => compute(), useAvailableModels: () => ({ models: [], defaultModel: null }),
    useDramaSubjectTasks: () => ({ active: {}, outcomes: {} }), normalizeSubjectImageModels,
    getAuthRequestSignal: request.getAuthRequestSignal, showGlobalToast: (...entry) => notices.push(entry),
    apiGetDramaStoryboard: (await import('../src/api/dramaStoryboard.js')).apiGetDramaStoryboard,
    ...tags('SubjectWorkspace', 'SubjectEmptyIcons', 'ConfirmStoryboardModal'),
  });
  const render = () => page.render({ projectId, ownerId, episodes: [episode, { ...episode, id: uuid(29) }],
    isStoryboardGenerated: true, onStartStoryboard: () => regenerate.push(false), onRegenerateStoryboard: () => regenerate.push(true) });
  try {
    const waiting = render().props.onStartStoryboard();
    await render().props.onStartStoryboard();
    assert.equal(calls.length, 1);
    checkCall(calls[0], '/api/v1/drama-episodes/' + episodeId + '/storyboard', 'GET');
    assert.deepEqual(regenerate, []);
    lookup.resolve(asJson({ set: { sourceId: assetId }, shots: [] }, 200));
    await waiting;
    assert.deepEqual(regenerate, [false]);
    assert.equal(findNode(render(), 'ConfirmStoryboardModal'), undefined);
    await render().props.onStartStoryboard();
    assert.deepEqual(notices, [['暂时无法读取', 'error']]);
    assert.equal(findNode(render(), 'ConfirmStoryboardModal'), undefined);
    await render().props.onStartStoryboard();
    assert.deepEqual(regenerate, [false]);
    await findNode(render(), 'ConfirmStoryboardModal').props.onConfirm();
    assert.deepEqual(regenerate, [false, true]);
  } finally { page.unmount(); }
});

test('分镜头部只在提供工作簿动作时展示补词链接，遵循只读与生成禁用状态', async () => {
  const header = await componentFixture('components/storyboard/StoryboardHeader', 'StoryboardHeader',
    tags('EpisodeSelector', 'TextButton', 'StoryboardBatchToolbar'));
  const link = props => findNode(header.render(props), 'TextButton', '基于表格补齐提示词');
  let submitted = 0;
  const props = { onFillWorkbookPrompts: () => submitted++ };
  assert.equal(link({}), undefined);
  assert.equal(link({ ...props, readOnly: true }).props.disabled, true);
  assert.equal(link({ ...props, generationDisabled: true }).props.disabled, true);
  const action = link(props);
  assert.equal(action.props.variant, 'link');
  assert.equal(action.props.disabled, false);
  assert.equal(submitted, 0);
  action.props.onClick();
  assert.equal(submitted, 1);
});

test('剧本对话异步失败时在页面显示中文反馈', async t => {
  const bound = workspace(mutationWorkspace('dialogue', '', 4));
  const samples = [
    ['MODEL_QUOTA_EXCEEDED', '对话未能完成：当前服务商余额或额度不足，请充值或更换模型'],
    ['MODEL_AUTH_FAILED', '对话未能完成：当前服务商 API Key 鉴权失败，请检查配置'],
    ['MODEL_RATE_LIMITED', '对话未能完成：当前服务商请求过于频繁，请稍后重试'],
    ['MODEL_CONTEXT_OVERFLOW', '对话未能完成：对话内容超出当前模型上下文长度上限'],
    ['MODEL_TIMEOUT', '对话未能完成：当前模型响应超时，请稍后重试'],
    ['MODEL_UPSTREAM_ERROR', '对话未能完成：当前服务商暂时无法完成回复，请稍后重试'],
    ['TURN_STEP_BUDGET_EXCEEDED', '对话未能完成：本轮推理步数已达上限，请简化问题后重试'],
    ['CUSTOM_PROVIDER_DISABLED', '对话未能完成：自定义服务商入口已关闭'],
    ['CUSTOM_PROVIDER_LOOPBACK_DISABLED', '对话未能完成：当前未开启本地回环地址支持'],
    ['PROVIDER_BASE_URL_INVALID', '对话未能完成：Base URL 须为合法的公网 HTTP/HTTPS 地址（未开启本地地址时不支持 127.0.0.1）'],
    ['MODEL_FAILED', '对话未能完成，请稍后重试'],
    [undefined, '对话未能完成，请稍后重试'],
  ];
  for (const [code, expected] of samples) {
    await t.test(code ?? '缺少错误码', async () => {
      let messageId;
      const calls = mockFetch([bound, history([], -1), conversationStream(), bound, { modelRef }, conversationStream(),
        call => {
          messageId = requestBody(call).requestId;
          return asJson(turn('accepted', messageId), 202);
        }, () => asJson({ ...turn('failed', messageId), error: code }, 200), history([], -1)]);
      const ui = await scriptPageFixture();
      try {
        ui.render();
        await flush();
        await ui.send('写剧本', null, null);
        checkCall(calls[7], `${chatPath}/requests/${messageId}`, 'GET');
        assert.equal(calls.length, 9);
        const alert = nodes(ui.render()).find(node => node.props?.role === 'alert');
        assert.equal(alert?.children[0], expected);
      } finally {
        ui.unmount();
        localStorage.removeItem(scriptTurnKey);
        localStorage.removeItem(`miioo:script-view:${projectId}`);
      }
    });
  }
});

test('恢复剧本对话收到 SSE error 时在页面显示连接失败提示', async () => {
  const bound = workspace(mutationWorkspace('dialogue', '', 4));
  const calls = mockFetch([bound, history([], -1), () => new Response(
    'event: error\ndata: {"type":"error","code":"AUTH_UNAVAILABLE"}\n\n',
    { headers: { 'content-type': 'text/event-stream' } },
  )]);
  const ui = await scriptPageFixture();
  try {
    ui.render();
    await flush();
    checkCall(calls[2], `${chatPath}/events`, 'GET');
    const alert = nodes(ui.render()).find(node => node.props?.role === 'alert');
    assert.equal(alert?.children[0], '对话连接失败，请稍后重试');
  } finally {
    ui.unmount();
    localStorage.removeItem(`miioo:script-view:${projectId}`);
  }
});

test('恢复剧本对话建流前遇到 HTTP 鉴权不可用时显示中文提示', async () => {
  const bound = workspace(mutationWorkspace('dialogue', '', 4));
  const calls = mockFetch([bound, history([], -1), () => asJson({ error: {
    code: 'AUTH_UNAVAILABLE', message: 'AUTH_UNAVAILABLE', requestId,
  } }, 503)]);
  const ui = await scriptPageFixture();
  try {
    ui.render();
    await flush();
    checkCall(calls[2], `${chatPath}/events`, 'GET');
    const alert = nodes(ui.render()).find(node => node.props?.role === 'alert');
    assert.equal(alert?.children[0], '暂时无法读取对话，请稍后重试');
  } finally {
    ui.unmount();
    localStorage.removeItem(`miioo:script-view:${projectId}`);
  }
});

test('剧本对话选模 HTTP 拒绝时映射纯错误码并保留服务端文字', async t => {
  const bound = workspace(mutationWorkspace('dialogue', '', 4));
  const code = 'PROVIDER_NOT_CONFIGURED';
  for (const [message, expected] of [
    [code, '请先配置 OneLinkAI API Key'],
    ['请选择其他可用服务商', '请选择其他可用服务商'],
  ]) {
    await t.test(message, async () => {
      const calls = mockFetch([bound, history([], -1), conversationStream(), bound,
        () => asJson({ error: { code, message, requestId } }, 404)]);
      const ui = await scriptPageFixture();
      try {
        ui.render();
        await flush();
        await ui.send('写剧本', null, null);
        checkCall(calls[4], `${chatPath}/model`, 'PUT', { modelRef });
        assert.equal(calls.length, 5);
        const alert = nodes(ui.render()).find(node => node.props?.role === 'alert');
        assert.equal(alert?.children[0], expected);
      } finally {
        ui.unmount();
        localStorage.removeItem(`miioo:script-view:${projectId}`);
      }
    });
  }
});

test('原输入卡首轮和后续完成后自动采纳，每轮按工作区新版本立即露出确认入口', async () => {
  const empty = workspace({ text: '' });
  const manualModel = { ...chatModel, modelRef: 'custom:model:efc4bd47-3611-41bf-af02-7ea53e3f30c4', name: '手选对话模型 A',
    providerId: 'custom-card', providerName: '自定义服务商', providerKind: 'custom' };
  const bound = workspace(mutationWorkspace('dialogue', '', 4));
  const initialDraft = adoptedWorkspace('首轮正文', 5, 4, 90);
  const secondDraft = adoptedWorkspace('补全正文', 6, 2, null);
  const payloads = [];
  const accept = call => {
    const { requestId } = requestBody(call);
    payloads.push(requestBody(call));
    return asJson(turn('accepted', requestId), 202);
  };
  const confirmed = workspace({ ...secondDraft, stage: 'structured', revision: 7, structure: scriptStructure(7) });
  const calls = mockFetch([empty, empty, { conversationId }, bound, { modelRef: manualModel.modelRef }, conversationStream(), accept,
    () => asJson(turn('completed', payloads.at(-1).requestId), 200),
    bound, initialDraft, workspace(initialDraft), completeHistory(initialDraft.text),
    workspace(initialDraft), { modelRef: manualModel.modelRef }, conversationStream(), accept,
    () => asJson(turn('completed', payloads.at(-1).requestId), 200),
    workspace(initialDraft), secondDraft, workspace(secondDraft), completeHistory(secondDraft.text, 36),
    chatCatalog([manualModel, chatModel]),
    call => asJson(task('script_confirm', 'succeeded', { requestId: requestBody(call).requestId }), 202),
    confirmed]);
  const ui = await scriptPageFixture({ models: [chatModel, manualModel] });
  try {
    ui.render();
    await flush();
    assert.deepEqual(ui.links(), []);
    const picker = findNode(ui.composer().props.toolbar, 'Select').props;
    assert.deepEqual(picker.options.map(group => [group.id, group.label, group.options[0].value]), [
      [chatModel.providerId, chatModel.providerName, chatModel.modelRef],
      [manualModel.providerId, manualModel.providerName, manualModel.modelRef],
    ]);
    picker.onChange(manualModel.modelRef);
    await ui.send('请编写剧本', 4, 90);
    assert.deepEqual(ui.links().map(link => link.children[0]), ['确认初稿，进入剧本编排']);
    assert.equal(findNode(ui.composer().props.toolbar, 'EpisodeCountSelector').props.value, 4);
    assert.equal(findNode(ui.composer().props.toolbar, 'EpisodeDurationSelector').props.value, 90);
    await ui.send('继续补充人物', 2, null);
    assert.deepEqual(ui.links().map(link => link.children[0]), ['确认初稿，进入剧本编排']);
    assert.deepEqual(ui.notices, []);
    assert.notEqual(payloads[0].requestId, payloads[1].requestId);
    assert.deepEqual(requestBody(calls[4]), { modelRef: manualModel.modelRef });
    assert.deepEqual(requestBody(calls[13]), { modelRef: manualModel.modelRef });
    checkCall(calls[6], `${chatPath}/messages`, 'POST', { requestId: payloads[0].requestId, text: '【目标集数：4集；单集时长：90秒】\n请编写剧本' });
    checkCall(calls[15], `${chatPath}/messages`, 'POST', { requestId: payloads[1].requestId, text: '【目标集数：2集；单集时长：自动】\n继续补充人物' });
    for (const [offset, payload, baseRevision] of [[7, payloads[0], 4], [16, payloads[1], 5]]) {
      checkCall(calls[offset], `${chatPath}/requests/${payload.requestId}`, 'GET');
      checkCall(calls[offset + 1], scriptPath, 'GET');
      const adoption = requestBody(calls[offset + 2]);
      checkCall(calls[offset + 2], `${scriptPath}/adoptions`, 'POST', {
        requestId: dramaId(adoption.requestId), baseRevision, conversationId, turnRequestId: payload.requestId,
      });
      checkCall(calls[offset + 3], scriptPath, 'GET');
      checkCall(calls[offset + 4], chatHistoryPath(offset === 7 ? -1 : 33), 'GET');
    }
    await ui.links()[0].props.onClick();
    checkCall(calls[21], chatModelsPath, 'GET');
    checkCall(calls[22], `${scriptPath}/confirm`, 'POST', {
      requestId: dramaId(requestBody(calls[22]).requestId), baseRevision: 6, modelRef,
    });
    assert.equal(calls.length, 24);
  } finally { ui.unmount(); localStorage.removeItem(scriptTurnKey); localStorage.removeItem(`miioo:script-view:${projectId}`); }
});

test('输入卡无有效默认时保留草稿并禁发，配置更新保留仍可运行的手选模型', async () => {
  const other = { ...chatModel, modelRef: 'onelink:model:next', name: '新默认' };
  const calls = mockFetch([workspace({ text: '' })]);
  const ui = await scriptPageFixture({ models: [chatModel, other], defaultModel: null });
  const select = () => findNode(ui.composer().props.toolbar, 'Select').props;
  const send = () => findNode(ui.composer().props.toolbar, 'SendButton').props;
  try {
    ui.render();
    await flush();
    findNode(ui.composer(), 'textarea').props.onChange({ target: { value: '保留的对话草稿' } });
    assert.equal(select().value, '');
    assert.equal(select().displayValue, '请选择对话模型');
    assert.equal(send().disabled, true);
    await send().onClick();
    assert.equal(calls.length, 1);
    assert.equal(findNode(ui.composer(), 'textarea').props.value, '保留的对话草稿');

    ui.setCatalog({ defaultModel: chatModel });
    assert.equal(select().value, chatModel.modelRef);
    ui.setCatalog({ defaultModel: other });
    assert.equal(select().value, other.modelRef);
    select().onChange(chatModel.modelRef);
    assert.equal(select().value, chatModel.modelRef);
    ui.setCatalog({ defaultModel: null });
    assert.equal(select().value, chatModel.modelRef);
    assert.equal(send().disabled, false);
    ui.setCatalog({ models: [other], defaultModel: null });
    assert.equal(select().value, '');
    assert.equal(send().disabled, true);
  } finally { ui.unmount(); }
});

test('截断保留原对话与已采纳正文，用户输入续写时才提交新一轮', async () => {
  const originalText = '第1集 傍晚';
  const partialText = '第2集 雨还在下';
  const nextText = '第2集 雨还在下，门开了。';
  const original = workspace(adoptedWorkspace(originalText, 4, 3, 60));
  const latest = adoptedWorkspace(originalText + '\n' + nextText, 5, 3, 60);
  const ui = await scriptPageFixture();
  const first = mockFetch([original, completeHistory(originalText), conversationStream(), original, { modelRef }, conversationStream(),
    call => asJson({ ...turn('completed', requestBody(call).requestId), truncation }, 202), completeHistory(partialText, 36)]);
  try {
    ui.render();
    await flush();
    await ui.send('写第二集', 3, 60);
    const partial = findNode(ui.render(), 'ScriptMessageArea').props;
    assert.deepEqual(partial.messages.map(item => item.content), [originalText, partialText]);
    assert.equal(partial.currentScript, originalText);
    assert.deepEqual(ui.links().map(link => link.children[0]), ['确认初稿，进入剧本编排']);
    assert.ok(nodes(ui.render()).some(node => node.props?.role === 'alert' && node.children.includes('本轮回复已达输出上限，已保留在对话中。需要续写时，请在输入框发送“继续写”。')));
    assert.deepEqual(first.filter(call => call.options.method === 'POST').map(call => call.url), [`${chatPath}/messages`]);

    const next = mockFetch([original, { modelRef }, conversationStream(),
      call => asJson(turn('completed', requestBody(call).requestId), 202), original, latest, workspace(latest), completeHistory(nextText, 39)]);
    await ui.send('继续写', 3, 60);
    const sent = requestBody(next[3]);
    assert.notEqual(sent.requestId, requestBody(first[6]).requestId);
    assert.equal(sent.text, '【目标集数：3集；单集时长：60秒】\n继续写');
    assert.deepEqual(next.filter(call => call.options.method === 'POST').map(call => call.url), [`${chatPath}/messages`, `${scriptPath}/adoptions`]);
    assert.equal(requestBody(next[5]).turnRequestId, sent.requestId);
    const adopted = findNode(ui.render(), 'ScriptMessageArea').props;
    assert.equal(adopted.currentScript, latest.text);
    assert.deepEqual(adopted.messages.map(item => item.content), [originalText, partialText, nextText]);
    assert.equal(localStorage.getItem(scriptTurnKey), null);
  } finally { ui.unmount(); localStorage.removeItem(scriptTurnKey); localStorage.removeItem(`miioo:script-view:${projectId}`); }
});

test('初读从工作区获取已有大纲，采纳新轮后保持新稿确认入口', async () => {
  const previous = workspace({ ...mutationWorkspace('structured', '旧稿正文', 5), structure: scriptStructure(5) });
  const adoption = deferred();
  let messageId;
  const calls = mockFetch([previous, completeHistory(previous.text), conversationStream(),
    previous, { modelRef }, conversationStream(), call => {
      messageId = requestBody(call).requestId;
      return asJson(turn('completed', messageId), 202);
    }, previous, () => adoption.promise, workspace(adoptedWorkspace('本轮新稿', 6)), completeHistory('本轮新稿', 36)]);
  rememberScriptView(projectId, false);
  const ui = await scriptPageFixture();
  try {
    ui.render();
    await flush();
    assert.deepEqual(ui.links().map(link => link.children[0]), ['回到剧本编排', '确认内容，重新编排剧本']);
    checkCall(calls[0], scriptPath, 'GET');
    assert.equal(calls.length, 3);

    const sending = ui.send('重写故事', null, null);
    await flush();
    checkCall(calls[8], `${scriptPath}/adoptions`, 'POST', {
      requestId: dramaId(requestBody(calls[8]).requestId), baseRevision: 5, conversationId, turnRequestId: messageId,
    });
    adoption.resolve(asJson(adoptedWorkspace('本轮新稿', 6), 201));
    await sending;
    await flush();
    assert.deepEqual(ui.links().map(link => link.children[0]), ['确认初稿，进入剧本编排']);
    assert.equal(findNode(ui.render(), 'ScriptMessageArea').props.messages.at(-1).content, '本轮新稿');
    assert.equal(findNode(ui.render(), 'ScriptOutlineWorkspace'), undefined);
    assert.equal(nodes(ui.render()).some(node => node.props?.role === 'alert'), false);
    assert.equal(calls.some(call => call.url === `${scriptPath}/structure`), false);
    checkCall(calls[9], scriptPath, 'GET');
    assert.equal(calls.length, 11);
  } finally { ui.unmount(); localStorage.removeItem(scriptTurnKey); localStorage.removeItem(`miioo:script-view:${projectId}`); }
});

test('采纳结构化局改后，按工作区读回同一正式条目及修改后的正文', async () => {
  const previous = workspace({ ...mutationWorkspace('structured', '旧稿正文', 5), structure: scriptStructure(5) });
  const adopted = { ...adoptedWorkspace('改后正文', 6), stage: 'structured' };
  const resolved = workspace({ ...adopted, structure: { ...scriptStructure(6),
    data: { ...structure, items: [{ ...structure.items[0], text: '新的分集正文' }] } } });
  const calls = mockFetch([previous, completeHistory(previous.text), conversationStream(), previous, { modelRef },
    conversationStream(), call => asJson(turn('completed', requestBody(call).requestId), 202), previous,
    adopted, resolved, completeHistory(adopted.text, 36)]);
  rememberScriptView(projectId, false);
  const ui = await scriptPageFixture();
  try {
    ui.render();
    await flush();
    await ui.send('改写第1集', null, null);
    checkCall(calls[9], scriptPath, 'GET');
    const links = ui.links();
    assert.deepEqual(links.map(link => link.children[0]), ['回到剧本编排', '确认内容，重新编排剧本']);
    links[0].props.onClick();
    const data = findNode(ui.render(), 'ScriptOutlineWorkspace').props.data;
    assert.equal(data.revision, 6);
    assert.equal(data.episodes[0].itemId, structure.items[0].itemId);
    assert.equal(data.episodes[0].content, '新的分集正文');
  } finally { ui.unmount(); localStorage.removeItem(scriptTurnKey); localStorage.removeItem(`miioo:script-view:${projectId}`); }
});

test('讨论、定位失败的局改和截断回复保留在对话中，维持当前大纲和采用目标', async () => {
  const cases = [
    { input: '你怎么看原稿？', reply: '## 第1集\n可以从这一场着手', notices: [] },
    { input: '修改第9集', reply: '## 第1集\n错误编号的补写', notices: [] },
    { input: '重写整稿', reply: '## 第1集\n先写到这里', truncation, notices: [] },
  ];
  for (const sample of cases) {
    const previous = workspace({ ...adoptedWorkspace('原稿正文', 5, 4, 90), stage: 'structured', structure: scriptStructure(5) });
    const unchanged = mutationWorkspace(previous.stage, previous.text, previous.revision,
      { applied: false, dialogueSettings: previous.dialogueSettings, truncation: sample.truncation });
    const calls = mockFetch([previous, completeHistory(previous.text), conversationStream(), previous, { modelRef },
      conversationStream(), call => asJson({ ...turn('completed', requestBody(call).requestId), truncation: sample.truncation }, 202),
      ...(sample.truncation ? [] : [previous, unchanged]), completeHistory(sample.reply, 36)]);
    rememberScriptView(projectId, false);
    const ui = await scriptPageFixture();
    try {
      ui.render();
      await flush();
      await ui.send(sample.input, 9, 100);
      assert.equal(findNode(ui.render(), 'ScriptMessageArea').props.messages.at(-1).content, sample.reply);
      assert.equal(findNode(ui.composer().props.toolbar, 'EpisodeCountSelector').props.value, 4);
      assert.equal(findNode(ui.composer().props.toolbar, 'EpisodeDurationSelector').props.value, 90);
      const links = ui.links();
      assert.deepEqual(links.map(link => link.children[0]), ['回到剧本编排', '确认内容，重新编排剧本']);
      if (sample.truncation) {
        assert.ok(nodes(ui.render()).some(node => node.props?.role === 'alert' && node.children.includes('本轮回复已达输出上限，已保留在对话中。需要续写时，请在输入框发送“继续写”。')));
      }
      links[0].props.onClick();
      assert.equal(findNode(ui.render(), 'ScriptOutlineWorkspace').props.data.revision, 5);
      assert.deepEqual(ui.notices, sample.notices);
      assert.equal(localStorage.getItem(scriptTurnKey), null);
      assert.equal(calls.length, sample.truncation ? 8 : 10);
      assert.equal(calls.some(call => call.url.endsWith('/adoptions')), !sample.truncation);
    } finally { ui.unmount(); localStorage.removeItem(scriptTurnKey); localStorage.removeItem(`miioo:script-view:${projectId}`); }
  }
});

test('现有数量菜单显示刷新后恢复的数值，从该数值递增并尊重服务端上限', async () => {
  for (const [name, saved, limit, more] of [
    ['EpisodeCountSelector', 4, 200, '增加集数'], ['EpisodeDurationSelector', 90, 3600, '增加单集时长'],
  ]) {
    const selector = await componentFixture(`components/script/${name}`, name, tags('Button', 'Select'));
    const changes = [];
    const menu = value => selector.render({ value, onChange: next => changes.push(next) }).props.menuContent({ close() {} });
    try {
      menu(null);
      const recovered = menu(saved);
      const input = findNode(recovered, 'input');
      assert.equal(input.props.value, saved);
      assert.equal(input.props.max, limit);
      input.props.onChange({ target: { value: String(limit + 1) } });
      findNode(recovered, 'Button', '+').props.onClick({ stopPropagation() {} });
      assert.equal(findNode(recovered, 'Button', '+').props['aria-label'], more);
      assert.deepEqual(changes, [saved + 1]);
    } finally { selector.unmount(); }
  }
});

test('采纳因正文已发布被拒时保留历史，清除旧采纳后重读可按新版确认', async () => {
  const adopted = workspace(mutationWorkspace('dialogue', '先前采纳稿', 5));
  const published = workspace({ ...adopted, stage: 'published', revision: 7, structure: scriptStructure(7, true) });
  const readingHistory = deferred();
  const previous = turn('completed');
  let sentMessage;
  const calls = mockFetch([adopted, completeHistory(adopted.text), conversationStream(previous), previous, history([], 33),
    adopted, { modelRef }, conversationStream(previous), call => {
      sentMessage = requestBody(call);
      return asJson(turn('completed', sentMessage.requestId), 202);
    }, adopted, conflict('SCRIPT_PUBLISHED'), () => readingHistory.promise,
    published, history([], 36), conversationStream(), chatCatalog(),
    mutationWorkspace('dialogue', published.text, 8),
    call => asJson(task('script_confirm', 'succeeded', { requestId: requestBody(call).requestId }), 202),
    workspace({ ...published, stage: 'structured', revision: 9, structure: scriptStructure(9) })]);
  rememberScriptView(projectId, false);
  const ui = await scriptPageFixture();
  try {
    ui.render();
    await flush();
    const sending = ui.send('新对话', null, null);
    await flush();
    const retry = () => findNode(ui.render(), 'Button', '重新读取');
    assert.equal(retry().props.disabled, true);
    retry().props.onClick();
    ui.render();
    assert.equal(calls.length, 12);
    assert.equal(calls[11].options.signal.aborted, false);
    readingHistory.resolve(asJson(completeHistory('本轮聊天仍可见', 36), 200));
    await sending;
    checkCall(calls[8], `${chatPath}/messages`, 'POST', { requestId: sentMessage.requestId, text: '【目标集数：自动；单集时长：自动】\n新对话' });
    checkCall(calls[10], `${scriptPath}/adoptions`, 'POST', {
      requestId: dramaId(requestBody(calls[10]).requestId), baseRevision: 5, conversationId, turnRequestId: sentMessage.requestId,
    });
    assert.ok(nodes(ui.render()).some(node => node.props?.role === 'alert' && node.children.includes('剧本已发布，请返回对话或进入修改后再试')));
    assert.deepEqual(ui.links().map(link => link.children[0]), ['确认初稿，进入剧本编排']);
    assert.deepEqual(ui.notices, []);
    assert.equal(retry().props.disabled, false);
    assert.equal(findNode(ui.render(), 'InputCard').props.disabled, false);
    retry().props.onClick();
    ui.render();
    await flush();
    checkCall(calls[13], chatHistoryPath(36), 'GET');
    assert.equal(findNode(ui.render(), 'InputCard').props.disabled, false);
    assert.equal(localStorage.getItem(scriptTurnKey), null);
    assert.equal(findNode(ui.render(), 'ScriptMessageArea').props.messages.at(-1).content, '本轮聊天仍可见');
    await ui.links().at(-1).props.onClick();
    checkCall(calls[15], chatModelsPath, 'GET');
    checkCall(calls[17], `${scriptPath}/confirm`, 'POST', {
      requestId: dramaId(requestBody(calls[17]).requestId), baseRevision: 8, modelRef,
    });
    assert.equal(calls.length, 19);
    assert.deepEqual(calls.filter(call => call.options.method === 'POST').map(call => call.url),
      [`${chatPath}/messages`, `${scriptPath}/adoptions`, `${scriptPath}/reopen`, `${scriptPath}/confirm`]);
  } finally { ui.unmount(); localStorage.removeItem(`miioo:script-view:${projectId}`); localStorage.removeItem(scriptTurnKey); }
});

test('仅有已完成对话的空工作区刷新后展示回复，确认入口取决于采纳记录或正文', async () => {
  const complete = { ...turn('completed'), truncation };
  const original = workspace(mutationWorkspace('dialogue', '', 12));
  const initialHistory = completeHistory('## 第1集\n仅有回执的助手回复');
  const calls = mockFetch([original, initialHistory, conversationStream(complete), complete, history([], 33)]);
  const ui = await scriptPageFixture();
  try {
    ui.render();
    await flush();
    checkCall(calls[3], `${chatPath}/requests/${requestId}`, 'GET');
    assert.equal(calls.length, 5);
    assert.deepEqual(ui.links(), []);
    assert.equal(findNode(ui.render(), 'ScriptMessageArea').props.messages[0].content, '## 第1集\n仅有回执的助手回复');
    assert.deepEqual(ui.notices, []);
  } finally { ui.unmount(); }
});

test('刷新恢复已采纳集数与时长，确认只传显式变更，包括自动集数和指定秒数', async () => {
  for (const published of [false, true]) {
    const previous = adoptedWorkspace('先前采用的完整剧本', 12, 4, 90);
    const original = workspace({ ...previous, stage: published ? 'published' : 'dialogue',
      structure: published ? scriptStructure(12, true) : null });
    const finalWorkspace = workspace({ ...original, stage: 'structured', revision: 29, structure: scriptStructure(29) });
    const recoveryCalls = [original, completeHistory(previous.text), conversationStream()];
    const calls = mockFetch([...recoveryCalls,
      chatCatalog([{ ...chatModel, modelRef: 'disabled-model', runnable: false }, chatModel]),
      ...(published ? [mutationWorkspace('dialogue', previous.text, 16)] : []),
      call => asJson(task('script_confirm', 'succeeded', { requestId: requestBody(call).requestId }), 202),
      finalWorkspace]);
    rememberScriptView(projectId, false);
    const ui = await scriptPageFixture({ models: [] });
    try {
      ui.render();
      await flush();
      const links = ui.links();
      assert.deepEqual(links.map(link => link.children[0]), published
        ? ['回到剧本编排', '确认内容，重新编排剧本'] : ['确认初稿，进入剧本编排']);
      const count = findNode(ui.composer().props.toolbar, 'EpisodeCountSelector');
      const duration = findNode(ui.composer().props.toolbar, 'EpisodeDurationSelector');
      assert.equal(count.props.value, 4);
      assert.equal(duration.props.value, 90);
      assert.equal(calls.length, recoveryCalls.length);
      if (published) {
        count.props.onChange(null);
        duration.props.onChange(120);
      }
      await ui.links().at(-1).props.onClick();
      checkCall(calls[recoveryCalls.length], chatModelsPath, 'GET');
      const position = recoveryCalls.length + 1;
      if (published) checkCall(calls[position], `${scriptPath}/reopen`, 'POST', {
        requestId: dramaId(requestBody(calls[position]).requestId), baseRevision: 12,
      });
      const confirm = calls[position + Number(published)];
      checkCall(confirm, `${scriptPath}/confirm`, 'POST', {
        requestId: dramaId(requestBody(confirm).requestId), baseRevision: published ? 16 : 12, modelRef,
        ...(published ? { episodeCount: null, episodeDurationSeconds: 120 } : {}),
      });
      checkCall(calls.at(-1), scriptPath, 'GET');
      assert.equal(calls.length, position + Number(published) + 2);
      assert.equal(findNode(ui.render(), 'ScriptOutlineWorkspace').props.data.revision, 29);
      assert.deepEqual(ui.notices, []);
    } finally { ui.unmount(); openScriptTaskJournal(ownerId, projectId).clear(); localStorage.removeItem(`miioo:script-view:${projectId}`); }
  }
});

test('自己的后续消息回包丢失后查原请求，确认时仅在工作区仍同版本时补采纳', async () => {
  const original = workspace(mutationWorkspace('dialogue', '旧的有效稿', 10));
  for (const changed of [false, true]) {
    let messageId;
    const calls = mockFetch([original, completeHistory(original.text), conversationStream(), original, { modelRef },
      conversationStream(), call => {
        messageId = requestBody(call).requestId;
        throw new TypeError('模拟提交回包丢失');
      }, unavailable]);
    const first = await scriptPageFixture();
    try {
      first.render();
      await flush();
      await first.send('续写故事', null, 80);
      checkCall(calls[6], `${chatPath}/messages`, 'POST', { requestId: messageId, text: '【目标集数：自动；单集时长：80秒】\n续写故事' });
      checkCall(calls[7], `${chatPath}/requests/${messageId}`, 'GET');
      const saved = JSON.parse(localStorage.getItem(scriptTurnKey));
      assert.equal(saved.requestId, messageId);
      assert.equal(saved.workspaceRevision, 10);
      assert.equal(Object.hasOwn(saved, 'input'), false);
    } finally { first.unmount(); }

    const restored = changed ? { ...original, revision: 15, text: '其他页面修改的稿' } : original;
    const confirmedRevision = changed ? 16 : 12;
    const confirmedText = changed ? restored.text : '本轮新稿';
    const confirmed = workspace({ ...mutationWorkspace('structured', confirmedText, confirmedRevision),
      structure: scriptStructure(confirmedRevision) });
    const recovery = mockFetch([restored, turn('completed', messageId), completeHistory('本轮新稿'), chatCatalog(),
      ...(changed ? [chatCatalog()] : [adoptedWorkspace('本轮新稿', 11, null, 80),
        workspace(adoptedWorkspace('本轮新稿', 11, null, 80))]),
      call => asJson(task('script_confirm', 'succeeded', { requestId: requestBody(call).requestId }), 202), confirmed]);
    const next = await scriptPageFixture();
    try {
      next.render();
      await flush();
      checkCall(recovery[1], `${chatPath}/requests/${messageId}`, 'GET');
      assert.equal(recovery.length, 3);
      await next.links()[0].props.onClick();
      if (changed) {
        assert.equal(recovery.length, 4);
        assert.ok(nodes(next.render()).some(node => node.props?.role === 'alert' && node.children.includes('剧本版本已更新，请重新读取后再试')));
        assert.equal(localStorage.getItem(scriptTurnKey), null);
        await next.links()[0].props.onClick();
        checkCall(recovery[5], `${scriptPath}/confirm`, 'POST', {
          requestId: dramaId(requestBody(recovery[5]).requestId), baseRevision: 15, modelRef,
        });
        const reload = mockFetch([confirmed, completeHistory('本轮新稿'), conversationStream()]);
        const refreshed = await scriptPageFixture();
        try {
          refreshed.render();
          await flush();
          assert.equal(findNode(refreshed.render(), 'ScriptOutlineWorkspace').props.data.revision, 16);
          assert.equal(reload.length, 3);
          assert.equal(localStorage.getItem(scriptTurnKey), null);
        } finally { refreshed.unmount(); }
      } else {
        checkCall(recovery[4], `${scriptPath}/adoptions`, 'POST', {
          requestId: dramaId(requestBody(recovery[4]).requestId), baseRevision: 10, conversationId, turnRequestId: messageId,
        });
        checkCall(recovery[5], scriptPath, 'GET');
        checkCall(recovery[6], `${scriptPath}/confirm`, 'POST', {
          requestId: dramaId(requestBody(recovery[6]).requestId), baseRevision: 11, modelRef,
        });
        assert.equal(localStorage.getItem(scriptTurnKey), null);
      }
    } finally { next.unmount(); localStorage.removeItem(scriptTurnKey); localStorage.removeItem(`miioo:script-view:${projectId}`); }
  }
});

test('采纳已落库但回包丢失时，刷新后以冻结的原采纳请求重放再确认', async () => {
  const original = workspace(mutationWorkspace('dialogue', '先前正文', 10));
  const adopted = adoptedWorkspace('本轮新稿', 11);
  let messageId;
  const calls = mockFetch([original, completeHistory(original.text), conversationStream(), original, { modelRef },
    conversationStream(), call => {
      messageId = requestBody(call).requestId;
      return asJson(turn('completed', messageId), 202);
    }, original, () => { throw new TypeError('模拟采纳回包丢失'); }, completeHistory(adopted.text, 36)]);
  const first = await scriptPageFixture();
  let frozen;
  try {
    first.render();
    await flush();
    await first.send('修改起因', null, null);
    frozen = requestBody(calls[8]);
    assert.deepEqual(JSON.parse(localStorage.getItem(scriptTurnKey)).adoption,
      { requestId: frozen.requestId, baseRevision: 10 });
  } finally { first.unmount(); }

  const confirmed = workspace({ ...mutationWorkspace('structured', adopted.text, 12), structure: scriptStructure(12) });
  const recovery = mockFetch([workspace(adopted), turn('completed', messageId), completeHistory(adopted.text), chatCatalog(), adopted, workspace(adopted),
    call => asJson(task('script_confirm', 'succeeded', { requestId: requestBody(call).requestId }), 202), confirmed]);
  const next = await scriptPageFixture();
  try {
    next.render();
    await flush();
    assert.equal(recovery.length, 3);
    await next.links()[0].props.onClick();
    checkCall(recovery[4], `${scriptPath}/adoptions`, 'POST', frozen);
    checkCall(recovery[5], scriptPath, 'GET');
    checkCall(recovery[6], `${scriptPath}/confirm`, 'POST', {
      requestId: dramaId(requestBody(recovery[6]).requestId), baseRevision: 11, modelRef,
    });
    assert.equal(localStorage.getItem(scriptTurnKey), null);
  } finally { next.unmount(); localStorage.removeItem(scriptTurnKey); localStorage.removeItem(`miioo:script-view:${projectId}`); }
});

test('采纳回执成功而结构读回失败时，保留原采纳编号直到完整读回', async () => {
  const original = workspace(mutationWorkspace('dialogue', '先前正文', 10));
  const adopted = adoptedWorkspace('新正文', 11);
  const calls = mockFetch([original, completeHistory(original.text), conversationStream(), original, { modelRef },
    conversationStream(), call => asJson(turn('completed', requestBody(call).requestId), 202), original,
    adopted, unavailable, completeHistory(adopted.text, 36), chatCatalog(), adopted, workspace(adopted),
    call => asJson(task('script_confirm', 'succeeded', { requestId: requestBody(call).requestId }), 202),
    workspace({ ...adopted, stage: 'structured', revision: 12, structure: scriptStructure(12) })]);
  const ui = await scriptPageFixture();
  try {
    ui.render();
    await flush();
    await ui.send('重写整个剧本', null, null);
    const frozen = requestBody(calls[8]);
    assert.equal(JSON.parse(localStorage.getItem(scriptTurnKey)).adoption.requestId, frozen.requestId);
    checkCall(calls[9], scriptPath, 'GET');
    await ui.links()[0].props.onClick();
    checkCall(calls[11], chatModelsPath, 'GET');
    checkCall(calls[12], `${scriptPath}/adoptions`, 'POST', frozen);
    checkCall(calls[13], scriptPath, 'GET');
    checkCall(calls[14], `${scriptPath}/confirm`, 'POST', {
      requestId: dramaId(requestBody(calls[14]).requestId), baseRevision: 11, modelRef,
    });
    assert.equal(localStorage.getItem(scriptTurnKey), null);
  } finally { ui.unmount(); localStorage.removeItem(scriptTurnKey); localStorage.removeItem(`miioo:script-view:${projectId}`); }
});

test('恢复确认遇版本冲突、已发布、缺正文、默认失效或缺上下文窗口时立即停止', async () => {
  const complete = turn('completed');
  const cases = [
    { expects: '剧本版本已更新', responses: [conflict('REVISION_CONFLICT')],
      stage: 'published', actions: ['reopen'] },
    { expects: '剧本已发布', responses: [conflict('SCRIPT_PUBLISHED')],
      stage: 'dialogue', actions: ['adoptions'] },
    { expects: '请先生成或导入剧本正文',
      responses: [mutationWorkspace('dialogue', '', 7, { applied: false })],
      stage: 'dialogue', actions: ['adoptions'] },
    { expects: '请先在模型配置中设置默认对话模型', responses: [], stage: 'dialogue', actions: [],
      catalog: chatCatalog([chatModel], []) },
    { expects: '个人默认对话模型已失效，请前往「配置 API Key」', responses: [], stage: 'dialogue', actions: [],
      catalog: chatCatalog([chatModel], [chatDefault(modelRef, { effective: false, source: 'user' })]) },
    { expects: '平台默认对话模型当前不可用', responses: [], stage: 'dialogue', actions: [],
      catalog: chatCatalog([chatModel], [chatDefault(null, { effective: false })]) },
    { expects: '当前默认对话模型缺少上下文窗口配置', responses: [], stage: 'dialogue', actions: [],
      catalog: chatCatalog([{ ...chatModel, adaptation: null }], [chatDefault(modelRef, {
        effective: false, unavailableReason: 'MODEL_CONTEXT_WINDOW_REQUIRED',
      })]) },
    { expects: '当前默认对话模型（示例模型）缺少上下文窗口配置', responses: [], stage: 'dialogue', actions: [],
      catalog: chatCatalog([{ ...chatModel, adaptation: { metadata: { contextWindow: '32000' } } }]) },
  ];
  for (const { expects, responses, stage, actions, catalog = chatCatalog() } of cases) {
    const published = stage === 'published';
    const original = workspace({ ...mutationWorkspace(stage, published ? '已发布正文' : '', 7),
      structure: published ? scriptStructure(7, true) : null });
    if (!published) localStorage.setItem(scriptTurnKey, JSON.stringify({
      ownerId, projectId, conversationId, requestId, completed: true, trackAdoption: true, workspaceRevision: 7,
    }));
    const load = published ? [original, completeHistory('历史正文'), conversationStream()]
      : [original, complete, completeHistory('历史正文')];
    const calls = mockFetch([...load, catalog, ...responses]);
    rememberScriptView(projectId, false);
    const ui = await scriptPageFixture({ models: [] });
    try {
      ui.render();
      await flush();
      await ui.links().at(-1).props.onClick();
      assert.ok(findNode(ui.render(), 'div', expects) || nodes(ui.render()).some(node => node.children
        .some(child => typeof child === 'string' && child.startsWith(expects))));
      checkCall(calls[load.length], chatModelsPath, 'GET');
      assert.deepEqual(calls.slice(load.length + 1).map(call => call.url), actions.map(action => `${scriptPath}/${action}`));
      assert.deepEqual(ui.notices, []);
    } finally { ui.unmount(); localStorage.removeItem(scriptTurnKey); localStorage.removeItem(`miioo:script-view:${projectId}`); }
  }
});

test('编排部分失败后刷新可继续原任务，保留成功集及失败集进度', async () => {
  const original = workspace({ revision: 8 });
  const scriptProgress = { completedEpisodeNumbers: [1, 3], failedEpisodeNumbers: [2], unknownEpisodeNumbers: [], canRecover: true };
  let failed;
  const initial = mockFetch([original, chatCatalog(), call => {
    failed = task('script_confirm', 'failed', { baseRevision: 8, requestId: requestBody(call).requestId,
      errorCode: 'SCRIPT_EPISODE_FAILED', scriptProgress });
    return asJson(failed, 202);
  }]);
  const first = await scriptPageFixture();
  try {
    first.render();
    await flush();
    await first.links()[0].props.onClick();
    assert.equal(initial.length, 3);
    assert.equal(requestBody(initial[2]).modelRef, modelRef);
    assert.deepEqual(findNode(first.render(), 'ScriptEpisodeRecovery').props.progress, scriptProgress);
    assert.equal(openScriptTaskJournal(ownerId, projectId).read().taskId, taskId);
  } finally { first.unmount(); }

  const finished = workspace({ ...original, revision: 9, stage: 'structured', structure: scriptStructure(9) });
  const continued = mockFetch([original, failed, original, asJsonTaskRecovered, finished]);
  function asJsonTaskRecovered() { return asJson({ ...failed, state: 'succeeded', settledRevision: 9 }, 202); }
  const reopened = await scriptPageFixture();
  try {
    reopened.render();
    await flush();
    const recovery = findNode(reopened.render(), 'ScriptEpisodeRecovery');
    assert.equal(recovery.props.canRecover, true);
    assert.deepEqual(recovery.props.progress, scriptProgress);
    await recovery.props.onRecover();
    checkCall(continued[1], `${base}/tasks/${taskId}`, 'GET');
    checkCall(continued[3], `${base}/tasks/${taskId}/episode-recovery`, 'POST', {
      requestId: dramaId(requestBody(continued[3]).requestId), baseRevision: 8,
    });
    assert.equal(findNode(reopened.render(), 'ScriptOutlineWorkspace').props.data.revision, 9);
    assert.equal(openScriptTaskJournal(ownerId, projectId).read(), null);
    assert.equal(continued.some(call => call.url === chatModelsPath), false);
  } finally { reopened.unmount(); openScriptTaskJournal(ownerId, projectId).clear(); localStorage.removeItem(`miioo:script-view:${projectId}`); }
});

test('恢复受理回包丢失后使用相同恢复编号，接受后仅查询原任务', async () => {
  const journal = openScriptTaskJournal(ownerId, projectId);
  const recoverId = uuid(62);
  const original = { action: 'script_confirm', taskId, input: { requestId, modelRef, baseRevision: 8 },
    recovery: { requestId: recoverId, baseRevision: 8 } };
  const accepted = task('script_confirm', 'pending', { baseRevision: 8 });
  const calls = mockFetch([() => { throw new TypeError('恢复回包丢失'); }, () => asJson(accepted, 202), accepted]);
  const signal = new AbortController().signal;
  try {
    await assert.rejects(readOrSubmitScriptTask(projectId, journal, original, signal));
    await readOrSubmitScriptTask(projectId, journal, journal.read(), signal);
    await readOrSubmitScriptTask(projectId, journal, journal.read(), signal);
    for (const call of calls.slice(0, 2)) {
      checkCall(call, `${base}/tasks/${taskId}/episode-recovery`, 'POST', { requestId: recoverId, baseRevision: 8 });
    }
    checkCall(calls[2], `${base}/tasks/${taskId}`, 'GET');
  } finally { journal.clear(); }
});

test('编排手改四项设计及主体，独立梳理任务读回原分集 ID 和正文', async () => {
  const original = workspace({ stage: 'structured', revision: 4, structure: scriptStructure(4) });
  const patch = { op: 'updateDesign', changes: { worldSetting: '修订的人造山城' } };
  const edited = workspace({ ...original, revision: 5, structure: { ...scriptStructure(5),
    data: { ...structure, scriptDesign: { ...structure.scriptDesign, ...patch.changes } } } });
  const calls = mockFetch([original, edited, edited, edited, chatCatalog(),
    call => asJson(task('script_blueprint_refresh', 'succeeded', { requestId: requestBody(call).requestId }), 202), edited]);
  const ui = await scriptPageFixture();
  try {
    ui.render();
    await flush();
    const view = () => findNode(ui.render(), 'ScriptOutlineWorkspace').props;
    assert.equal(await view().onPatchStructure({ baseRevision: 4, operations: [patch] }), true);
    checkCall(calls[1], `${scriptPath}/structure`, 'PATCH', {
      requestId: dramaId(requestBody(calls[1]).requestId), baseRevision: 4, operations: [patch],
    });
    assert.equal(view().data.scriptDesign.world, patch.changes.worldSetting);
    assert.equal(await view().onBlueprintExtract({ baseRevision: 5, instruction: '按现稿梳理' }), true);
    checkCall(calls[4], chatModelsPath, 'GET');
    checkCall(calls[5], `${scriptPath}/structure/blueprint/extractions`, 'POST', {
      requestId: dramaId(requestBody(calls[5]).requestId), baseRevision: 5, modelRef, instruction: '按现稿梳理',
    });
    assert.equal(view().data.episodes[0].itemId, itemId);
    assert.equal(view().data.episodes[0].content, structure.items[0].text);
  } finally { ui.unmount(); openScriptTaskJournal(ownerId, projectId).clear(); }
});

test('重新分集和重写本集各自读取当前对话默认，旧参数中的模型不会被带入', async () => {
  const original = workspace({ stage: 'structured', revision: 8, structure: scriptStructure(8) });
  const resplit = { ...original, revision: 9, structure: scriptStructure(9) };
  const updated = { ...original, revision: 10, structure: scriptStructure(10) };
  const nextModel = { ...chatModel, modelRef: 'onelink:model:updated-default', isDefault: false };
  const staleModelRef = 'onelink:model:stale-dialogue';
  const calls = mockFetch([original, original, chatCatalog(),
    call => asJson(task('script_resplit', 'succeeded', { requestId: requestBody(call).requestId }), 202), resplit,
    resplit, chatCatalog([chatModel, nextModel], [chatDefault(nextModel.modelRef)]),
    call => asJson(task('episode_regenerate', 'succeeded', { requestId: requestBody(call).requestId, itemId }), 202), updated]);
  rememberScriptView(projectId, true);
  const ui = await scriptPageFixture();
  try {
    ui.render();
    await flush();
    const outline = () => findNode(ui.render(), 'ScriptOutlineWorkspace').props;
    assert.equal(Object.hasOwn(outline(), 'selectedModel'), false);
    assert.equal(await outline().onResplit({ baseRevision: 8, episodeCount: 2, modelRef: staleModelRef }), true);
    checkCall(calls[2], chatModelsPath, 'GET');
    checkCall(calls[3], `${scriptPath}/structure/resplit`, 'POST', {
      requestId: dramaId(requestBody(calls[3]).requestId), baseRevision: 8, modelRef, episodeCount: 2,
    });
    assert.equal(await outline().onRegenerateEpisode(itemId, { baseRevision: 9, instruction: '按现稿重写', modelRef: staleModelRef }), true);
    checkCall(calls[6], chatModelsPath, 'GET');
    checkCall(calls[7], `${scriptPath}/structure/items/${itemId}/regenerate`, 'POST', {
      requestId: dramaId(requestBody(calls[7]).requestId), baseRevision: 9, modelRef: nextModel.modelRef, instruction: '按现稿重写',
    });
    assert.equal(outline().data.revision, 10);
  } finally { ui.unmount(); openScriptTaskJournal(ownerId, projectId).clear(); localStorage.removeItem(`miioo:script-view:${projectId}`); }
});

test('主体蓝图编辑用旧身份定位改名、允许添加和明确移除', async () => {
  for (const [action, subject, expected] of [
    ['save', structure.subjects[0], { op: 'updateSubject', kind: 'character', name: '角色',
      changes: { name: '柳舟', displayRole: '新定位', description: '人物说明' } }],
    ['save', null, { op: 'addSubject', subject: { kind: 'prop', name: '新道具', displayRole: '', description: '' } }],
    ['remove', structure.subjects[0], { op: 'removeSubject', kind: 'character', name: '角色' }],
  ]) {
    const editor = await componentFixture('components/script/ScriptBlueprintEditor', 'ScriptBlueprintEditor', tags('ConfirmDialog', 'Button', 'TextField'));
    const edits = [];
    const props = { editor: { action: 'subject', kind: subject ? 'character' : 'prop', subject }, design: {},
      onPatch: async operation => { edits.push(operation); return true; }, onClose() {} };
    const render = () => editor.render(props);
    try {
      if (action === 'remove') await findNode(render(), 'Button', '移除此主体').props.onClick();
      else {
        const field = label => nodes(render()).find(node => node.type === 'TextField' && node.props.label === label);
        field('名称').props.onChange({ target: { value: subject ? '柳舟' : '新道具' } });
        if (subject) field('角色定位').props.onChange({ target: { value: '新定位' } });
        await render().props.onConfirm();
      }
      assert.deepEqual(edits, [expected]);
    } finally { editor.unmount(); }
  }
});

test('原编排按钮按解锁及修改状态出现，等待发布和正式分集读取后才导航', async () => {
  const navigation = [], publication = deferred();
  const structured = workspace({ stage: 'structured', revision: 17, structure: scriptStructure(17) });
  const published = workspace({ stage: 'published', revision: 18, structure: scriptStructure(18, true) });
  let calls = mockFetch([structured, () => publication.promise, { items: [episode] }]);
  const ui = await scriptPageFixture({ onGoToSubject: (...args) => navigation.push(args) });
  try {
    ui.render();
    await flush();
    const view = ui.render();
    assert.deepEqual(nodes(view).filter(node => node.type === 'Button').map(node => node.children[0]),
      ['返回对话', '下一步：生成主体']);
    const next = findNode(view, 'Button', '下一步：生成主体');
    assert.equal(next.props.variant, 'accent'); // V2.0 右上强调按钮与右置箭头。
    assert.equal(next.props.icon.type, 'svg');
    assert.equal(next.props.iconPosition, 'right');
    assert.equal(next.props.style.right, 0);
    const proceeding = next.props.onClick();
    await flush();
    assert.deepEqual(navigation, []);
    checkCall(calls[1], `${scriptPath}/structure/publish`, 'POST', {
      requestId: dramaId(requestBody(calls[1]).requestId), baseRevision: 17, impactPolicy: 'preserve_downstream',
    });
    publication.resolve(asJson({ ...mutationWorkspace('published', published.text, 18), conversationId: null }, 201));
    await proceeding;
    checkCall(calls[2], `${base}/episodes`, 'GET');
    assert.deepEqual(navigation, [['char']]);
  } finally { ui.unmount(); }

  const editedData = { ...structure, items: [{ ...structure.items[0], text: '已改分集正文' }] };
  const edited = workspace({ stage: 'structured', revision: 20, structure: { ...published.structure, revision: 20, data: editedData } });
  calls = mockFetch([published, published, conflict('STRUCTURE_REQUIRED'),
    { ...mutationWorkspace('dialogue', published.text, 19), conversationId: null },
    { ...mutationWorkspace('structured', edited.text, 20), conversationId: null, structure: editedData },
    edited, { ...mutationWorkspace('published', edited.text, 21), conversationId: null }, { items: [episode] }]);
  navigation.length = 0;
  const unlocked = await scriptPageFixture({ isSubjectUnlocked: true, onGoToSubject: (...args) => navigation.push(args) });
  try {
    unlocked.render();
    await flush();
    const view = unlocked.render();
    assert.deepEqual(nodes(view).filter(node => node.type === 'Button').map(node => node.children[0]),
      ['返回对话', '下载剧本', '修改剧本']);
    await findNode(view, 'Button', '下载剧本').props.onClick();
    assert.equal(unlocked.downloads[0].name, '测试剧本.md');
    assert.match(await unlocked.downloads[0].blob.text(), /分集正文/);
    findNode(view, 'Button', '修改剧本').props.onClick();
    const modal = findNode(unlocked.render(), 'ScriptModifyConfirmModal');
    assert.equal(modal.props.open, true);
    await modal.props.onConfirm();
    assert.deepEqual(nodes(unlocked.render()).filter(node => node.type === 'Button').map(node => node.children[0]),
      ['返回对话', '下一步：生成主体']);
    assert.equal(calls.length, 2);
    await findNode(unlocked.render(), 'Button', '下一步：生成主体').props.onClick();
    checkCall(calls[2], `${scriptPath}/structure/publish`, 'POST', {
      requestId: dramaId(requestBody(calls[2]).requestId), baseRevision: 18, impactPolicy: 'preserve_downstream',
    });
    assert.deepEqual(navigation, []);
    assert.deepEqual(unlocked.notices, [['请先完成剧本编排再发布', 'error']]);
    const operations = [{ op: 'update', itemId, changes: { text: '已改分集正文' } }];
    await findNode(unlocked.render(), 'ScriptOutlineWorkspace').props.onPatchStructure({ baseRevision: 18, operations });
    checkCall(calls[3], `${scriptPath}/reopen`, 'POST', {
      requestId: dramaId(requestBody(calls[3]).requestId), baseRevision: 18,
    });
    checkCall(calls[4], `${scriptPath}/structure`, 'PATCH', {
      requestId: dramaId(requestBody(calls[4]).requestId), baseRevision: 19, operations,
    });
    await findNode(unlocked.render(), 'Button', '下一步：生成主体').props.onClick();
    checkCall(calls[6], `${scriptPath}/structure/publish`, 'POST', {
      requestId: dramaId(requestBody(calls[6]).requestId), baseRevision: 20, impactPolicy: 'preserve_downstream',
    });
    assert.deepEqual(navigation, [['char']]);
    assert.equal(calls.length, 8);
  } finally { unlocked.unmount(); localStorage.removeItem(`miioo:script-view:${projectId}`); }

  calls = mockFetch([edited]);
  const reloaded = await scriptPageFixture({ isSubjectUnlocked: true });
  try {
    reloaded.render();
    await flush();
    assert.deepEqual(nodes(reloaded.render()).filter(node => node.type === 'Button').map(node => node.children[0]),
      ['返回对话', '下载剧本', '修改剧本']);
    assert.equal(calls.length, 1);
  } finally { reloaded.unmount(); }
});

test('发布已落库而分集读取或提交回包失败时，同按钮按原发布意图重放，仅导航一次', async () => {
  const structured = workspace({ stage: 'structured', revision: 17, structure: scriptStructure(17) });
  const published = workspace({ stage: 'published', revision: 18, structure: scriptStructure(18, true) });
  const result = { ...mutationWorkspace('published', structured.text, 18), conversationId: null };
  for (const missingReceipt of [false, true]) {
    const navigation = [];
    const calls = mockFetch([structured,
      ...(missingReceipt ? [() => { throw new TypeError('模拟发布回包丢失'); }] : [result, unavailable]),
      published, result, { items: [episode] }]);
    const ui = await scriptPageFixture({ onGoToSubject: (...args) => navigation.push(args) });
    try {
      ui.render();
      await flush();
      const next = () => findNode(ui.render(), 'Button', '下一步：生成主体');
      await next().props.onClick();
      assert.deepEqual(navigation, []);
      assert.equal(next().props.disabled, false);
      await next().props.onClick();
      const intent = requestBody(calls[1]);
      checkCall(calls[1], `${scriptPath}/structure/publish`, 'POST', {
        requestId: dramaId(intent.requestId), baseRevision: 17, impactPolicy: 'preserve_downstream',
      });
      checkCall(calls.at(-3), scriptPath, 'GET');
      checkCall(calls.at(-2), `${scriptPath}/structure/publish`, 'POST', intent);
      checkCall(calls.at(-1), `${base}/episodes`, 'GET');
      assert.equal(calls.length, missingReceipt ? 5 : 6);
      assert.deepEqual(navigation, [['char']]);
      assert.equal(ui.notices.filter(([message]) => message === '正式分集已发布').length, 1);
    } finally { ui.unmount(); }
  }
});

test('重放发布前发现稿件已变动就停，后续点击按新版本生成独立发布意图', async () => {
  const original = workspace({ stage: 'structured', revision: 17, structure: scriptStructure(17) });
  const different = workspace({ stage: 'structured', revision: 26, text: '新草稿', structure: scriptStructure(26) });
  const navigation = [];
  const calls = mockFetch([original,
    { ...mutationWorkspace('published', original.text, 18), conversationId: null }, unavailable,
    different, { ...mutationWorkspace('published', different.text, 27), conversationId: null }, { items: [episode] }]);
  const ui = await scriptPageFixture({ onGoToSubject: (...args) => navigation.push(args) });
  try {
    ui.render();
    await flush();
    const next = () => findNode(ui.render(), 'Button', '下一步：生成主体');
    await next().props.onClick();
    await next().props.onClick();
    assert.equal(calls.length, 4);
    assert.deepEqual(ui.notices.at(-1), ['剧本版本已更新，请重新读取后再试', 'error']);
    assert.deepEqual(navigation, []);
    await next().props.onClick();
    const newIntent = requestBody(calls[4]);
    checkCall(calls[4], `${scriptPath}/structure/publish`, 'POST', {
      requestId: dramaId(newIntent.requestId), baseRevision: 26, impactPolicy: 'preserve_downstream',
    });
    assert.notEqual(newIntent.requestId, requestBody(calls[1]).requestId);
    assert.deepEqual(navigation, [['char']]);
  } finally { ui.unmount(); }
});

test('切换项目或账号会释放旧操作的锁，旧回包不能覆盖或导航到当前页面', async () => {
  for (const props of [{ projectId: uuid(61) }, { ownerId: uuid(62) }]) {
    const nextProject = props.projectId ?? projectId;
    const navigation = [], old = deferred(), newer = deferred();
    const original = workspace({ stage: 'structured', revision: 17, structure: scriptStructure(17) });
    const target = workspace({ stage: 'structured', revision: 26, structure: scriptStructure(26) });
    const calls = mockFetch([original, () => old.promise, target, () => newer.promise, { items: [episode] }]);
    const ui = await scriptPageFixture({ onGoToSubject: (...args) => navigation.push(args) });
    try {
      ui.render();
      await flush();
      const next = () => findNode(ui.render(), 'Button', '下一步：生成主体');
      const olderPending = next().props.onClick();
      await flush();
      assert.equal(next().props.disabled, true);
      ui.render(props);
      await flush();
      assert.equal(calls[1].options.signal.aborted, true);
      assert.equal(next().props.disabled, false);
      const newerPending = next().props.onClick();
      await flush();
      old.resolve(asJson({ ...mutationWorkspace('published', original.text, 18), conversationId: null }, 201));
      await olderPending;
      assert.equal(next().props.disabled, true);
      assert.deepEqual(navigation, []);
      checkCall(calls[3], `/api/v1/drama-projects/${nextProject}/script/structure/publish`, 'POST', {
        requestId: dramaId(requestBody(calls[3]).requestId), baseRevision: 26, impactPolicy: 'preserve_downstream',
      });
      assert.notEqual(requestBody(calls[1]).requestId, requestBody(calls[3]).requestId);
      newer.resolve(asJson({ ...mutationWorkspace('published', target.text, 27), conversationId: null }, 201));
      await newerPending;
      assert.deepEqual(navigation, [['char']]);
      assert.equal(calls.length, 5);
    } finally { ui.unmount(); }
  }
});

test('纯分镜表可往返初始入口，重新导入 XLSX 不重开，按新版本梳理', async () => {
  const calls = mockFetch([workbook(), ...importResponses(4), chatCatalog(), blueprintReceipt('succeeded'), workbook(5)]);
  const ui = await scriptPageFixture({ isSubjectUnlocked: true });
  const empty = await componentFixture('components/script/ScriptEmptyState', 'ScriptEmptyState', tags('Button', 'ScriptCreationEntry'));
  try {
    ui.render();
    await flush();
    await findNode(ui.render(), 'Button', '返回对话').props.onClick();
    const entry = findNode(ui.render(), 'ScriptEmptyState').props;
    assert.equal(entry.hasBackToOutline, true);
    findNode(empty.render(entry), 'Button', '回到分镜脚本编排').props.onClick();
    assert.equal(findNode(ui.render(), 'ScriptOutlineWorkspace').props.storyboardFileName, workbookFile.name);
    assert.ok(findNode(ui.render(), 'Button', '下一步：生成主体'));
    await findNode(ui.render(), 'Button', '返回对话').props.onClick();
    assert.equal(calls.length, 1);
    await findNode(ui.render(), 'ScriptEmptyState').props.onStoryboardFileSelect(workbookFile);
    checkCall(calls[4], base + '/storyboard-imports', 'POST', {
      requestId: dramaId(requestBody(calls[4]).requestId), baseRevision: 3, assetId,
    });
    checkCall(calls[8], blueprintPath, 'POST', {
      requestId: dramaId(requestBody(calls[8]).requestId), baseRevision: 4, modelRef,
    });
    assert.equal(calls.some(call => call.url === scriptPath + '/reopen'), false);
    assert.equal(findNode(ui.render(), 'ScriptOutlineWorkspace').props.data.revision, 5);
  } finally { ui.unmount(); empty.unmount(); openScriptTaskJournal(ownerId, projectId).clear(); localStorage.removeItem('miioo:script-view:' + projectId); }
});

test('纯分镜表返回后无效文件不重开，有效文本先重开再直传并使用新版本', async () => {
  const imported = workspace({ revision: 5, text: '新正文' });
  const journal = openScriptTaskJournal(ownerId, projectId);
  mockFetch([workspace({ text: '' }), ...importResponses(), chatCatalog(), unavailable]);
  const ui = await scriptPageFixture();
  try {
    ui.render();
    await flush();
    await findNode(ui.render(), 'ScriptEmptyState').props.onStoryboardFileSelect(workbookFile);
    const calls = mockFetch([() => asJson({ stage: 'dialogue', revision: 4, text: '', conversationId: null }, 201),
      ...uploadResponses, () => asJson(imported, 201), imported]);
    await findNode(ui.render(), 'Button', '返回对话').props.onClick();
    const select = file => findNode(ui.render(), 'ScriptEmptyState').props.onScriptFileSelect(file);
    await select(new File(['旧正文'], '旧稿.doc'));
    assert.deepEqual(ui.notices.at(-1), ['不支持 .doc 格式，请先转换为 .docx 再上传', 'error']);
    assert.equal(calls.length, 0);
    assert.equal(journal.read().action, 'script_blueprint_refresh');
    await select(new File([imported.text], '新剧本.txt'));
    checkCall(calls[0], scriptPath + '/reopen', 'POST', { requestId: dramaId(requestBody(calls[0]).requestId), baseRevision: 3 });
    assert.equal(journal.read(), null);
    assert.equal(calls[1].url, '/api/v1/assets/uploads');
    checkCall(calls[4], scriptPath + '/sources', 'POST', {
      requestId: dramaId(requestBody(calls[4]).requestId), baseRevision: 4, assetId,
    });
    checkCall(calls[5], scriptPath, 'GET');
    assert.equal(findNode(ui.render(), 'ScriptMessageArea').props.messages[0].content, imported.text);
  } finally { ui.unmount(); journal.clear(); localStorage.removeItem('miioo:script-view:' + projectId); }
});

test('纯分镜表返回后仅发送新对话时重开，再绑定对话、发消息并采纳', async () => {
  const reopened = { ...workbook(), stage: 'dialogue', revision: 4 };
  const bound = { ...reopened, revision: 5, conversationId };
  const adopted = adoptedWorkspace('新故事', 6);
  const calls = mockFetch([workbook(), () => asJson(reopened, 201), reopened, { conversationId }, bound,
    { modelRef }, conversationStream(), call => asJson(turn('completed', requestBody(call).requestId), 202),
    bound, adopted, workspace(adopted), completeHistory(adopted.text)]);
  const ui = await scriptPageFixture();
  try {
    ui.render();
    await flush();
    await findNode(ui.render(), 'Button', '返回对话').props.onClick();
    assert.equal(calls.length, 1);
    await ui.send('开始新的对话', null, null);
    checkCall(calls[1], scriptPath + '/reopen', 'POST', { requestId: dramaId(requestBody(calls[1]).requestId), baseRevision: 3 });
    checkCall(calls[3], scriptPath + '/dialogue', 'POST', { modelRef });
    checkCall(calls[7], chatPath + '/messages', 'POST', {
      requestId: dramaId(requestBody(calls[7]).requestId), text: '【目标集数：自动；单集时长：自动】\n开始新的对话',
    });
    assert.equal(requestBody(calls[9]).baseRevision, 5);
    assert.equal(findNode(ui.render(), 'ScriptMessageArea').props.messages.at(-1).content, adopted.text);
    assert.equal(localStorage.getItem(scriptTurnKey), null);
  } finally { ui.unmount(); localStorage.removeItem(scriptTurnKey); localStorage.removeItem('miioo:script-view:' + projectId); }
});

test('返回对话等待已发布剧本 reopen，冲突留在编排，未发布大纲可直接切换', async () => {
  const published = workspace({ stage: 'published', revision: 11, structure: scriptStructure(11, true) });
  const structured = workspace({ stage: 'structured', revision: 11, structure: scriptStructure(11) });
  for (const [source, stale] of [[published, false], [published, true], [structured, false]]) {
    const reopening = deferred();
    const calls = mockFetch([source,
      ...(source === published ? [stale ? conflict('REVISION_CONFLICT') : () => reopening.promise] : [])]);
    const ui = await scriptPageFixture();
    try {
      ui.render();
      await flush();
      const back = () => findNode(ui.render(), 'Button', '返回对话');
      if (stale) {
        await back().props.onClick();
        assert.ok(back());
        assert.deepEqual(ui.notices, [['剧本版本已更新，请重新读取后再试', 'error']]);
        assert.equal(calls.length, 2);
        continue;
      }
      if (source === published) {
        const pending = back().props.onClick();
        assert.ok(findNode(ui.render(), 'Button', '正在返回…').props.disabled);
        await flush();
        checkCall(calls[1], `${scriptPath}/reopen`, 'POST', {
          requestId: dramaId(requestBody(calls[1]).requestId), baseRevision: 11,
        });
        reopening.resolve(asJson({ stage: 'dialogue', revision: 12, text: published.text, conversationId: null }, 201));
        await pending;
      } else await back().props.onClick();
      const links = ui.links();
      assert.deepEqual(links.map(link => link.children[0]), ['回到剧本编排', '确认内容，重新编排剧本']);
      links[0].props.onClick();
      assert.equal(findNode(ui.render(), 'ScriptOutlineWorkspace').props.data.revision, source === published ? 12 : 11);
      assert.equal(calls.length, source === published ? 2 : 1);
    } finally { ui.unmount(); localStorage.removeItem(`miioo:script-view:${projectId}`); }
  }
});

test('主体项目过滤、新增、修改、复制与删除以真实主体 revision 为边界', async () => {
  const copied = subjectRow({ id: uuid(48), revision: 1 });
  const calls = mockFetch([{ items: [subjectRow()] }, subjectRow(),
    { ...subjectRow(), references: [], episodeIds: [episodeId] },
    subjectRow({ voiceRef: uuid(49), revision: 4 }), copied, { id: subjectId, deleted: true }]);
  const list = await subject.apiGetSubjects(projectId, { kind: 'character', episodeId });
  assert.equal(list[0].displayPrompt, '服饰描述');
  await subject.apiCreateSubject(projectId, { requestId, kind: 'character', name: '角色', generationMode: 'three_view' });
  assert.deepEqual((await subject.apiReadSubject(subjectId)).episodeIds, [episodeId]);
  await subject.apiUpdateSubject(projectId, subjectId, { baseRevision: 3, voiceRef: uuid(49), displayPrompt: '可见提示词',
    attributes: { 外观: '红色发饰' }, providerPrompt: '不向接口提交' });
  assert.equal((await subject.apiDuplicateSubject(projectId, subjectId, { requestId, baseRevision: 4 })).id, copied.id);
  await subject.apiDeleteSubject(projectId, subjectId, { baseRevision: 4 });
  checkCall(calls[0], `${base}/subjects?kind=character&episodeId=${episodeId}`, 'GET');
  checkCall(calls[1], `${base}/subjects`, 'POST', { requestId, kind: 'character', name: '角色', generationMode: 'three_view' });
  checkCall(calls[2], subjectPath, 'GET');
  checkCall(calls[3], subjectPath, 'PATCH', { baseRevision: 3, voiceRef: uuid(49), displayPrompt: '可见提示词', attributes: { 外观: '红色发饰' } });
  checkCall(calls[4], `${subjectPath}/copies`, 'POST', { requestId, baseRevision: 4 });
  checkCall(calls[5], subjectPath, 'DELETE', { baseRevision: 4 });
});

test('候选图和参考图独立；选中使用 candidateId，参考图与下载只使用稳定 assetId', async () => {
  const candidate = { id: candidateId, subjectId, assetId, source: 'library_selected', displayPrompt: null, taskId: null, outputIndex: null };
  const refId = uuid(50);
  const calls = mockFetch([{ revision: 3, primaryCandidateId: null, items: [candidate] },
    { assets: [{ assetId, available: true, originalUrl: 'https://fixture.invalid/original' }], materials: [] },
    { ...candidate, revision: 4 }, { id: subjectId, primaryCandidateId: candidateId, revision: 5 },
    { id: subjectId, primaryCandidateId: null, revision: 6 },
    { id: subjectId, assetIds: [refId], primaryAssetId: refId, revision: 7 },
    { id: candidateId, deleted: true, revision: 8 }]);
  const images = await subject.apiGetSubjectImages(projectId, subjectId);
  assert.equal(images.items[0].id, candidateId);
  assert.equal(images.items[0].assetId, assetId);
  await subject.apiAddSubjectImageFromAsset(projectId, subjectId, assetId, { requestId, baseRevision: 3 });
  await subject.apiSetPrimarySubjectImage(projectId, subjectId, candidateId, { baseRevision: 4 });
  await subject.apiUnsetPrimarySubjectImage(projectId, subjectId, { baseRevision: 5 });
  await subject.apiBindSubjectReferenceImages(projectId, subjectId, { baseRevision: 6, assetIds: [refId], primaryAssetId: refId });
  await subject.apiDeleteSubjectImage(projectId, subjectId, candidateId, { baseRevision: 7 });
  checkCall(calls[1], '/api/v1/assets/resolve', 'POST', { assetIds: [assetId], materialIds: [], dramaProjectId: projectId });
  checkCall(calls[2], `${subjectPath}/candidates`, 'POST', { requestId, baseRevision: 3, assetId, source: 'library_selected' });
  checkCall(calls[3], `${subjectPath}/primary`, 'PUT', { baseRevision: 4, candidateId });
  checkCall(calls[4], `${subjectPath}/primary`, 'DELETE', { baseRevision: 5 });
  checkCall(calls[5], `${subjectPath}/references`, 'PUT', { baseRevision: 6, assetIds: [refId], primaryAssetId: refId });
  checkCall(calls[6], `${subjectPath}/candidates/${candidateId}`, 'DELETE', { baseRevision: 7 });
});

test('主体提取、单图/批量、模型编辑、同源历史用真实端点，任务 unknown 不重复生成', async () => {
  const historyId = uuid(51);
  const row = { historyId, assetId, mediaType: 'image', sourceDeleted: false, uses: null };
  const calls = mockFetch([
    task('subject_extract'), task('subject_fields'), () => asJson(task('subject_image'), 202),
    task('subject_image', 'unknown', { errorCode: 'EXECUTION_INTERRUPTED' }), task('subject_image'),
    task('subject_edit'), { items: [row], nextCursor: 'opaque' },
    { name: '图.png', assetId, size: 2, downloadUrl: 'https://fixture.invalid/download' },
  ]);
  await subject.apiExtractSubjectsByEpisodes(projectId, { requestId, sourceRevision: 2, episodeIds: [episodeId], modelRef });
  await subject.apiExtractSubjectFields(subjectId, { requestId, baseRevision: 3, modelRef });
  const generation = { requestId, baseRevision: 3, modelRef, generationMode: 'three_view', parameters: { size: '1024x1024' } };
  const pending = await subject.apiGenerateSubjectImage(projectId, subjectId, { ...generation, prompt: '不得发送' });
  await assert.rejects(followDramaWork(pending, (id, options) => subject.apiGetScriptTask(projectId, id, options), { interval: 0 }),
    { state: 'unknown', code: 'EXECUTION_INTERRUPTED' });
  await subject.apiBatchGenerate(projectId, { ...generation, baseRevision: 1, subjectIds: [subjectId], onlyWithoutPrimary: true });
  await subject.apiEditSubjectCandidate(projectId, subjectId, { requestId, baseRevision: 3, candidateId, mode: 'model', modelRef, instruction: '调整用光' });
  assert.deepEqual((await subject.apiGetSubjectGenerationHistory(subjectId, { limit: 20, cursor: 'page' })).items, [row]);
  await apiResolveAssetDownload({ kind: 'generation_history', historyId });
  checkCall(calls[0], `${base}/script/extract-subjects`, 'POST', { requestId, sourceRevision: 2, episodeIds: [episodeId], modelRef });
  checkCall(calls[1], `${subjectPath}/extract-fields`, 'POST', { requestId, baseRevision: 3, modelRef });
  checkCall(calls[2], `${subjectPath}/generations`, 'POST', generation);
  checkCall(calls[3], `${base}/tasks/${taskId}`, 'GET');
  checkCall(calls[4], `${base}/subject-generations`, 'POST', { ...generation, baseRevision: 1, subjectIds: [subjectId], onlyWithoutPrimary: true });
  checkCall(calls[5], `${subjectPath}/candidate-edits`, 'POST', { requestId, baseRevision: 3, candidateId, mode: 'model', modelRef, instruction: '调整用光' });
  checkCall(calls[6], `${subjectPath}/generation-history?cursor=page&limit=20`, 'GET');
  checkCall(calls[7], '/api/v1/downloads/resolve', 'POST', { source: { kind: 'generation_history', historyId } });
});

test('主体单图按模型目录提交异步标志和有效尺寸', async () => {
  const [asyncWithoutSize, asyncWithSize, sync, editAsync] = normalizeSubjectImageModels([
    imageCatalogItem('onelink:model:fixture-a', { asyncOperations: ['generate'], maxReferenceImages: 3 }),
    imageCatalogItem('onelink:model:fixture-b', { allowedSizes: ['2K'], defaultSize: '2K', asyncOperations: ['generate'] }),
    imageCatalogItem('onelink:model:fixture-c', { allowedSizes: ['1024x1024'] }),
    imageCatalogItem('onelink:model:fixture-d', { modes: ['generate', 'edit'], asyncOperations: ['edit'] }),
    { modelRef: 'onelink:model:not-ready', image: { runnable: false, parameters: null } },
  ]);
  assert.deepEqual(asyncWithoutSize.resolutions, []);
  assert.equal(asyncWithoutSize.requiresAsync, true);
  assert.equal(asyncWithoutSize.maxRefImages, 3);
  assert.equal(asyncWithoutSize.supportsEdit, false);
  assert.equal(asyncWithSize.defaultResolution, '2K');
  assert.equal(sync.maxRefImages, 0);
  assert.equal(editAsync.supportsEdit, true);
  assert.equal(editAsync.requiresAsync, false);
  assert.equal(editAsync.requiresEditAsync, true);

  const cases = [
    [asyncWithoutSize, '', { async: true }],
    [asyncWithSize, '2K', { size: '2K', async: true }],
    [sync, '1024x1024', { size: '1024x1024' }],
    [sync, '4096x4096', undefined],
    [sync, '', undefined],
    [editAsync, '', undefined],
  ];
  const generationMode = 'single';
  const version = { requestId, baseRevision: 3 };
  const calls = mockFetch(Array(cases.length).fill(task('subject_image')));
  for (const [index, [model, resolution, parameters]] of cases.entries()) {
    const input = buildSubjectGenerationParams({ model, resolution, generationMode });
    if (parameters === undefined) assert.strictEqual(input.parameters, undefined);
    else assert.deepEqual(input.parameters, parameters);
    if (model === sync && parameters) assert.equal('async' in input.parameters, false);
    await subject.apiGenerateSubjectImage(projectId, subjectId, { ...version, ...input });
    checkCall(calls[index], `${subjectPath}/generations`, 'POST', {
      ...version, modelRef: model.value, generationMode, ...(parameters ? { parameters } : {}),
    });
  }
});

test('候选图模型编辑仅在模型要求异步时提交 parameters', async () => {
  const [asyncEdit, asyncGenerate] = normalizeSubjectImageModels([
    imageCatalogItem(modelRef, { modes: ['generate', 'edit'], asyncOperations: ['edit'] }),
    imageCatalogItem('onelink:model:fixture-gen', { modes: ['generate', 'edit'], asyncOperations: ['generate'] }),
  ]);
  const calls = mockFetch([task('subject_edit'), task('subject_edit')]);
  const version = { requestId, baseRevision: 3 };
  const edit = { candidateId, instruction: '调整用光' };
  const asyncInput = buildSubjectEditParams({ model: asyncEdit, ...edit });
  const syncInput = buildSubjectEditParams({ model: asyncGenerate, ...edit });
  assert.equal('parameters' in syncInput, false);

  await subject.apiEditSubjectCandidate(projectId, subjectId, { ...version, ...asyncInput });
  await subject.apiEditSubjectCandidate(projectId, subjectId, { ...version, ...syncInput });
  const expected = { ...version, ...edit, mode: 'model', modelRef };
  checkCall(calls[0], `${subjectPath}/candidate-edits`, 'POST', { ...expected, parameters: { async: true } });
  checkCall(calls[1], `${subjectPath}/candidate-edits`, 'POST', { ...expected, modelRef: asyncGenerate.value });
});

test('主体候选扩图只提交场景操作与几何，普通生图参数白名单保持原样', async () => {
  const version = { requestId, baseRevision: 3 };
  const geometry = { left: 24, top: 0, right: 0, bottom: 48 };
  const edit = { ...version, candidateId, mode: 'model', operation: 'outpaint',
    instruction: '向左和下扩展', parameters: { geometry } };
  const calls = mockFetch([() => asJson(task('subject_edit'), 202)]);
  await subject.apiEditSubjectCandidate(projectId, subjectId, edit);
  checkCall(calls[0], `${subjectPath}/candidate-edits`, 'POST', edit);
  for (const ref of [modelRef, null]) {
    await assert.rejects(subject.apiEditSubjectCandidate(projectId, subjectId, { ...edit, modelRef: ref }), /请省略 modelRef/);
  }
  for (const parameters of [undefined, { geometry, async: true }, { geometry, maskAssetId: assetId }]) {
    await assert.rejects(subject.apiEditSubjectCandidate(projectId, subjectId, { ...edit, parameters }), /仅接受几何参数/);
  }
  await assert.rejects(subject.apiEditSubjectCandidate(projectId, subjectId, { ...edit, mode: 'uploaded', assetId }), /扩图须使用候选图模型编辑/);
  await assert.rejects(subject.apiEditSubjectCandidate(projectId, subjectId, { ...edit, operation: undefined, modelRef }), /参数不受支持/);
  for (const parameters of [{ geometry }, { maskAssetId: assetId }]) {
    assert.throws(() => subject.apiGenerateSubjectImage(projectId, subjectId, { ...version, modelRef, parameters }), /参数不受支持/);
  }
  assert.equal(calls.length, 1);
  assert.equal(subject.subjectCandidateEditMessage({ code: 'SCENE_NOT_ENABLED' }, 'outpaint'), '扩图场景尚未启用');
  assert.equal(subject.subjectCandidateEditMessage({ code: 'SCENE_MODEL_UNAVAILABLE' }, 'outpaint'), '扩图场景暂无可用模型');
});

test('主体蒙版编辑拒绝显式模型和扩图，无蒙版仍要求选模', async () => {
  const calls = mockFetch([]);
  const edit = { requestId, baseRevision: 3, candidateId, mode: 'model', instruction: '补天空' };
  for (const ref of [modelRef, null]) {
    await assert.rejects(subject.apiEditSubjectCandidate(projectId, subjectId, {
      ...edit, modelRef: ref, parameters: { maskAssetId: assetId },
    }), /请省略 modelRef/);
  }
  await assert.rejects(subject.apiEditSubjectCandidate(projectId, subjectId, {
    ...edit, operation: 'outpaint', parameters: { maskAssetId: assetId },
  }), /仅接受几何参数/);
  await assert.rejects(subject.apiEditSubjectCandidate(projectId, subjectId, edit), /请选择可用模型/);
  assert.equal(calls.length, 0);
  assert.equal(subject.subjectCandidateEditMessage({ code: 'PROVIDER_DISABLED' }), 'OneLinkAI 服务已停用');
  assert.equal(subject.subjectCandidateEditMessage({ code: 'SCENE_NOT_ENABLED' }), '局部重绘场景尚未启用');
  assert.equal(subject.subjectCandidateEditMessage({ code: 'SCENE_MODEL_UNAVAILABLE' }), '局部重绘场景暂无可用模型');
});

test('主体智能超清拒绝显式模型和非场景字段，沿用场景错误表', async () => {
  const calls = mockFetch([]);
  const edit = { requestId, baseRevision: 3, candidateId, mode: 'model', operation: 'smart_upscale',
    instruction: '提高细节', parameters: { size: '4K', aspect_ratio: '16:9' } };
  for (const ref of [modelRef, null]) {
    await assert.rejects(subject.apiEditSubjectCandidate(projectId, subjectId, { ...edit, modelRef: ref }), /请省略 modelRef/);
  }
  for (const extra of [{ async: true }, { geometry: {} }, { maskAssetId: assetId }]) {
    await assert.rejects(subject.apiEditSubjectCandidate(projectId, subjectId, {
      ...edit, parameters: { ...edit.parameters, ...extra },
    }), /仅接受画质和图片比例/);
  }
  assert.equal(calls.length, 0);
  assert.equal(subject.subjectCandidateEditMessage({ code: 'SCENE_NOT_ENABLED' }, 'smart_upscale'), '智能超清场景尚未启用');
  assert.equal(subject.subjectCandidateEditMessage({ code: 'SCENE_MODEL_UNAVAILABLE' }, 'smart_upscale'), '智能超清场景暂无可用模型');
});

test('主体新提取读取当前默认，提交回包丢失后沿原模型和编号续跑', async () => {
  const defaults = ['onelink:model:default-b', 'onelink:model:default-c'];
  let currentDefault = defaults[0];
  const reads = [], posts = [];
  const h = subjectExtractionHarness({
    apiGetModels: async ({ category }) => {
      reads.push(category);
      return chatCatalog([chatModel, { ...chatModel, modelRef: currentDefault, isDefault: false }], [chatDefault(currentDefault)]);
    },
    apiExtractSubjectsByEpisodes: async (_projectId, { signal, ...input }) => {
      assert.equal(signal.aborted, false);
      posts.push(input);
      if (posts.length === 1) throw Object.assign(new Error('模拟受理回包丢失'), { isNetworkError: true });
      return { id: 'task', state: 'pending' };
    },
  });
  await h.run();
  assert.deepEqual(reads, ['chat']);
  assert.equal(h.pending().status, 'unknown');
  assert.equal(h.pending().input.modelRef, defaults[0]);
  currentDefault = defaults[1];
  await h.run(undefined, { retryFailed: true });
  assert.deepEqual(reads, ['chat']);
  assert.deepEqual(posts[1], posts[0]);
  assert.equal(h.pending(), null);
  await h.run();
  assert.deepEqual(reads, ['chat', 'chat']);
  assert.equal(posts[2].modelRef, defaults[1]);
  assert.notEqual(posts[2].requestId, posts[0].requestId);
});

test('主体提取终态失败手动重试时用新编号和当前默认提交原分集与版本', async () => {
  const modelB = 'onelink:model:default-b', modelC = 'onelink:model:default-c';
  const firstEpisode = uuid(192), secondEpisode = uuid(193);
  const extractPath = `${scriptPath}/extract-subjects`;
  let ref = modelB, revision = 9;
  let submitted = 0;
  const scopeReads = [];
  const respond = call => {
    if (call.url === chatModelsPath) {
      return asJson(chatCatalog([chatModel, { ...chatModel, modelRef: ref }], [chatDefault(ref)]));
    }
    if (call.url === extractPath) {
      submitted++;
      return asJson(task('subject_extract', submitted === 3 ? 'succeeded' : 'running', {
        id: uuid(200 + submitted), requestId: requestBody(call).requestId,
      }), 202);
    }
    return asJson(task('subject_extract', 'failed', {
      id: uuid(200 + submitted), errorCode: 'SUBJECT_EXTRACTION_FAILED',
    }));
  };
  const calls = mockFetch(Array(8).fill(respond));
  const submissions = () => calls.filter(call => call.url === extractPath);
  const h = subjectExtractionHarness({
    activeProjectIdForExtraction: projectId, extractionOwnerId: ownerId,
    projectDetailOwner: { current: { id: projectId, session: 1 } },
    apiGetScriptWorkspace: async () => { scopeReads.push('workspace'); return { revision }; },
    apiGetEpisodes: async () => {
      scopeReads.push('episodes');
      return [{ id: firstEpisode, text: '先前选中的正文' }, { id: secondEpisode, text: '新选择的正文' }];
    },
    apiGetModels,
    apiExtractSubjectsByEpisodes: subject.apiExtractSubjectsByEpisodes,
    apiGetScriptTask: subject.apiGetScriptTask,
    followDramaWork: (task, read, options) => followDramaWork(task, read, { ...options, interval: 0 }),
  });

  await h.run([firstEpisode]);
  assert.equal(h.pending().taskId, uuid(201));
  assert.equal(h.pending().status, 'failed');
  const firstRequest = dramaId(requestBody(submissions()[0]).requestId);
  const frozenScope = { episodeIds: [firstEpisode], sourceRevision: 9 };
  checkCall(calls[0], chatModelsPath, 'GET');
  checkCall(submissions()[0], extractPath, 'POST', { requestId: firstRequest, ...frozenScope, modelRef: modelB });
  checkCall(calls[2], `${base}/tasks/${uuid(201)}`, 'GET');
  assert.deepEqual(h.pending().input, requestBody(submissions()[0]));

  ref = modelC;
  revision = 27;
  scopeReads.length = 0;
  await h.run();
  assert.equal(calls.length, 3);
  assert.equal(h.pending().status, 'failed');
  await h.run(undefined, { retryFailed: true });
  const retried = submissions()[1];
  const retryRequest = dramaId(requestBody(retried).requestId);
  assert.notEqual(retryRequest, firstRequest);
  checkCall(retried, extractPath, 'POST', { requestId: retryRequest, ...frozenScope, modelRef: modelC });
  assert.deepEqual(calls.slice(3).map(call => call.url), [chatModelsPath, extractPath, `${base}/tasks/${uuid(202)}`]);
  assert.deepEqual(scopeReads, []);
  assert.deepEqual(h.pending().input, requestBody(retried));

  await h.run([secondEpisode]);
  assert.deepEqual(scopeReads.slice(0, 2), ['workspace', 'episodes']);
  checkCall(calls[6], chatModelsPath, 'GET');
  const freshRequest = dramaId(requestBody(submissions()[2]).requestId);
  assert.notEqual(freshRequest, retryRequest);
  checkCall(submissions()[2], extractPath, 'POST', {
    requestId: freshRequest, episodeIds: [secondEpisode], sourceRevision: 27, modelRef: modelC,
  });
  assert.equal(calls.length, 8);
  assert.equal(h.pending(), null);
});

test('主体终态失败重试遇模型目录阻断时保留原记录，默认恢复后可再次重试', async () => {
  const originalInput = { requestId, sourceRevision: 12, episodeIds: [episodeId], modelRef: 'onelink:model:old-default' };
  const failed = { taskId, phase: 'subject', status: 'failed', input: originalInput };
  const snapshot = structuredClone(failed);
  const calls = mockFetch([
    chatCatalog([chatModel], [chatDefault(modelRef, { source: 'user', effective: false })]),
    chatCatalog([{ ...chatModel, adaptation: null }], [chatDefault(modelRef, {
      effective: false, unavailableReason: 'MODEL_CONTEXT_WINDOW_REQUIRED',
    })]),
    unavailable,
    chatCatalog(),
    call => asJson(task('subject_extract', 'succeeded', { id: uuid(206), requestId: requestBody(call).requestId }), 202),
  ]);
  const h = subjectExtractionHarness({ pending: failed, activeProjectIdForExtraction: projectId, extractionOwnerId: ownerId,
    apiGetModels, apiExtractSubjectsByEpisodes: subject.apiExtractSubjectsByEpisodes });
  const retry = () => h.run(undefined, { retryFailed: true });
  for (const [index, message] of [/配置 API Key/, /缺少上下文窗口配置/, /暂时无法读取/].entries()) {
    await retry();
    assert.equal(calls.length, index + 1);
    checkCall(calls[index], chatModelsPath, 'GET');
    assert.deepEqual(h.pending(), snapshot);
    assert.deepEqual(h.journal, []);
    assert.match(h.state.setExtractErrorByProject[projectId], message);
  }
  await retry();
  checkCall(calls[3], chatModelsPath, 'GET');
  const newRequest = dramaId(requestBody(calls[4]).requestId);
  assert.notEqual(newRequest, requestId);
  checkCall(calls[4], `${scriptPath}/extract-subjects`, 'POST', { ...snapshot.input, requestId: newRequest, modelRef });
  assert.equal(h.pending(), null);
});

test('主体提取仍在提交、轮询或读取结果时保留原任务与参数', async () => {
  const input = { requestId, sourceRevision: 12, episodeIds: [episodeId], modelRef: 'onelink:model:original' };
  const settled = task('subject_extract', 'succeeded', { modelRef: input.modelRef });
  for (const [pending, method, url] of [
    [{ status: 'submitting', phase: 'subject', input }, 'POST', `${scriptPath}/extract-subjects`],
    [{ status: 'running', phase: 'subject', input, taskId }, 'GET', `${base}/tasks/${taskId}`],
    [{ status: 'paused', phase: 'results', input, taskId }],
  ]) {
    const calls = mockFetch(url ? [settled] : []);
    const h = subjectExtractionHarness({ pending, activeProjectIdForExtraction: projectId, extractionOwnerId: ownerId,
      apiGetModels, apiGetScriptTask: subject.apiGetScriptTask, apiExtractSubjectsByEpisodes: subject.apiExtractSubjectsByEpisodes });
    await h.run(undefined, { retryFailed: true });
    assert.equal(calls.length, url ? 1 : 0);
    if (url) checkCall(calls[0], url, method, method === 'POST' ? input : undefined);
    assert.equal(h.pending(), null);
  }
});

test('主体提取的同步拒绝保留公开说明，只有代码时按中文提示', async () => {
  const code = 'MODEL_CONTEXT_BUDGET_INSUFFICIENT';
  for (const [message, expected] of [[code, '模型输入容量不足，请精简内容或切换模型'], ['输入过长', '输入过长']]) {
    const h = subjectExtractionHarness({
      apiExtractSubjectsByEpisodes: async () => { throw Object.assign(new Error(message), { code, status: 409 }); },
    });
    await h.run();
    assert.equal(h.state.setExtractErrorByProject.p, expected);
  }
});

test('主体新提取缺少有效默认或上下文窗口时停止在提交前', async () => {
  for (const [catalog, message] of [
    [chatCatalog([chatModel], []), '请先在模型配置中设置默认对话模型'],
    [chatCatalog([chatModel], [chatDefault(modelRef, { source: 'user', effective: false })]), '配置 API Key'],
    [chatCatalog([{ ...chatModel, adaptation: { metadata: { contextWindow: 0 } } }]), '缺少上下文窗口配置'],
  ]) {
    const h = subjectExtractionHarness({ apiGetModels: async () => catalog });
    await h.run();
    assert.ok(h.state.setExtractErrorByProject.p.includes(message));
    assert.equal(h.calls.some(([call]) => call === 'extract'), false);
    assert.deepEqual(h.journal, []);
  }
});

test('平台默认缺少上下文窗口时，主体失败面板显示配置指引', async () => {
  const catalog = chatCatalog([{ ...chatModel, adaptation: null }], [chatDefault(modelRef, {
    effective: false, unavailableReason: 'MODEL_CONTEXT_WINDOW_REQUIRED',
  })]);
  const h = subjectExtractionHarness({ apiGetModels: async () => catalog });
  await h.run();
  const message = h.state.setExtractErrorByProject.p;
  assert.equal(message, '当前默认对话模型缺少上下文窗口配置，无法用于漫剧结构化解析，请先联系管理员补全或更换默认对话模型');
  assert.equal(h.calls.some(([name]) => name === 'extract'), false);

  const page = await componentFixture('pages/SubjectPage', 'SubjectPage', {
    useMemo: compute => compute(), useAvailableModels: () => ({ models: [], defaultModel: null }),
    useDramaSubjectTasks: () => ({ active: {}, outcomes: {} }), normalizeSubjectImageModels,
    ...tags('SubjectWorkspace', 'SubjectExtractionError', 'SubjectEmptyIcons'),
  });
  const panel = await componentFixture('components/subject/SubjectExtractionState', 'SubjectExtractionError', tags('Button'));
  let retries = 0;
  try {
    const view = page.render({ projectId, ownerId, extractError: message, onRetryExtractSubjects: () => retries++ });
    const errorPanel = panel.render(findNode(view, 'SubjectExtractionError').props);
    assert.equal(findNode(errorPanel, 'span', message).props.role, 'alert');
    findNode(errorPanel, 'Button', '重新提取主体').props.onClick();
    assert.equal(retries, 1);
    assert.ok(findNode(panel.render({}), 'span', '糟糕，提取主体失败了，待会儿再试试吧！'));
  } finally { page.unmount(); panel.unmount(); }
});

test('主体编辑图片选模遵循权威默认引用，场景描述独立校验默认对话及上下文', async () => {
  const scene = subjectRow({ kind: 'scene', name: '渡口' });
  const imageItems = [
    { ...imageCatalogItem('onelink:model:legacy-image', { name: '图片 A', allowedSizes: ['1024x1024'] }),
      preferences: [{ usage: 'image', effectiveDefault: true }] },
    imageCatalogItem('onelink:model:default-image', { name: '图片 B' }),
  ];
  assert.deepEqual(normalizeSubjectImageModels(imageItems).map(model => model.isDefault), [false, false]);
  assert.deepEqual(normalizeSubjectImageModels(imageItems, imageItems[1].modelRef).map(model => model.isDefault), [false, true]);

  const descModel = { ...chatModel, modelRef: 'onelink:model:scene-chat', name: '场景对话默认', isDefault: false };
  const readState = { loading: false, error: '', retry() {} };
  const imageState = { ...readState, models: imageItems, defaultModel: null };
  const descState = { ...readState, models: [chatModel, descModel], defaultModel: null, defaultInfo: null };
  const submissions = [];
  const panel = await componentFixture('components/subject/EditSubjectPanel', 'EditSubjectPanel', {
    mapSubjectImageResponse,
    useMemo: compute => compute(),
    useAvailableModels: category => category === 'image' ? imageState : descState,
    firstFormatIssue, normalizeSubjectImageModels, dramaDefaultChatModelError, buildSubjectGenerationParams,
    apiGetSubjectDetail: async () => ({ ...scene, reference_images: [], candidates: { items: [] } }),
    ...tags('Button', 'TextField', 'ConfirmDialog', 'ModelReadStatus', 'SubjectEditForm', 'SubjectGenerationAction',
      'SubjectImageList', 'SubjectPanelHeader'),
  });
  const options = await componentFixture('components/subject/SubjectGenerationOptions', 'SubjectGenerationOptions',
    tags('ModelIcon', 'Select'));
  const render = () => panel.render({ projectId, subject: scene, tab: 'scene', tabLabel: '场景',
    submitTask: async (_selection, input) => { submissions.push(input); return true; } });
  const form = () => findNode(render(), 'SubjectEditForm').props;
  const imageSelect = () => findNode(options.render(form()), 'Select').props;
  const imageButton = () => findNode(render(), 'SubjectGenerationAction').props;
  const descriptionButton = () => findNode(form().descriptionAction, 'Button').props;
  const descriptionStatus = () => findNode(form().descriptionAction, 'ModelReadStatus').props;
  try {
    render();
    await flush();
    assert.equal(imageSelect().value, '');
    assert.equal(imageSelect().displayValue, '请选择图片模型');
    assert.equal(imageButton().disabled, true);
    await imageButton().onGenerate();
    assert.equal(descriptionButton().disabled, true);
    assert.equal(descriptionStatus().error, '请先在模型配置中设置默认对话模型');
    await descriptionButton().onClick();
    assert.deepEqual(submissions, []);

    imageState.defaultModel = imageItems[1];
    assert.equal(imageSelect().value, imageItems[1].modelRef);
    assert.equal(imageButton().disabled, false);
    await imageButton().onGenerate();
    assert.equal(submissions[0].input.modelRef, imageItems[1].modelRef);
    assert.equal(submissions[0].input.parameters, undefined);
    imageState.defaultModel = null;
    imageSelect().onChange(imageItems[0].modelRef);
    assert.equal(imageSelect().value, imageItems[0].modelRef);
    assert.equal(imageButton().disabled, false);

    descState.defaultModel = { ...descModel, adaptation: { metadata: { contextWindow: 2.5 } } };
    assert.equal(descriptionButton().disabled, true);
    assert.match(descriptionStatus().error, /场景对话默认.*缺少上下文窗口配置/);
    await descriptionButton().onClick();
    assert.equal(submissions.length, 1);
    descState.defaultModel = descModel;
    assert.equal(descriptionButton().disabled, false);
    await descriptionButton().onClick();
    assert.deepEqual(submissions[1], { action: 'fields', subjectId, input: {
      field: 'description', modelRef: descModel.modelRef, baseRevision: scene.revision,
    } });
  } finally { panel.unmount(); options.unmount(); }
});

test('工作台图片详情保留场景拒绝动作、来源与蒙版业务限制', async () => {
  const image = { available: true, historyId: candidateId, assetId, type: 'image', mediaType: 'image',
    status: 'done', imageUrl: '/thumb.png', originalUrl: '/original.png' };
  let imageEditScenes = {};
  const history = { cards: [image], groups: [{ taskId, outputs: [image] }], refreshCard: async card => card };
  const page = await componentFixture('pages/CreationPage', 'AccountCreationPage', {
    useWorkbenchModelDirectory: () => ({ scenes: imageEditScenes }),
    useWorkbenchHistory: () => history, useCreationGeneration: () => ({ jobs: [] }), useAssetDownloads: () => ({}),
    getAuthRequestSignal: signal => signal, useCreationStore: { getState: () => ({ setAccount() {} }) },
    listAcceptedWorkbenchImageEdits() {}, settleAcceptedWorkbenchImageEdit() {},
    window: { location: { search: '' }, addEventListener() {}, removeEventListener() {} },
    VideoEditSubmissionContext: { Provider: 'VideoEditSubmissionProvider' },
    ...tags('CreationWorkspace', 'CreationInputCard', 'CreationPageOverlays', 'AssetDownloadProgress'),
  });
  const workspace = await componentFixture('components/creation/CreationWorkspace', 'CreationWorkspace', {
    CREATION_TABS: [], ...tags('CreationToolbar', 'CreationResultState', 'CreationInputDock'),
  });
  const result = await componentFixture('components/creation/CreationResultState', 'CreationResultState', tags('CreationImageResultCard'));
  const card = await componentFixture('components/creation/CreationImageResultCard', 'CreationImageResultCard', {
    useLocalImageEdits: () => ({}), ...tags('ImageDetailModal', 'AsyncImagePreview'),
  });
  const createContexts = () => {
    let index = 0;
    return () => ({ Provider: 'EditProvider' + index++ });
  };
  const detail = await componentFixture('components/ImageDetailModal', 'ImageDetailModal', {
    createContext: createContexts(), createPortal: node => node, document: { body: {} },
    useModalSize: () => ({ width: 1200, height: 800, scale: 1 }),
    readEditMetadata: () => ({}), mayShowEditPrompt: () => false,
    IMAGE_EDIT_SCENES, sceneSourceLabel, keepImageEditToolVisible, showGlobalToast, WORKBENCH_MASK_EDIT_UNAVAILABLE,
    ...tags('FavoriteIcon', 'DeleteIcon', 'ImageEditIcon', 'AsyncImagePreview', 'OutpaintModal'),
  });
  let tree;
  const tool = await componentFixture('components/ImageDetailModal', 'EditTool', {
    createContext: createContexts(), useContext: context => findNode(tree, context.Provider).props.value,
    openImageEditTool, SHOW_MULTI_ANGLE_ENTRIES: false,
  });
  const imageProps = () => {
    const workspaceProps = findNode(page.render({ isLoggedIn: true, ownerId }), 'CreationWorkspace').props;
    const resultProps = findNode(workspace.render(workspaceProps), 'CreationResultState').props;
    return findNode(result.render(resultProps), 'CreationImageResultCard').props;
  };
  const detailProps = () => findNode(card.render(imageProps()), 'ImageDetailModal').props;
  const clickTool = label => {
    tree = detail.render(detailProps());
    const props = nodes(tree).find(node => node.type?.name === 'EditTool' && node.props.label === label).props;
    tool.render(props).props.onClick();
  };
  const toast = () => useToastStore.getState().toast;
  let configClicks = 0;
  const opened = () => { configClicks++; };
  window.addEventListener(OPEN_ONELINK_CONFIG_EVENT, opened);

  try {
    const clicked = nodes(card.render(imageProps())).find(node => node.type === 'div' && node.props.onClick);
    clicked.props.onClick();
    await flush();
    for (const [scene, visible] of [
      [{ available: true }, true],
      [{ available: false, reason: 'SCENE_MODEL_UNAVAILABLE' }, false],
      [{ available: false, reason: 'SCENE_CUSTOM_PROVIDER_UNSUPPORTED' }, true],
      [undefined, true],
    ]) {
      imageEditScenes = { [OUTPAINT_SCENE]: scene };
      assert.strictEqual(detailProps().imageEditScenes[OUTPAINT_SCENE], scene);
      const labels = nodes(detail.render(detailProps())).filter(node => node.type?.name === 'EditTool')
        .map(node => node.props.label);
      assert.equal(labels.includes('扩图'), visible);
      assert.ok(labels.includes('裁剪'));
    }
    const rejected = { available: false, reason: 'SCENE_CUSTOM_PROVIDER_UNSUPPORTED' };
    imageEditScenes = { [OUTPAINT_SCENE]: rejected, [SMART_UPSCALE_SCENE]: rejected, 'image.inpaint': rejected };
    const network = mockFetch([]);
    for (const label of ['扩图', '智能超清', '局部重绘', '消除笔']) {
      clickTool(label);
      assert.equal(toast().message, '当前服务商模型不支持此功能，请切换 OneLinkAI 试试');
      assert.equal(toast().action.label, '切换 OneLinkAI');
      assert.equal(configClicks, 0);
    }
    toast().action.onClick();
    assert.equal(configClicks, 1);
    imageEditScenes = { 'image.inpaint': { available: true } };
    for (const label of ['局部重绘', '消除笔']) {
      clickTool(label);
      assert.equal(toast().message, '工作台暂不支持此编辑模式，请在画布或分镜中使用');
      assert.equal(toast().action, undefined);
    }
    imageEditScenes[OUTPAINT_SCENE] = {
      available: true, resolvedSource: { providerKind: 'custom', providerName: '图像服务', modelName: '扩图模型' },
    };
    clickTool('扩图');
    assert.equal(findNode(detail.render(detailProps()), 'OutpaintModal').props.sceneSource, '图像服务 · 扩图模型');
    assert.equal(network.length, 0);
  } finally {
    window.removeEventListener(OPEN_ONELINK_CONFIG_EVENT, opened);
    useToastStore.getState().hideToast();
    [page, workspace, result, card, detail, tool].forEach(fixture => fixture.unmount());
  }
});

test('主体详情六个原版工具打开现有图片编辑器并绑定点选候选', async () => {
  const list = await componentFixture('components/subject/SubjectImageList', 'SubjectImageList', {
    canShowImageEditTool, ...tags('MediaDetailModal'),
  });
  const detail = await componentFixture('components/MediaDetailModal', 'MediaDetailModal', {
    useDramaSnapshotReferences: () => [],
    ImageEditContext: { Provider: 'ImageEditProvider' },
    useModalSize: () => ({ width: 1200, height: 800, scale: 1 }),
    imageEditToolScene, openImageEditTool,
    ...tags('LocalImageEditor', 'MediaVideoPlayerBar', 'ConfirmDialog', 'Toggle', 'FavoriteIcon', 'DeleteIcon', 'Tooltip', 'CopyPromptButton'),
  });
  const localEditor = await componentFixture('components/image-edit/LocalImageEditor', 'LocalImageEditor', {
    imageEditToolScene, sceneSourceLabel, ...tags('ImageCropModal', 'ImageFlipModal', 'InpaintModal', 'UpscaleModal', 'OutpaintModal'),
  });
  const { SHOW_MULTI_ANGLE_ENTRIES } = await import('../src/config/MultiAngleEntryVisibility.js');
  assert.equal(SHOW_MULTI_ANGLE_ENTRIES, false);
  const second = uuid(172);
  const generatedImages = [
    { id: candidateId, assetId, url: '/thumb.png', rawUrl: '/original.png' },
    { id: second, assetId: uuid(173), url: '/next.png', rawUrl: '/next-original.png' },
  ];
  const calls = [];
  const onelink = { providerKind: 'onelink', providerName: 'OneLinkAI' };
  const custom = { providerKind: 'custom', providerName: '主体扩图', modelName: '扩图模型' };
  const scenes = {
    'image.inpaint': { available: true, resolvedSource: onelink },
    [SMART_UPSCALE_SCENE]: { available: true, supportedSizes: ['3K', '4K'], resolvedSource: onelink },
    [OUTPAINT_SCENE]: { available: true, resolvedSource: custom },
  };
  const props = { generatedImages, mediaDetailOpen: true, imageEditScenes: scenes,
    onGeometryEdit: (...args) => calls.push(args), onModelEdit: (...args) => calls.push(args) };
  const modes = [['局部重绘', 'inpaint'], ['智能超清', 'upscale'], ['消除笔', 'erase'], ['扩图', 'outpaint'], ['裁剪', 'crop'], ['翻转', 'flip']];
  try {
    const detailProps = findNode(list.render(props), 'MediaDetailModal').props;
    assert.deepEqual(detailProps.allowedImageEdits, modes.map(([label]) => label));
    assert.deepEqual(findNode(list.render({ ...props, editingDisabled: true }), 'MediaDetailModal').props.allowedImageEdits, []);
    const disabled = findNode(list.render({ ...props, imageEditScenes: { ...scenes, [SMART_UPSCALE_SCENE]: { available: false } } }), 'MediaDetailModal').props;
    assert.deepEqual(disabled.allowedImageEdits, modes.map(([label]) => label).filter(label => label !== '智能超清'));
    for (const imageEditScenes of [undefined, {}, { 'image.inpaint': { available: false, reason: 'SCENE_NOT_ENABLED' } }]) {
      const pending = findNode(list.render({ ...props, imageEditScenes }), 'MediaDetailModal').props;
      assert.deepEqual(pending.allowedImageEdits, ['裁剪', '翻转']);
    }
    const customOnly = findNode(list.render({ ...props, imageEditScenes: { [OUTPAINT_SCENE]: scenes[OUTPAINT_SCENE] } }), 'MediaDetailModal').props;
    assert.deepEqual(customOnly.allowedImageEdits, ['扩图', '裁剪', '翻转']);
    for (const [label, operation] of modes) {
      const view = detail.render(detailProps);
      const toolLabels = nodes(view).filter(node => node.type?.name === 'EditTool').map(node => node.props.label);
      assert.deepEqual(toolLabels, ['多机位', ...modes.map(([name]) => name)]);
      findNode(view, 'ImageEditProvider').props.value.edit(label);
      const editor = findNode(detail.render({ ...detailProps, images: [...detailProps.images].reverse() }), 'LocalImageEditor').props;
      assert.equal(editor.mode, label);
      assert.equal(editor.card.id, candidateId);
      assert.equal(editor.card.assetId, assetId);
      assert.equal(editor.card.imageUrl, '/original.png');
      assert.strictEqual(editor.imageEditScenes, scenes);
      const selected = localEditor.render(editor).props;
      if (operation === 'upscale') assert.deepEqual(selected.supportedSizes, ['3K', '4K']);
      if (['inpaint', 'erase', 'upscale'].includes(operation)) assert.equal(selected.sceneSource, 'OneLinkAI');
      if (operation === 'outpaint') assert.equal(selected.sceneSource, '主体扩图 · 扩图模型');
      const edit = { mode: operation, file: new File(['fixture'], 'result.png', { type: 'image/png' }) };
      editor.onSave.submitCandidate(edit);
      if (operation === 'crop' || operation === 'flip') assert.deepEqual(calls.at(-1), [candidateId, edit.file]);
      else {
        assert.equal(calls.at(-1)[0].assetId, assetId);
        assert.equal(calls.at(-1)[1], edit);
      }
      editor.onClose();
    }
    const rejected = { available: false, reason: 'SCENE_CUSTOM_PROVIDER_UNSUPPORTED' };
    const unavailable = findNode(list.render({ ...props, imageEditScenes: {
      'image.inpaint': rejected, [SMART_UPSCALE_SCENE]: rejected, [OUTPAINT_SCENE]: rejected,
    } }), 'MediaDetailModal').props;
    const editedCount = calls.length;
    assert.deepEqual(unavailable.allowedImageEdits, modes.map(([label]) => label));
    for (const [label] of modes.slice(0, 4)) {
      findNode(detail.render(unavailable), 'ImageEditProvider').props.value.edit(label);
      assert.equal(useToastStore.getState().toast.message, '当前服务商模型不支持此功能，请切换 OneLinkAI 试试');
      assert.equal(findNode(detail.render(unavailable), 'LocalImageEditor'), undefined);
    }
    assert.equal(calls.length, editedCount);
  } finally {
    useToastStore.getState().hideToast();
    [list, detail, localEditor].forEach(fixture => fixture.unmount());
  }
});

test('分镜详情从空目录切到仅自定义和多卡场景，实际按钮分别进入编辑器或提示切换', async t => {
  const { mergeStoryboardMediaItems } = await import('../src/components/storyboard/StoryboardMediaItems.js');
  const { storyboardMediaType } = await import('../src/utils/storyboardMediaDedup.js');
  const ImageEditContext = { Provider: 'ImageEditProvider' }, VideoEditContext = { Provider: 'VideoEditProvider' };
  const detail = await componentFixture('components/storyboard/StoryboardMediaDetailModal', 'StoryboardMediaDetailModal', {
    useDramaSnapshotReferences: () => [],
    ImageEditContext, VideoEditContext, mergeStoryboardMediaItems, storyboardMediaType,
    imageEditToolScene, canShowImageEditTool, openImageEditTool,
    useLocalImageEdits: () => ({ images: [] }), useMemo: compute => compute(), useMediaPlayback: () => ({ pause() {} }),
    useModalSize: () => ({ width: 1200, height: 800, scale: 1 }), normalizeImageUrl: url => url,
    createPortal: node => node, document: { body: {} },
    ...tags('StoryboardMediaDetailPanel', 'LocalImageEditor', 'AsyncImagePreview', 'MediaLoadStatus', 'MediaVideoPlayerBar', 'VideoFrameModal'),
  });
  let tree;
  const panel = await componentFixture('components/storyboard/StoryboardMediaDetailPanel', 'StoryboardMediaDetailPanel', {
    ImageEditContext, VideoEditContext, SHOW_MULTI_ANGLE_ENTRIES: false,
    useContext: context => findNode(tree, context.Provider).props.value,
    ...tags('FavoriteIcon', 'DeleteIcon', 'CopyPromptButton'),
  });
  t.after(() => { detail.unmount(); panel.unmount(); useToastStore.getState().hideToast(); });
  const media = {
    id: candidateId, assetId, media_type: 'image', url: '/frame.png', originalUrl: '/full.png',
    thumbnail_url: '/thumb.webp', preview_url: '/preview.png', downloadUrl: '/download.png',
  };
  const buttons = (imageEditScenes, selected = media) => {
    tree = detail.render({ projectId, media: selected, imageEditScenes });
    const content = panel.render(findNode(tree, 'StoryboardMediaDetailPanel').props);
    const group = nodes(content).find(node => ['ImageEditTools', 'VideoEditTools'].includes(node.type?.name));
    return nodes(group.type()).filter(node => node.type?.name === 'EditTool').map(tool => tool.type(tool.props))
      .filter(Boolean).map(button => button.props);
  };
  const labels = items => items.map(item => item['aria-label']);
  const blocked = { available: false, reason: 'SCENE_CUSTOM_PROVIDER_UNSUPPORTED' };
  const custom = { available: true, resolvedSource: { providerKind: 'custom', providerName: '自定义卡乙', modelName: '扩图模型' } };
  const only = { [OUTPAINT_SCENE]: custom, 'image.inpaint': blocked };
  const mixed = { ...only, 'image.inpaint': { available: false, reason: 'SCENE_NOT_ENABLED' },
    [SMART_UPSCALE_SCENE]: { available: true, supportedSizes: ['4K'], resolvedSource: { providerKind: 'onelink', providerName: 'OneLinkAI' } } };
  const requests = mockFetch([]);
  assert.deepEqual(labels(buttons(undefined)), ['裁剪', '翻转']);
  assert.equal(findNode(tree, 'AsyncImagePreview').props.src, media.originalUrl);
  assert.deepEqual(labels(buttons({})), ['裁剪', '翻转']);
  const tools = buttons(only);
  assert.deepEqual(labels(tools), ['局部重绘', '消除笔', '扩图', '裁剪', '翻转']);
  tools[0].onClick();
  assert.equal(useToastStore.getState().toast.action.label, '切换 OneLinkAI');
  assert.equal(findNode(detail.render({ projectId, media, imageEditScenes: only }), 'LocalImageEditor'), undefined);
  const next = buttons(mixed);
  assert.deepEqual(labels(next), ['智能超清', '扩图', '裁剪', '翻转']);
  next[1].onClick();
  const editor = findNode(detail.render({ projectId, media, imageEditScenes: mixed }), 'LocalImageEditor').props;
  assert.equal(editor.mode, '扩图');
  assert.equal(editor.card.assetId, assetId);
  assert.equal(editor.card.imageUrl, media.originalUrl);
  assert.equal(editor.card.downloadUrl, media.downloadUrl);
  assert.equal(sceneSourceLabel(editor.imageEditScenes[OUTPAINT_SCENE]), '自定义卡乙 · 扩图模型');
  editor.onClose();
  const video = { id: candidateId, assetId, media_type: 'video', url: '/movie.mp4',
    originalUrl: '/movie.mp4', downloadUrl: '/expired', preview_video_url: '/preview.mp4' };
  const actions = buttons({}, video);
  assert.deepEqual(labels(actions), ['智能超清', '去字幕', '选帧', '剪辑']);
  const { resolveFrameOriginalUrl } = await import('../src/components/video-edit/FrameOriginalSource.js');
  const saved = [];
  const frameProps = { projectId, media: video, onSaveFrame: item => saved.push(item) };
  const context = findNode(detail.render(frameProps), 'VideoEditProvider');
  context.props.value('选帧');
  const frame = findNode(detail.render(frameProps), 'VideoFrameModal').props;
  assert.equal(resolveFrameOriginalUrl(frame), video.originalUrl);
  frame.onSaveFrame(0);
  assert.equal(saved[0].assetId, assetId);
  assert.equal(saved[0].downloadUrl, video.downloadUrl);
  assert.deepEqual(requests, []);
});

test('批量长说明在原有提示位截断并保留悬停全文，普通提示保持原样', async t => {
  const toast = await componentFixture('components/feedback/GlobalToast', 'GlobalToast', {
    useToastStore: select => select(useToastStore.getState()), createPortal: node => node, document: { body: {} },
  });
  t.after(() => { toast.unmount(); useToastStore.getState().hideToast(); });
  const message = '镜头 1：参考图不合规；镜头 2：' + '请更换参考图'.repeat(100);
  showGlobalToast(message, 'warning', { compact: true });
  const text = findNode(toast.render(), 'span');
  assert.equal(text.props.title, message);
  assert.match(text.props.className, /truncate/);
  assert.match(text.props.className, /pointer-events-auto/);
  showGlobalToast('保存成功', 'success');
  const normal = findNode(toast.render(), 'span');
  assert.equal(normal.props.title, undefined);
  assert.doesNotMatch(normal.props.className, /truncate/);
});

test('漫剧结构化任务的失败原因可读，未知、冲突和成功不会使用旧的失败原因', () => {
  const failed = { state: 'failed', errorCode: 'MODEL_OUTPUT_INVALID', errorMessage: '请精简本集剧情' };
  for (const action of ['script_confirm', 'script_resplit', 'episode_regenerate', 'script_blueprint_refresh',
    'episode_script_generate', 'subject_extract', 'subject_fields', 'storyboard_generate', 'storyboard_rework']) {
    assert.throws(() => dramaCompleted({ ...failed, action }, '生成'), { code: failed.errorCode, message: failed.errorMessage });
  }
  assert.throws(() => dramaCompleted({ ...failed, state: 'unknown' }, '生成'), { message: '生成结果待确认，请勿重复提交', taskTerminal: false });
  assert.throws(() => dramaCompleted({ ...failed, state: 'conflicted' }, '生成'), { message: '生成期间内容已变更，请刷新后检查' });
  assert.equal(dramaCompleted({ ...failed, state: 'succeeded' }, '生成').state, 'succeeded');
  assert.throws(() => dramaCompleted({ ...failed, errorCode: 'UNMAPPED', errorMessage: null }, '生成'), { message: '生成失败' });
});

test('指定目标的失败只允许首个失败项使用任务汇总，其他项不继承说明或错误码', () => {
  const first = { subjectId: 'first', status: 'failed' };
  const next = { subjectId: 'next', status: 'failed' };
  const result = { state: 'failed', errorCode: 'IMAGE_REJECTED', output: [
    { subjectId: 'ready', status: 'succeeded' }, first, next,
  ] };
  assert.throws(() => dramaCompleted(result, '生成', first.subjectId), {
    code: result.errorCode, message: '图片请求被服务商拒绝，请检查模型和参数',
  });
  for (const errorMessage of [null, '首项失败']) {
    assert.throws(() => dramaCompleted({ ...result, errorMessage }, '生成', next.subjectId), error => {
      assert.equal(error.code ?? null, null);
      assert.equal(error.message, '生成失败');
      assert.equal(error.result.errorCode, result.errorCode);
      return true;
    });
  }
  assert.throws(() => dramaCompleted({ ...result, output: [first, { ...next, errorCode: 'AUDIO_TEXT_INVALID' }] }, '生成', next.subjectId),
    { code: 'AUDIO_TEXT_INVALID', message: '配音文案无效，请检查内容和长度' });
});

test('主体候选的局部重绘和扩图优先显示公开原因，同名码和无说明回执使用场景提示', () => {
  const code = 'IMAGE_INPUT_INVALID';
  for (const operation of ['inpaint', 'outpaint', 'smart_upscale']) {
    for (const message of ['引用的图片重复，请移除重复图片', 'SAFETY_BLOCKED']) {
      assert.equal(subject.subjectCandidateEditMessage({ code, message }, operation), message);
    }
    const expected = operation === 'outpaint' ? '图片或扩图范围无效，请检查原图和画布范围' : '图片参数无效，请检查输入后重试';
    assert.equal(subject.subjectCandidateEditMessage({ code, message: code }, operation), expected);
    const result = { state: 'failed', errorMessage: '任务说明', output: [{ status: 'failed', errorMessage: '候选图说明' }] };
    assert.equal(subject.subjectCandidateEditMessage({ code, result }, operation), '候选图说明');
    assert.equal(subject.subjectCandidateEditMessage({ code, result: { ...result, output: null } }, operation), '任务说明');
    assert.equal(subject.subjectCandidateEditMessage({ code, message: `编辑失败（${code}）`, result: { state: 'failed' } }, operation), expected);
  }
  assert.equal(subject.subjectCandidateEditMessage({ code: 'UNMAPPED_EDIT_ERROR', message: 'UNMAPPED_EDIT_ERROR' }), '图片编辑失败，请检查图片和模型配置');
});

test('主体智能超清、蒙版和扩图沿各自场景提交并回显新候选', async () => {
  const selected = subjectRow();
  const original = { id: candidateId, subjectId, assetId, image_url: '/original.png', source: 'generated' };
  const result = { id: uuid(174), subjectId, assetId: uuid(175), source: 'edited', taskId };
  const resultUrl = 'https://fixture.invalid/edited';
  const generateOnly = imageCatalogItem('onelink:model:generate-only', { asyncOperations: ['generate'], allowedSizes: ['1K', '2K'] });
  const scenes = { 'image.inpaint': { available: true }, 'image.smart_upscale': { available: true, supportedSizes: ['4K'] },
    [OUTPAINT_SCENE]: { available: true } };
  const generateDirectory = { items: [generateOnly], defaults: [{ usage: 'image', modelRef: generateOnly.modelRef, effective: true }], scenes };
  const sceneDirectories = {
    inpaint: generateDirectory,
    erase: { items: [], defaults: [], scenes },
    upscale: generateDirectory,
    outpaint: { items: [], defaults: [], scenes },
  };
  let catalog = { models: [generateOnly], defaultModel: generateOnly, loading: false, error: null };
  let initial = true;
  const panel = await componentFixture('components/subject/EditSubjectPanel', 'EditSubjectPanel', {
    mapSubjectImageResponse,
    useMemo: compute => compute(), useAvailableModels: () => catalog,
    SMART_UPSCALE_OPERATION, isUnsupportedScene,
    firstFormatIssue, normalizeSubjectImageModels, buildSubjectGenerationParams, dramaDefaultChatModelError,
    resolveImageEditSelection, prepareImageEditCommand, subjectCandidateEditMessage: subject.subjectCandidateEditMessage,
    apiGetSubjectDetail: async (...args) => {
      if (!initial) return subject.apiGetSubjectDetail(...args);
      initial = false;
      return { ...selected, reference_images: [], candidates: { items: [original] } };
    },
    ...tags('Button', 'ConfirmDialog', 'ModelReadStatus', 'SubjectEditForm', 'SubjectGenerationAction', 'SubjectImageList', 'SubjectPanelHeader'),
  });
  const scope = {
    projectId, subject: selected, tab: 'char', tabLabel: '角色',
    submitTask: async (selection, command, readEditedCandidate) => {
      assert.deepEqual(selection, { type: 'subject-single', subjectId, tab: 'char' });
      assert.equal(command.action, 'edit');
      const accepted = await dispatchSubjectTask(projectId, command, requestId);
      assert.deepEqual(accepted.output[0].candidateIds, [result.id]);
      return readEditedCandidate(accepted.output[0]);
    },
  };
  const mask = new Blob([Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZlSAAAAAASUVORK5CYII=', 'base64')], { type: 'image/png' });
  const maskAssetId = uuid(176);
  const readyAsset = { assetId, status: 'ready', size: 1024 };
  const geometry = { left: 100, top: 100, right: 0, bottom: 0 };
  const cases = [
    [{ mode: 'inpaint', prompt: '补天空', mask }, '补天空', { maskAssetId }],
    [{ mode: 'erase', mask }, '移除蒙版区域内的内容，并自然补全背景', { maskAssetId }],
    [{ mode: 'upscale', target_resolution: '4K', sourceSize: { width: 1080, height: 1920 } },
      '提高清晰度并保留原图细节', { size: '4K', aspect_ratio: '9:16' }],
    [{ mode: 'outpaint', sourceSize: { width: 400, height: 200 }, expandOptions: {
      left_expansion_ratio: 0.25, right_expansion_ratio: 0, up_expansion_ratio: 0.5, down_expansion_ratio: 0,
    } }, OUTPAINT_DEFAULT_PROMPT, { geometry }],
  ];
  try {
    panel.render(scope);
    await flush();
    let revision = selected.revision;
    for (const [options, instruction, parameters] of cases) {
      const selectedDirectory = sceneDirectories[options.mode];
      catalog = { ...catalog, models: selectedDirectory.items, defaultModel: selectedDirectory.items[0] ?? null, scenes: selectedDirectory.scenes };
      const uploads = options.mask ? [
        { assetId: maskAssetId, uploadUrl: 'https://fixture.invalid/mask', uploadHeaders: {} },
        () => new Response(null), { assetId: maskAssetId, status: 'ready' },
      ] : [];
      const calls = mockFetch([selectedDirectory, readyAsset, ...uploads,
        () => asJson(task('subject_edit', 'succeeded', { output: [{ subjectId, status: 'succeeded', candidateIds: [result.id] }] }), 202),
        subjectRow({ revision: revision + 1, references: [] }),
        { revision: revision + 1, items: [original, result] },
        { assets: [{ assetId, available: true, originalUrl: 'https://fixture.invalid/original' },
          { assetId: result.assetId, available: true, originalUrl: resultUrl }], materials: [] },
      ]);
      const list = findNode(panel.render(scope), 'SubjectImageList').props;
      assert.equal(list.imageEditScenes, selectedDirectory.scenes);
      const image = await list.onModelEdit(list.generatedImages.find(item => item.id === candidateId), options);
      assert.equal(image.id, result.id);
      assert.equal(image.originalUrl, resultUrl);
      checkCall(calls[0], '/api/v1/providers/models?category=image', 'GET');
      checkCall(calls[1], '/api/v1/assets/' + assetId, 'GET');
      checkCall(calls[2 + uploads.length], subjectPath + '/candidate-edits', 'POST', {
        requestId, baseRevision: revision, candidateId, mode: 'model', instruction,
        ...(options.mode === 'outpaint' && { operation: 'outpaint' }),
        ...(options.mode === 'upscale' && { operation: 'smart_upscale' }), parameters,
      });
      if (options.mask) {
        checkCall(calls[2], '/api/v1/assets/uploads', 'POST', { filename: 'image-mask.png', contentType: 'image/png', size: mask.size });
        assert.equal(calls[3].options.credentials, 'omit');
      }
      assert.equal(calls.length, 6 + uploads.length);
      checkCall(calls[3 + uploads.length], subjectPath, 'GET');
      checkCall(calls[4 + uploads.length], subjectPath + '/candidates', 'GET');
      revision++;
    }
    const conflicts = mockFetch([generateDirectory, readyAsset,
      () => asJson({ error: { code: 'REVISION_CONFLICT', message: 'REVISION_CONFLICT', requestId } }, 409),
    ]);
    const active = findNode(panel.render(scope), 'SubjectImageList').props;
    await assert.rejects(active.onModelEdit(active.generatedImages.find(item => item.id === candidateId), { mode: 'upscale', target_resolution: '4K' }), {
      status: 409, code: 'REVISION_CONFLICT', message: '主体已变更，请重新读取后再编辑',
    });
    assert.equal(conflicts.length, 3);
    const sceneRace = mockFetch([sceneDirectories.outpaint, readyAsset,
      () => asJson({ error: { code: 'SCENE_MODEL_UNAVAILABLE', message: 'SCENE_MODEL_UNAVAILABLE', requestId } }, 409),
    ]);
    await assert.rejects(active.onModelEdit(active.generatedImages.find(item => item.id === candidateId),
      { mode: 'outpaint', geometry }), { code: 'SCENE_MODEL_UNAVAILABLE', message: '扩图场景暂无可用模型' });
    assert.equal(sceneRace.length, 3);
    const unsupported = 'SCENE_CUSTOM_PROVIDER_UNSUPPORTED';
    const blockedScene = mockFetch([{ ...generateDirectory, scenes: { 'image.inpaint': { available: false, reason: unsupported } } }]);
    const originalImage = active.generatedImages.find(item => item.id === candidateId);
    await assert.rejects(active.onModelEdit(originalImage, { mode: 'erase', mask }), {
      code: unsupported, message: '当前服务商模型不支持此功能，请切换 OneLinkAI 试试',
    });
    assert.equal(blockedScene.length, 1);
    checkCall(blockedScene[0], '/api/v1/providers/models?category=image', 'GET');
    for (const [message, expected] of [
      [unsupported, '当前服务商模型不支持此功能，请切换 OneLinkAI 试试'],
      ['server admission rejected', 'server admission rejected'],
    ]) {
      const customRace = mockFetch([sceneDirectories.outpaint, readyAsset,
        () => asJson({ error: { code: unsupported, message, requestId } }, 409),
      ]);
      await assert.rejects(active.onModelEdit(originalImage, { mode: 'outpaint', geometry }), {
        status: 409, code: unsupported, message: expected,
      });
      assert.equal(customRace.length, 3);
    }
    const calls = mockFetch([]);
    for (const gate of ['archived', 'isGenerating', 'taskUnresolved']) {
      const blocked = findNode(panel.render({ ...scope, [gate]: true }), 'SubjectImageList').props;
      assert.equal(blocked.editingDisabled, true);
      assert.throws(() => blocked.onModelEdit(blocked.generatedImages[0], { mode: 'outpaint' }), /暂不能编辑/);
      assert.throws(() => blocked.onGeometryEdit(candidateId, new File(['crop'], 'crop.png')), /暂不能编辑/);
    }
    assert.equal(calls.length, 0);
  } finally { panel.unmount(); }
});

test('主体候选编辑只用原回执恢复，待确认与失败显示可读状态', async () => {
  const owned = subjectTaskRecord();
  const selection = { type: 'subject-single', subjectId: owned.subjectId, tab: 'char' };
  const command = { action: 'edit', subjectId: owned.subjectId, input: {
    baseRevision: 3, candidateId, mode: 'model', instruction: '自然延展',
    operation: 'outpaint', parameters: { geometry: { left: 12, top: 0, right: 0, bottom: 0 } },
  } };
  const editedCandidateId = uuid(177);
  const taskPath = `/api/v1/drama-projects/${owned.projectId}/tasks/${previousSubjectTaskId}`;
  const editPath = `/api/v1/drama-subjects/${owned.subjectId}/candidate-edits`;
  const options = {
    apiEditSubjectCandidate: subject.apiEditSubjectCandidate, apiGetScriptTask: subject.apiGetScriptTask,
    subjectCandidateEditMessage: subject.subjectCandidateEditMessage,
    followDramaWork: (first, read, pollOptions) => followDramaWork(first, read, { ...pollOptions, interval: 0 }),
  };
  const receipt = (requestId, state, errorCode = null) => task('subject_edit', state, {
    id: previousSubjectTaskId, projectId: owned.projectId, itemId: owned.subjectId, requestId,
    output: [{ subjectId: owned.subjectId, status: state, errorCode,
      candidateIds: state === 'succeeded' ? [editedCandidateId] : [] }],
  });
  const accept = call => asJson(receipt(requestBody(call).requestId, 'pending'), 202);

  const completed = await subjectTaskHarness([], options);
  let calls = mockFetch([accept, () => asJson(receipt(requestBody(calls[0]).requestId, 'succeeded'), 200)]);
  let readbacks = 0;
  try {
    const view = await completed.view().submit(selection, command, async output => {
      readbacks++;
      assert.deepEqual(output.candidateIds, [editedCandidateId]);
      assert.equal([...completed.rows.values()][0].taskId, previousSubjectTaskId);
      return { id: editedCandidateId, originalUrl: 'https://fixture.invalid/result' };
    });
    assert.equal(view.originalUrl, 'https://fixture.invalid/result');
    assert.equal(readbacks, 1);
    assert.equal(completed.refreshes.length, 0);
    assert.equal(completed.rows.size, 0);
    assert.deepEqual(calls.map(call => call.url), [editPath, taskPath]);
  } finally { completed.unmount(); }

  const readback = await subjectTaskHarness([], options);
  calls = mockFetch([accept, () => asJson(receipt(requestBody(calls[0]).requestId, 'succeeded'), 200)]);
  try {
    await assert.rejects(readback.view().submit(selection, command, () => { throw new Error('候选回读暂不可用'); }), /候选回读暂不可用/);
    assert.equal([...readback.rows.values()][0].taskId, previousSubjectTaskId);
    assert.equal(readback.view().outcomes[owned.subjectId].needsCheck, true);
    assert.equal(readback.refreshes.length, 0);
    assert.deepEqual(calls.map(call => call.url), [editPath, taskPath]);
  } finally { readback.unmount(); }

  const interrupted = await subjectTaskHarness([], options);
  calls = mockFetch([accept, () => asJson(receipt(requestBody(calls[0]).requestId, 'unknown', 'IMAGE_SUBMISSION_UNKNOWN'), 200),
    () => asJson(receipt(requestBody(calls[0]).requestId, 'succeeded'), 200)]);
  try {
    await assert.rejects(interrupted.view().submit(selection, command, () => assert.fail('待确认任务没有编辑图')), {
      code: 'IMAGE_SUBMISSION_UNKNOWN', state: 'unknown', message: '图片编辑结果待确认，请查询原任务',
    });
    assert.equal(interrupted.view().outcomes[owned.subjectId].errorMessage, '图片编辑结果待确认，请查询原任务');
    assert.equal([...interrupted.rows.values()][0].taskId, previousSubjectTaskId);
    await interrupted.view().recheck(owned.subjectId);
    assert.deepEqual(calls.map(call => call.url), [editPath, taskPath, taskPath]);
    assert.equal(interrupted.rows.size, 0);
    assert.equal(interrupted.refreshes.length, 1);
  } finally { interrupted.unmount(); }

  const missing = await subjectTaskHarness([], options);
  calls = mockFetch([() => { throw new TypeError('模拟受理回包丢失'); }]);
  try {
    await assert.rejects(missing.view().submit(selection, command, () => assert.fail('无回执不能回读候选')));
    const [original] = missing.rows.values();
    assert.equal(original.taskId, requestBody(calls[0]).requestId);
    assert.equal(original.submissionUnknown, true);
    assert.deepEqual(original.command, command);
    await missing.view().recheck(owned.subjectId);
    assert.equal(calls.length, 1);
    assert.equal(missing.view().outcomes[owned.subjectId].needsCheck, true);
    assert.equal(missing.rows.size, 1);
  } finally { missing.unmount(); }

  const unsupported = await subjectTaskHarness([], options);
  calls = mockFetch([accept,
    () => asJson(receipt(requestBody(calls[0]).requestId, 'failed', 'IMAGE_OPERATION_UNSUPPORTED'), 200)]);
  try {
    await assert.rejects(unsupported.view().submit(selection, command, () => assert.fail('不支持时没有编辑图')), {
      code: 'IMAGE_OPERATION_UNSUPPORTED', state: 'failed', message: '扩图场景不支持当前图片参数',
    });
    const outcomes = unsupported.view().outcomes;
    assert.equal(outcomes[owned.subjectId].errorCode, 'IMAGE_OPERATION_UNSUPPORTED');
    assert.equal(unsupported.rows.size, 0);
    const page = await componentFixture('pages/SubjectPage', 'SubjectPage', {
      useMemo: compute => compute(), useAvailableModels: () => ({ models: [], defaultModel: null }),
      useDramaSubjectTasks: () => ({ active: {}, outcomes }), normalizeSubjectImageModels,
      ...tags('SubjectWorkspace', 'SubjectEmptyIcons'),
    });
    try {
      const result = findNode(page.render({ projectId: owned.projectId, ownerId, chars: [subjectRow({ id: owned.subjectId })] }), 'li');
      assert.match(JSON.stringify(result), /扩图场景不支持当前图片参数/);
      assert.doesNotMatch(JSON.stringify(result), /IMAGE_OPERATION_UNSUPPORTED/);
    } finally { page.unmount(); }
  } finally { unsupported.unmount(); }
});

test('编辑裁剪候选沿私有直传，认证图片仅绑定本人 active 图片身份，解绑不读素材', async () => {
  const materialId = uuid(52), groupId = uuid(53);
  const material = { materialId, groupId, sourceAssetId: null, assetType: 'image', state: 'active', name: '认证图片',
    revision: 1, lastSyncedAt: null, errorCode: null, pollAfterMs: 0 };
  const calls = mockFetch([
    { assetId, uploadUrl: 'https://fixture.invalid/crop', uploadHeaders: {} }, () => new Response(null, { status: 200 }),
    { assetId, status: 'ready' }, { id: uuid(54), subjectId, assetId, revision: 4, source: 'edited', displayPrompt: null },
    material, subjectRow({ materialId, revision: 5 }), subjectRow({ materialId: null, revision: 6 }),
    { ...material, assetType: 'video' },
  ]);
  const edited = await subject.apiEditSubjectCandidate(projectId, subjectId, {
    requestId, baseRevision: 3, candidateId, mode: 'uploaded', file: new File(['new'], 'crop.png', { type: 'image/png' }),
  });
  assert.equal(edited.displayPrompt, null);
  await materials.apiBindSubjectFinalAsset(projectId, subjectId, { baseRevision: 4, materialId });
  await materials.apiBindSubjectFinalAsset(projectId, subjectId, { baseRevision: 5, materialId: null });
  await assert.rejects(materials.apiBindSubjectFinalAsset(projectId, subjectId, { baseRevision: 6, materialId }), /已审核通过的图片/);
  checkCall(calls[3], `${subjectPath}/candidate-edits`, 'POST', { requestId, baseRevision: 3, candidateId, assetId, mode: 'uploaded' });
  checkCall(calls[5], subjectPath, 'PATCH', { baseRevision: 4, materialId });
  checkCall(calls[6], subjectPath, 'PATCH', { baseRevision: 5, materialId: null });
  assert.equal(calls.length, 8);
});

const certificationRole = subjectRow({ primaryCandidateId: candidateId, primaryAssetId: assetId });
const certificationGroup = {
  groupId: uuid(401), type: 'aigc', name: '认证组', state: 'ready', authStatus: 'not_applicable',
  revision: 1, materialCount: 0, coverMaterials: [], lastSyncedAt: null, lastSyncStatus: null, lastSyncErrorCode: null,
};
const certifiedMaterial = {
  materialId: uuid(402), groupId: certificationGroup.groupId, sourceAssetId: assetId, assetType: 'image',
  name: '角色主图', state: 'active', revision: 2, lastSyncedAt: null, errorCode: null, pollAfterMs: 0,
};
const certificationReceipt = {
  material: { ...certifiedMaterial, state: 'processing', revision: 1 },
  operation: { operationId: uuid(403), kind: 'register_material', resultLocalId: certifiedMaterial.materialId,
    state: 'succeeded', errorCode: null, pollAfterMs: 0 },
};
const certificationGroups = { items: [certificationGroup], nextCursor: null };
const certificationGroupsPath = '/api/v1/materials/groups';
const certificationCreatePath = `${certificationGroupsPath}/${certificationGroup.groupId}/materials`;
const certificationItemPath = `/api/v1/materials/items/${certifiedMaterial.materialId}`;
const certificationReviewPath = `${certificationItemPath}/refresh`;

async function roleCertificationPage(t, role = certificationRole) {
  const notices = [];
  const fixture = await componentFixture('pages/SubjectPage', 'SubjectPage', {
    useMemo: compute => compute(), useAvailableModels: () => ({ models: [], defaultModel: null }),
    useDramaSubjectTasks: () => ({ active: {}, outcomes: {} }), normalizeSubjectImageModels, normalizeSubjects,
    dramaId, dramaRevision, getAuthRequestSignal: request.getAuthRequestSignal, getAuthSessionGeneration: request.getAuthSessionGeneration,
    apiUpdateSubject: subject.apiUpdateSubject, ...materials, resolvePublicErrorMessage, materialFailureMessage,
    showGlobalToast: (...notice) => notices.push(notice), ...tags('SubjectWorkspace', 'SubjectEmptyIcons', 'ConfirmDialog'),
  });
  t.after(() => fixture.unmount());
  const props = { projectId, ownerId, chars: [role], onCharsChange(update) { props.chars = update(props.chars); } };
  const view = () => fixture.render(props);
  view().props.onEnterSeedanceCertification();
  view();
  await flush();
  return { props, view, notices };
}

test('角色卡直接选组登记定稿，审核中保持状态并用最新修订绑定，刷新后可解绑', async t => {
  const registering = deferred(), registered = deferred();
  const reading = deferred(), reviewed = deferred();
  const materialId = certifiedMaterial.materialId;
  const bound = { ...certificationRole, revision: 9, materialId };
  const calls = mockFetch([certificationGroups, () => {
    registering.resolve();
    return registered.promise;
  }, () => {
    reading.resolve();
    return reviewed.promise;
  }, bound, certifiedMaterial]);
  const page = await roleCertificationPage(t);
  let workspace = page.view();
  const group = workspace.props.gridProps.certificationGroups[0];
  const pending = workspace.props.gridProps.onCertificationClick(certificationRole, group);
  workspace = page.view();
  assert.equal(workspace.props.gridProps.certificationBySubject[subjectId], 'pending');
  assert.equal(findNode(workspace, 'ConfirmDialog'), undefined);
  assert.equal(await workspace.props.gridProps.onCertificationClick(certificationRole, group), false);
  await registering.promise;
  assert.equal(calls.length, 2);
  registered.resolve(asJson(certificationReceipt, 201));
  await reading.promise;

  page.props.chars = [{ ...certificationRole, revision: 8 }];
  page.view();
  await flush();
  assert.equal(page.view().props.gridProps.certificationBySubject[subjectId], 'pending');
  reviewed.resolve(asJson(certifiedMaterial, 200));
  assert.equal(await pending, true);
  assert.equal(page.props.chars[0].materialId, materialId);
  assert.equal(page.props.chars[0].primaryAssetId, assetId);
  assert.equal(page.view().props.gridProps.certificationBySubject[subjectId], 'approved');
  assert.deepEqual(page.notices, [['认证素材已绑定', 'success']]);
  checkCall(calls[0], certificationGroupsPath, 'GET');
  const { requestId: writeId } = requestBody(calls[1]);
  assert.equal(dramaId(writeId), writeId);
  checkCall(calls[1], certificationCreatePath, 'POST', { requestId: writeId, assetId });
  checkCall(calls[2], certificationReviewPath, 'POST', {});
  checkCall(calls[3], subjectPath, 'PATCH', { baseRevision: 8, materialId });
  await flush();
  checkCall(calls[4], certificationItemPath, 'GET');
  assert.equal(calls.length, 5);

  const restore = mockFetch([certificationGroups, certifiedMaterial, { ...bound, materialId: null, revision: 10 }]);
  const restored = await roleCertificationPage(t, bound);
  workspace = restored.view();
  assert.equal(workspace.props.gridProps.certificationBySubject[subjectId], 'approved');
  await workspace.props.gridProps.onCertificationClick(bound, null);
  const unlink = findNode(restored.view(), 'ConfirmDialog');
  assert.equal(unlink.props.title, '解绑认证素材？');
  assert.equal(restore.length, 2);
  await unlink.props.onConfirm();
  assert.equal(restored.props.chars[0].materialId, null);
  assert.equal(restored.view().props.gridProps.certificationBySubject[subjectId], 'unverified');
  checkCall(restore[0], certificationGroupsPath, 'GET');
  checkCall(restore[1], certificationItemPath, 'GET');
  checkCall(restore[2], subjectPath, 'PATCH', { baseRevision: 9, materialId: null });
  assert.equal(restore.length, 3);
});

test('角色认证缺定稿资产或当前修订时直接反馈，零写入与补读', async t => {
  const calls = mockFetch([certificationGroups]);
  const page = await roleCertificationPage(t, { ...certificationRole, primaryAssetId: null });
  const click = () => {
    const grid = page.view().props.gridProps;
    return grid.onCertificationClick(certificationRole, grid.certificationGroups[0]);
  };
  assert.equal(await click(), false);
  page.props.chars = [{ ...certificationRole, revision: undefined }];
  assert.equal(await click(), false);
  assert.deepEqual(page.notices, [
    ['请先为角色设置定稿主图', 'warning'], ['缺少当前角色的修订，请刷新后重试', 'error'],
  ]);
  assert.equal(calls.length, 1);
  checkCall(calls[0], certificationGroupsPath, 'GET');
});

test('角色认证同步 400 和 409 采用公开说明并紧凑显示，未知提交不展示旧失败', async t => {
  for (const [status, code, message, expected] of [
    [400, 'BODY_INVALID', '请使用清晰的正脸照', '请使用清晰的正脸照'],
    [409, 'MATERIAL_BUSY', '同名素材正在处理中', '同名素材正在处理中'],
    [409, 'MATERIAL_BUSY', 'MATERIAL_BUSY', '素材正在处理中，请稍后再试'],
    [503, 'MATERIAL_UNAVAILABLE', '旧的失败原因', '认证结果待确认，请在素材库核对原素材'],
  ]) {
    const calls = mockFetch([certificationGroups, () => asJson({ error: { code, message, requestId } }, status)]);
    const page = await roleCertificationPage(t);
    const grid = page.view().props.gridProps;
    assert.equal(await grid.onCertificationClick(certificationRole, grid.certificationGroups[0]), false);
    assert.deepEqual(page.notices, [status === 503 ? [expected, 'warning'] : [expected, 'error', { compact: true }]]);
    assert.equal(calls.length, 2);
  }
});

test('角色认证失败、状态待核对或绑定冲突时反馈中文，停止当前操作', async t => {
  for (const [state, message, tone, errorMessage = null, errorCode = 'INTERNAL_REVIEW_CODE'] of [
    ['rejected', '请更换清晰的正脸图', 'error', '请更换清晰的正脸图'],
    ['rejected', '素材审核未通过，请更换清晰合规素材', 'error'],
    ['failed', '素材处理失败，请重新上传', 'error'],
    ['failed', 'OneLinkAI 请求过于频繁，请稍后重试', 'error', null, 'UPSTREAM_RATE_LIMITED'],
    ['deleted', '角色认证失败，请检查原素材', 'error'],
    ['unknown', '认证结果待确认，请在素材库核对原素材', 'warning', '旧说明'],
    ['read_error', '认证结果待确认，请在素材库核对原素材', 'warning'],
    ['active', '角色已变更，请重新读取后再绑定', 'error'],
    ['active', '请刷新角色后再绑定', 'error', '请刷新角色后再绑定'],
  ]) {
    const observed = state === 'read_error' ? () => asJson({
      error: { code: 'INTERNAL_REVIEW_ERROR', message: '私有通道', requestId },
    }, 503) : { ...certifiedMaterial, state, errorCode, errorMessage };
    const conflict = () => asJson({ error: { code: 'REVISION_CONFLICT', message: errorMessage ?? 'REVISION_CONFLICT', requestId } }, 409);
    const calls = mockFetch([certificationGroups, certificationReceipt, observed, ...(state === 'active' ? [conflict] : [])]);
    const page = await roleCertificationPage(t);
    const grid = page.view().props.gridProps;
    assert.equal(await grid.onCertificationClick(certificationRole, grid.certificationGroups[0]), false);
    assert.equal(page.view().props.gridProps.certificationBySubject[subjectId], 'failed');
    assert.deepEqual(page.notices, [tone === 'error' ? [message, tone, { compact: true }] : [message, tone]]);
    assert.equal(calls.length, state === 'active' ? 4 : 3);
    checkCall(calls[2], certificationReviewPath, 'POST', {});
    if (state === 'active') checkCall(calls[3], subjectPath, 'PATCH', { baseRevision: 3, materialId: certifiedMaterial.materialId });
  }
});

test('审核期间换定稿或切项目，旧审核结果不能绑定新定稿或项目', async t => {
  for (const scopeChange of ['asset', 'project']) {
    const reading = deferred(), reviewed = deferred();
    const calls = mockFetch([certificationGroups, certificationReceipt, () => {
      reading.resolve();
      return reviewed.promise;
    }, ...(scopeChange === 'project' ? [certificationGroups] : [])]);
    const page = await roleCertificationPage(t);
    const grid = page.view().props.gridProps;
    const pending = grid.onCertificationClick(certificationRole, grid.certificationGroups[0]);
    await reading.promise;
    if (scopeChange === 'asset') page.props.chars = [{ ...certificationRole, primaryCandidateId: uuid(404), primaryAssetId: uuid(405), revision: 4 }];
    else { page.props.projectId = uuid(406); page.props.chars = []; }
    page.view();
    assert.equal(calls[2].options.signal.aborted, scopeChange === 'project');
    reviewed.resolve(asJson(certifiedMaterial, 200));
    assert.equal(await pending, false);
    assert.deepEqual(page.notices, scopeChange === 'asset' ? [['认证期间角色定稿主图已变更，请核对原素材', 'warning']] : []);
    assert.equal(calls.length, scopeChange === 'project' ? 4 : 3);
    assert.equal(calls.some(call => call.options.method === 'PATCH'), false);
  }
});

test('认证绑定的迟到回包保留已经读到的新定稿和修订', async t => {
  const binding = deferred(), returned = deferred();
  const calls = mockFetch([certificationGroups, certificationReceipt, certifiedMaterial, () => {
    binding.resolve();
    return returned.promise;
  }]);
  const page = await roleCertificationPage(t);
  const grid = page.view().props.gridProps;
  const pending = grid.onCertificationClick(certificationRole, grid.certificationGroups[0]);
  await binding.promise;
  const updated = { ...certificationRole, revision: 5, primaryCandidateId: uuid(404), primaryAssetId: uuid(405) };
  page.props.chars = [updated];
  page.view();
  returned.resolve(asJson({ ...certificationRole, revision: 4, materialId: certifiedMaterial.materialId }, 200));
  assert.equal(await pending, false);
  assert.deepEqual(page.props.chars, [updated]);
  assert.deepEqual(page.notices, [['认证绑定结果待确认，请刷新项目后核对', 'warning']]);
  checkCall(calls[3], subjectPath, 'PATCH', { baseRevision: 3, materialId: certifiedMaterial.materialId });
  assert.equal(calls.length, 4);
});

test('首次绑定竞争时，即使读到空会话也先确认复用会话的本轮模型', async () => {
  const events = [];
  const hook = await createDialogueHook({
    apiGetScriptWorkspace: async () => workspace({ conversationId: null }),
    apiGetOrCreateScriptDialogue: async (_, input) => {
      events.push(['dialogue returned existing', input.modelRef]);
      return { conversationId, purpose: 'drama-script' };
    },
    apiSetConversationModel: async (id, input) => {
      events.push(['model', id, input.modelRef]);
      return { modelRef: input.modelRef };
    },
    apiSendConversationMessage: async (id, input) => {
      events.push(['message', id, input.text]);
      return turn('completed', input.requestId);
    },
  });
  try {
    assert.equal(await hook.render(projectId, ownerId).send('使用乙的模型', modelRef), true);
    assert.deepEqual(events, [
      ['dialogue returned existing', modelRef], ['model', conversationId, modelRef], ['message', conversationId, '【目标集数：自动；单集时长：自动】\n使用乙的模型'],
    ]);
  } finally { hook.unmount(); }
});

test('定稿预览过期或不可签发时，概况卡片仍与 overview 的定稿数一致', () => {
  const source = readFileSync(new URL('../src/pages/GlobalSettings.jsx', import.meta.url), 'utf8');
  const start = source.indexOf('  const finalizedCount =');
  const end = source.indexOf('  const emptyIcon =', start);
  const renderCounts = new Function('counts', 'subjects', source.slice(start, end) + '; return [finalizedCount, total];');
  assert.deepEqual(renderCounts(overview.subjects.character, [subjectRow({ imageUrl: null })]), [1, 1]);
});

test('对话前置上下文 503 保留原输入并可用原 requestId 再试，不去查询未受理轮次', async () => {
  const sent = [];
  const handler = {
    apiSendConversationMessage: async (_id, input) => {
      sent.push({ requestId: input.requestId, text: input.text });
      if (sent.length === 1) throw Object.assign(new Error('项目上下文不可用'), {
        status: 503, code: 'CONVERSATION_CONTEXT_UNAVAILABLE',
      });
      return turn('completed', input.requestId);
    },
    apiGetConversationRequest: async () => assert.fail('未受理轮次不能查询回执'),
  };
  const first = await createDialogueHook(handler);
  const next = await createDialogueHook(handler);
  const selection = { episodeCount: 3, episodeDuration: 65 };
  try {
    assert.equal(await first.render(projectId, ownerId).send('原用户输入', modelRef, selection), false);
    assert.deepEqual(first.render(projectId, ownerId).retryInput, { text: '原用户输入', ...selection });
    first.unmount();
    await next.render(projectId, ownerId).restore(conversationId, new AbortController().signal);
    const retry = next.render(projectId, ownerId).retryInput;
    assert.deepEqual(retry, { text: '原用户输入', ...selection });
    assert.equal(await next.render(projectId, ownerId).send(retry.text, modelRef, retry), true);
    assert.deepEqual(sent[0], sent[1]);
    assert.equal(sent[1].text, '【目标集数：3集；单集时长：65秒】\n原用户输入');
    assert.equal(next.render(projectId, ownerId).retryInput, null);
  } finally { first.unmount(); next.unmount(); }
});

test('GlobalSettings 三个 Tab 依 V2.0 顺序切换，团队管理为静态内容，原项目字段按版本保存', async () => {
  const settings = await componentFixture('pages/GlobalSettings', 'GlobalSettings', {
    lazy: () => 'ScriptPage', ...tags('Suspense', 'Tabs', 'TextField', 'OptionTabs', 'ScriptProgress', 'CharIcon', 'SceneIcon', 'PropIcon'),
    NEW_VISUAL_STYLE_GROUPS: [], VISUAL_STYLE_LIST: [], apiGetVisualStyles: style.apiGetVisualStyles,
  });
  const calls = mockFetch([{ items: [{ id: styleId, name: '淡彩剪纸', profile: '纸感', revision: 1 }] }, projectRow({ revision: 9 })]);
  const backs = [];
  const props = { ownerId, projectId, projectName: '原名', projectStyle: `custom:${styleId}`, projectRevision: 8,
    projectOverview: overview, episodes: overview.episodes, onBack: () => backs.push('返回'),
    onProjectUpdate: (changes, baseRevision) => project.apiUpdateProject(projectId, { ...changes, baseRevision }) };
  const render = () => settings.render(props);
  const tab = () => findNode(render(), 'Tabs');
  try {
    assert.deepEqual(tab().props.options, [{ value: 'overview', label: '资产概况' },
      { value: 'info', label: '项目信息' }, { value: 'team', label: '团队管理' }]);
    assert.equal(tab().props.variant, 'underline-ghost');
    assert.equal(tab().props.gap, '24px');
    assert.equal(tab().props.value, 'overview');
    assert.deepEqual(findNode(render(), 'ScriptProgress').props.episodes, overview.episodes);
    assert.deepEqual(nodes(render()).filter(node => node.type?.name === 'SubjectOverviewCard').map(node => node.props.label), ['角色', '场景', '道具']);

    tab().props.onChange('team');
    const hint = findNode(render(), 'span', '团队管理功能即将上线');
    assert.equal(hint.props.style.color, '#FFFFFF33');
    assert.equal(findNode(render(), 'ScriptProgress'), undefined);
    assert.equal(findNode(render(), 'TextField'), undefined);
    await flush();
    assert.equal(calls.length, 0);

    tab().props.onChange('info');
    render();
    await flush();
    const info = render();
    checkCall(calls[0], '/api/v1/visual-styles', 'GET');
    assert.ok(findNode(info, 'span', '淡彩剪纸'));
    const name = nodes(info).find(node => node.type === 'TextField' && node.props.placeholder === '输入项目名称');
    const [ratio, mode] = nodes(info).filter(node => node.type === 'OptionTabs');
    assert.deepEqual(ratio.props.options.map(item => item.value), ['16:9', '9:16']);
    assert.deepEqual(mode.props.options.map(item => item.value), ['dialogue', 'narration']);
    ratio.props.onChange('9:16');
    mode.props.onChange('narration');
    name.props.onChange({ target: { value: '新名称' } });
    const back = nodes(render()).find(node => node.type === 'svg' && node.props.onClick);
    await back.props.onClick();
    checkCall(calls[1], base, 'PATCH', { baseRevision: 8, name: '新名称' });
    assert.deepEqual(backs, ['返回']);
    assert.equal(calls.length, 2);
  } finally { settings.unmount(); }
});

test('复制丢失 202 与刷新均恢复原项目、原载荷和原 operationId，只展示确认完成的副本', async () => {
  const targetId = uuid(57);
  const accepted = { id: opId, projectId: targetId, state: 'pending', errorCode: null };
  const readStarted = deferred();
  const oldRead = deferred();
  const completed = deferred();
  const copied = [];
  const observations = [];
  const localCopyStore = storage();
  const calls = mockFetch([
    () => { throw new TypeError('代理断开，受理回包丢失'); },
    () => asJson(accepted, 202),
    () => { readStarted.resolve(); return oldRead.promise; },
    { ...accepted, state: 'succeeded' },
    projectRow({ id: targetId }),
  ]);
  const newView = () => hookFixture('../../src/hooks/useDramaProjectCopy.js', 'useDramaProjectCopy', {
    localStorage: localCopyStore, dramaId, dramaRevision, apiCopyProject: project.apiCopyProject,
    followProjectCopy: (operation, options) => project.followProjectCopy(operation, { ...options, interval: 0 }),
    getAuthSessionGeneration: () => 3,
  });
  const args = { ownerId, ready: true, onCopied: value => { copied.push(value); completed.resolve(); },
    notify: (...values) => observations.push(values) };
  const first = await newView();
  const second = await newView();
  const third = await newView();
  try {
    await first.render(args)(projectRow());
    assert.deepEqual(copied, []);
    first.unmount();
    second.render(args);
    await readStarted.promise;
    await second.render(args)(projectRow({ revision: 4 }));
    assert.equal(calls.length, 3);
    assert.match(observations.at(-1)[0], /原项目复制/);
    second.unmount();
    third.render(args);
    await completed.promise;
    oldRead.resolve(asJson({ ...accepted, state: 'succeeded' }));
    await flush();
    assert.deepEqual(copied.map(value => value.id), [targetId]);
    assert.equal(calls.filter(call => call.options.method === 'POST').length, 2);
    const firstBody = requestBody(calls[0]);
    assert.equal(firstBody.baseRevision, 1);
    checkCall(calls[1], base + '/copies', 'POST', firstBody);
    checkCall(calls[2], '/api/v1/drama-operations/' + opId, 'GET');
    checkCall(calls[3], '/api/v1/drama-operations/' + opId, 'GET');
    checkCall(calls[4], '/api/v1/drama-projects/' + targetId, 'GET');
    assert.equal(localCopyStore.getItem('miioo:drama-project-copies:' + ownerId), '[]');
  } finally { first.unmount(); second.unmount(); third.unmount(); }
});

test('主体批量界面从 55 项中提交改选后的 54 项，按模型能力发送尺寸和异步标志', async () => {
  const raw = readFileSync(new URL('../src/components/BatchGenerateModal.jsx', import.meta.url), 'utf8');
  const { code } = await transformWithOxc(raw.replace(/^import .*\n/gm, '').replace('export default function', 'function'),
    'BatchGenerateModal.jsx', { jsx: { runtime: 'classic' } });
  const slots = [];
  let index = 0;
  const env = {
    React: { createElement: (type, props, ...children) => ({ type, props, children }), Fragment: 'fragment' },
    useState: initial => {
      const slot = index++;
      if (!(slot in slots)) slots[slot] = initial;
      return [slots[slot], value => { slots[slot] = typeof value === 'function' ? value(slots[slot]) : value; }];
    },
    useEffect() {},
    Checkbox: 'Checkbox', Select: 'Select', ModelReadStatus: 'ModelReadStatus',
  };
  const component = new Function(...Object.keys(env), code + '\nreturn BatchGenerateModal;')(...Object.values(env));
  const subjects = Array.from({ length: 55 }, (_, i) => ({ id: uuid(100 + i), name: '道具' + i, primaryCandidateId: null }));
  const [activeModel, asyncModel] = normalizeSubjectImageModels([
    imageCatalogItem(modelRef, { name: '可手选图片模型', allowedSizes: ['1024x1024'], defaultSize: '1024x1024' }),
    imageCatalogItem('onelink:model:batch-fixture', { asyncOperations: ['generate'] }),
  ]);
  const calls = mockFetch([task('subject_image'), task('subject_image')]);
  const render = () => {
    index = 0;
    return component({
      activeTab: 'prop', models: [activeModel, asyncModel], onClose() {}, subjects, unavailable: {}, limit: subject.SUBJECT_BATCH_LIMIT,
      onConfirm: ({ model, resolution, mode, subjectIds, onlyWithoutPrimary }) => {
        if (model.value === asyncModel.value) assert.strictEqual(resolution, undefined);
        return subject.apiBatchGenerate(projectId, {
          requestId, baseRevision: 4, subjectIds, onlyWithoutPrimary, ...buildSubjectGenerationParams({ model, resolution, generationMode: mode }),
        });
      },
    });
  };
  const allNodes = node => Array.isArray(node) ? node.flatMap(allNodes) : node && typeof node === 'object'
    ? [node, ...allNodes(node.children)] : [];
  const checkbox = (name) => allNodes(render()).find(node => node.type === 'Checkbox' && node.props['aria-label'] === name);
  const confirm = () => allNodes(render()).find(node => node.type === 'button' && node.props.disabled !== undefined);
  const modelSelect = () => findNode(render(), 'Select').props;
  assert.equal(confirm().props.disabled, true);
  assert.equal(modelSelect().value, '');
  assert.equal(modelSelect().displayValue, '请选择图片模型');
  modelSelect().onChange(modelRef);
  assert.deepEqual(allNodes(render()).filter(node => node.type === 'Select').map(node => node.props.label), ['选择模型', '尺寸']);
  for (const item of subjects.slice(0, 54)) checkbox(item.name).props.onChange({ target: {} });
  assert.equal(checkbox(subjects[54].name).props.disabled, true);
  checkbox(subjects[0].name).props.onChange({ target: {} });
  checkbox(subjects[54].name).props.onChange({ target: {} });
  assert.equal(confirm().props.disabled, false);
  await confirm().props.onClick();
  const batch = {
    requestId, baseRevision: 4, generationMode: 'three_view', subjectIds: subjects.slice(1).map(item => item.id), onlyWithoutPrimary: true,
  };
  checkCall(calls[0], base + '/subject-generations', 'POST', {
    ...batch, modelRef, parameters: { size: '1024x1024' },
  });
  modelSelect().onChange(asyncModel.value);
  assert.equal(modelSelect().value, asyncModel.value);
  assert.deepEqual(allNodes(render()).filter(node => node.type === 'Select').map(node => node.props.label), ['选择模型']);
  assert.equal(confirm().props.disabled, false);
  await confirm().props.onClick();
  checkCall(calls[1], base + '/subject-generations', 'POST', {
    ...batch, modelRef: asyncModel.value, parameters: { async: true },
  });
  const input = { requestId, baseRevision: 4, modelRef, subjectIds: subjects.map(item => item.id) };
  assert.throws(() => subject.apiBatchGenerate(projectId, input), /54 个/);
  for (const key of ['aspect_ratio', 'output_format', 'output_compression']) {
    assert.throws(() => subject.apiGenerateSubjectImage(projectId, subjectId, { ...input, parameters: { [key]: 'ignored' } }), /不受支持/);
  }
  assert.equal(buildSubjectGenerationParams({ model: activeModel, resolution: '4096x4096', generationMode: 'single' }).parameters, undefined);
  assert.equal(calls.length, 2);
});

test('批量任务只将汇总中的首项原因用于对应主体，其他失败项用自己的错误码', async t => {
  const subjectIds = [uuid(171), uuid(172)];
  const input = { subjectIds, baseRevision: 4, modelRef };
  const errorMessage = '第一个角色的参考图过大';
  const h = await subjectTaskHarness([subjectTaskRecord({ type: 'batch-subject', subjectIds,
    command: { action: 'batch', input }, submissionUnknown: false })], {
    apiGetScriptTask: async () => ({ id: previousSubjectTaskId, state: 'failed', errorMessage, output: [
      { subjectId: subjectIds[0], status: 'failed', errorMessage, errorCode: 'IMAGE_REFERENCE_LIMIT' },
      { subjectId: subjectIds[1], status: 'failed', errorMessage: null, errorCode: 'IMAGE_REJECTED' },
    ] }),
  });
  t.after(() => h.unmount());
  h.view();
  await flush();
  assert.equal(h.view().outcomes[subjectIds[0]].errorMessage, errorMessage);
  assert.equal(h.view().outcomes[subjectIds[1]].errorMessage, '图片请求被服务商拒绝，请检查模型和参数');
});

test('批量主体首项只有聚合错误时，后续无码失败项不复用首项的错误码或说明', async t => {
  const subjectIds = [uuid(181), uuid(182)];
  const input = { subjectIds, baseRevision: 4, modelRef };
  for (const errorMessage of [null, '第一项说明']) {
    const h = await subjectTaskHarness([subjectTaskRecord({ type: 'batch-subject', subjectIds,
      command: { action: 'batch', input }, submissionUnknown: false })], {
      apiGetScriptTask: async () => ({ id: previousSubjectTaskId, state: 'failed', errorCode: 'IMAGE_REJECTED', errorMessage,
        output: subjectIds.map(subjectId => ({ subjectId, status: 'failed', errorCode: null, errorMessage: null })) }),
    });
    t.after(() => h.unmount());
    h.view();
    await flush();
    const { outcomes } = h.view();
    assert.equal(outcomes[subjectIds[0]].errorMessage, errorMessage ?? '图片请求被服务商拒绝，请检查模型和参数');
    assert.equal(outcomes[subjectIds[1]].errorMessage, '主体任务失败，请检查输入后重试');
  }
});

test('主体批量 unknown、failed 或 conflicted 仍展示逐项候选，只保留待确认角色的原任务', async () => {
  const succeededId = uuid(171), unresolvedId = uuid(172), failedId = uuid(173);
  const subjectIds = [succeededId, unresolvedId, failedId];
  const input = { subjectIds, baseRevision: 4, modelRef, generationMode: 'single', onlyWithoutPrimary: true };
  for (const state of ['unknown', 'failed', 'conflicted']) {
    const reads = [];
    const newSubmissions = [];
    let finishedUnknown = false;
    const rows = [
      { subjectId: succeededId, status: 'succeeded', jobId: uuid(175), candidateIds: [candidateId], errorCode: null, errorMessage: '旧说明' },
      { subjectId: unresolvedId, status: state, jobId: uuid(176), candidateIds: [], errorCode: 'IMAGE_RESULT_PENDING' },
      { subjectId: failedId, status: 'failed', jobId: uuid(177), candidateIds: [], errorCode: 'IMAGE_FAILED', errorMessage: '该主体参考图有误' },
    ];
    const result = { id: previousSubjectTaskId, state, output: rows, errorMessage: '任务说明' };
    const h = await subjectTaskHarness([subjectTaskRecord({ type: 'batch-subject', subjectIds,
      command: { action: 'batch', input }, submissionUnknown: false })], {
      apiGetScriptTask: async (_project, id) => {
        reads.push(id);
        if (!finishedUnknown) return result;
        return { ...result, state: 'failed', output: rows.map(row => row.subjectId === unresolvedId
          ? { ...row, status: 'succeeded', errorCode: null, candidateIds: [uuid(178)] } : row) };
      },
      apiGenerateSubjectImage: async (_project, id, params) => {
        newSubmissions.push(id);
        return { id: uuid(179), projectId: subjectTaskRecord().projectId, requestId: params.requestId, state: 'succeeded',
          output: [{ subjectId: id, status: 'succeeded', candidateIds: [uuid(180)], errorCode: null }] };
      },
    });
    try {
      h.view();
      await flush();
      assert.deepEqual(h.refreshes.at(-1)?.output, rows);
      const view = h.view();
      assert.deepEqual(view.outcomes[succeededId].candidateIds, [candidateId]);
      assert.equal(view.outcomes[failedId].errorCode, 'IMAGE_FAILED');
      assert.equal(view.outcomes[failedId].errorMessage, '该主体参考图有误');
      assert.equal(view.outcomes[succeededId].errorMessage, null);
      assert.equal(view.outcomes[unresolvedId].errorMessage, state === 'failed' ? '任务说明' : null);
      assert.equal(view.outcomes[unresolvedId].needsCheck, state === 'unknown');
      assert.deepEqual([...h.rows.values()].flatMap(row => row.subjectIds), state === 'unknown' ? [unresolvedId] : []);
      if (state === 'unknown') {
        assert.equal(await view.submit({ type: 'subject-single', subjectId: succeededId, tab: 'char' }, {
          action: 'generation', subjectId: succeededId, input: { baseRevision: 5, modelRef },
        }), true);
        await flush();
        finishedUnknown = true;
        await view.recheck(unresolvedId);
        assert.deepEqual(reads, [previousSubjectTaskId, previousSubjectTaskId]);
        assert.equal(h.posts.length, 0);
        assert.deepEqual(newSubmissions, [succeededId]);
        assert.deepEqual(h.view().outcomes[unresolvedId].candidateIds, [uuid(178)]);
        assert.deepEqual(h.view().outcomes[succeededId].candidateIds, [uuid(180)]);
      }
    } finally { h.unmount(); }
  }
});
