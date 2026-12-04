import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { transformWithOxc } from 'vite';
import { deferred, mockFetch, request, storage } from './lib/mio-contract-harness.mjs';
import { flush, hookFixture } from './lib/workbench-hook-harness.mjs';
import { subjectTaskHarness, record as subjectTaskRecord, taskId as previousSubjectTaskId } from './lib/mio-subject-task-harness.mjs';

const project = await import('../src/api/project.js');
const subject = await import('../src/api/subject.js');
const style = await import('../src/api/user-styles.js');
const dialogue = await import('../src/api/conversations.js');
const materials = await import('../src/api/liveMaterials.js');
const { dramaId, dramaRevision, followDramaWork } = await import('../src/api/dramaRequest.js');
const { buildSubjectGenerationParams } = await import('../src/components/subject/SubjectGenerationParams.js');
const { scriptOutlineView, scriptHistoryView } = await import('../src/utils/DramaScriptView.js');
const { openScriptTaskJournal, readOrSubmitScriptTask, readActiveScriptTask } = await import('../src/utils/DramaScriptTasks.js');
const { rememberScriptView, restoreScriptView } = await import('../src/utils/ScriptViewPreference.js');
const { buildEpisodeStatusMap } = await import('../src/utils/episodeStatusAdapter.js');
const { resolveEpisodeSteps } = await import('../src/utils/EpisodeEditingProgress.js');
const { apiResolveAssetDownload } = await import('../src/api/AssetDownloads.js');
const { apiListModels } = await import('../src/api/config.js');

const uuid = value => `60000000-0000-4000-8000-${String(value).padStart(12, '0')}`;
const projectId = uuid(1), episodeId = uuid(2), itemId = uuid(3), subjectId = uuid(4);
const assetId = uuid(5), candidateId = uuid(6), taskId = uuid(7), opId = uuid(8);
const requestId = uuid(9), ownerId = uuid(10), styleId = uuid(11), conversationId = uuid(12);
const base = `/api/v1/drama-projects/${projectId}`;
const subjectPath = `/api/v1/drama-subjects/${subjectId}`;
const modelRef = 'onelink:model:fixture';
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
      .replace(/^export default function /gm, 'function ')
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

test('旧 Word 与 Markdown 原件从选择器进入同一私有导入，保留名称和 MIME', async () => {
  const uploadUrl = 'https://fixture.invalid/object';
  for (const [filename, contentType] of [['旧剧本.doc', 'application/msword'], ['未定稿.markdown', 'text/markdown']]) {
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
  const durable = await dialogue.apiGetConversationHistory(conversationId);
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

test('原请求按确认的段号推进，忽略滞后的截断和其它轮次状态', async () => {
  const old = { ...turn('completed'), scriptSegment: 2, truncation, scriptProgress: { segment: 2 } };
  const a = { ...turn('input-persisted'), scriptSegment: 3 };
  const final = { ...turn('completed'), scriptSegment: 3 };
  const foreign = { ...turn('completed', uuid(902)), scriptSegment: 40 };
  assert.equal(dialogue.mergeConversationReceipt(conversationId, requestId, a, foreign), a);
  assert.equal(dialogue.mergeConversationReceipt(conversationId, requestId, a, old), a);
  assert.equal(dialogue.mergeConversationReceipt(conversationId, requestId, final, a), final);
  const calls = mockFetch([old, final]);
  const result = await dialogue.followConversationRequest(conversationId, requestId, {
    interval: 0, initial: a, minScriptSegment: 3, observedReceipt: () => foreign,
  });
  assert.deepEqual(result, final);
  assert.equal(calls.length, 2);
  calls.forEach(call => checkCall(call, `${chatPath}/requests/${requestId}`, 'GET'));
});

async function createDialogueHook(overrides = {}) {
  return hookFixture('../../src/hooks/useScriptDialogue.js', 'useScriptDialogue', {
    ...dialogue, scriptHistoryView, getAuthRequestSignal: request.getAuthRequestSignal,
    apiGetScriptWorkspace: async () => workspace({ conversationId }),
    apiGetOrCreateScriptDialogue: async () => ({ conversationId }),
    apiSetConversationModel: async () => ({ modelRef }),
    apiGetConversationHistory: async () => [],
    apiSubscribeConversation: async (id, { onEvent }) => onEvent({ type: 'snapshot', conversationId: id }),
    ...overrides,
  });
}

test('实时预览进入新段后隔离迟到的首段文本，完成仅渲染统一历史', async () => {
  let event, id;
  const finalText = '同一轮的最终统一正文';
  const hook = await createDialogueHook({
    apiSubscribeConversation: async (conversationId, { onEvent }) => {
      event = onEvent;
      event({ type: 'snapshot', conversationId });
    },
    apiSendConversationMessage: async (_cid, input) => {
      id = input.requestId;
      event({ type: 'text', requestId: id, text: '首段预览' });
      event({ type: 'state', receipt: { ...turn('input-persisted', id), scriptSegment: 1 } });
      event({ type: 'state', receipt: { ...turn('completed', uuid(905)), scriptSegment: 99 } });
      event({ type: 'text', requestId: id, text: '迟到的旧片段' });
      return turn('accepted', id);
    },
    apiGetConversationHistory: async () => [{ seq: 9, role: 'assistant', text: finalText }],
  });
  const view = () => hook.render(projectId, ownerId);
  const finish = deferred();
  const calls = mockFetch([() => finish.promise]);
  try {
    const sending = view().send('长稿', modelRef);
    await flush();
    assert.deepEqual(view().messages.filter(item => item.role === 'assistant').map(item => item.content), ['首段预览']);
    finish.resolve(Response.json({ ...turn('completed', id), scriptSegment: 1 }));
    assert.equal(await sending, true);
    assert.deepEqual(view().messages.map(item => item.content), [finalText]);
    assert.equal(view().receipt.scriptSegment, 1);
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
    apiGetConversationHistory: async () => [{ seq: 1, role: 'assistant', text: '原轮正文' }],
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
    apiGetConversationHistory: async () => ++reads === 1 ? [] : [{ seq: 7, role: 'assistant', text: '新结算正文' }],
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
const chatHistoryPath = `${chatPath}/history?afterSeq=-1&limit=100`;
const chatModelsPath = '/api/v1/providers/onelink/models?category=chat';
const chatModel = { modelRef, name: '示例模型', runnable: true, isDefault: true };
const completeHistory = text => history([{ seq: 33, role: 'assistant', text }], 33);
const conversationStream = (receipt = null) => () => new Response(
  `data: ${JSON.stringify({ type: 'snapshot', conversationId, activeRequestId: null, receipt })}\n\n`,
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

async function scriptPageFixture({ models = [{ modelRef, name: '示例模型', isDefault: true }], ...props } = {}) {
  const notices = [], downloads = [];
  const useAvailableModels = () => ({ models, loading: false, error: '', retry() {} });
  const hook = await createDialogueHook({ ...subject, ...dialogue });
  const page = await componentFixture('pages/ScriptPage', 'ScriptPage', {
    ...subject, ...project, apiListModels, followDramaWork, getAuthSessionGeneration: request.getAuthSessionGeneration,
    rememberScriptView, restoreScriptView, openScriptTaskJournal, readActiveScriptTask, readOrSubmitScriptTask, scriptOutlineView,
    useScriptDialogue: (...args) => hook.render(...args), useAvailableModels,
    ...tags('Button', 'ConfirmDialog', 'ScriptEmptyState', 'InputCard', 'ScriptMessageArea', 'ScriptOutlineLoading',
      'ScriptOutlineWorkspace', 'ScriptModifyConfirmModal', 'ScriptEpisodeRecovery'),
    showGlobalToast: (...entry) => notices.push(entry), downloadBlob: (blob, name) => downloads.push({ blob, name }),
    startDownloadFeedback: () => ({ complete() {}, fail(message) { assert.fail(message); } }),
  });
  const messageArea = await componentFixture('components/script/ScriptMessageArea', 'ScriptMessageArea',
    tags('ReactMarkdown', 'TextButton', 'ScriptMessageLoading'));
  const inputCard = await componentFixture('components/script/InputCard', 'InputCard', {
    useAvailableModels, ...tags('ComposerSurface', 'Select', 'EpisodeCountSelector', 'EpisodeDurationSelector', 'SendButton', 'ModelReadStatus'),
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
    composer(); // The model dropdown sets its default before sending.
    findNode(composer().props.toolbar, 'EpisodeCountSelector').props.onChange(count);
    findNode(composer().props.toolbar, 'EpisodeDurationSelector').props.onChange(duration);
    findNode(composer(), 'textarea').props.onChange({ target: { value: text } });
    const button = findNode(composer().props.toolbar, 'SendButton');
    assert.equal(button.props.disabled, false);
    return button.props.onClick();
  };
  return { render, composer, links, messageTree, send, notices, downloads,
    unmount() { page.unmount(); hook.unmount(); messageArea.unmount(); inputCard.unmount(); } };
}

test('原输入卡首轮和后续完成后自动采纳，每轮按工作区新版本立即露出确认入口', async () => {
  const empty = workspace({ text: '' });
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
  const calls = mockFetch([empty, empty, { conversationId }, bound, { modelRef }, conversationStream(), accept,
    () => asJson(turn('completed', payloads.at(-1).requestId), 200),
    bound, initialDraft, workspace(initialDraft), completeHistory(initialDraft.text),
    workspace(initialDraft), { modelRef }, conversationStream(), accept,
    () => asJson(turn('completed', payloads.at(-1).requestId), 200),
    workspace(initialDraft), secondDraft, workspace(secondDraft), completeHistory(secondDraft.text),
    call => asJson(task('script_confirm', 'succeeded', { requestId: requestBody(call).requestId }), 202),
    confirmed]);
  const ui = await scriptPageFixture();
  try {
    ui.render();
    await flush();
    assert.deepEqual(ui.links(), []);
    await ui.send('请编写剧本', 4, 90);
    assert.deepEqual(ui.links().map(link => link.children[0]), ['确认初稿，进入剧本编排']);
    assert.equal(findNode(ui.composer().props.toolbar, 'EpisodeCountSelector').props.value, 4);
    assert.equal(findNode(ui.composer().props.toolbar, 'EpisodeDurationSelector').props.value, 90);
    await ui.send('继续补充人物', 2, null);
    assert.deepEqual(ui.links().map(link => link.children[0]), ['确认初稿，进入剧本编排']);
    assert.deepEqual(ui.notices, []);
    assert.notEqual(payloads[0].requestId, payloads[1].requestId);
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
      checkCall(calls[offset + 4], chatHistoryPath, 'GET');
    }
    await ui.links()[0].props.onClick();
    checkCall(calls[21], `${scriptPath}/confirm`, 'POST', {
      requestId: dramaId(requestBody(calls[21]).requestId), baseRevision: 6, modelRef,
    });
    assert.equal(calls.length, 23);
  } finally { ui.unmount(); localStorage.removeItem(scriptTurnKey); localStorage.removeItem(`miioo:script-view:${projectId}`); }
});

test('长剧本在原轮次续写，刷新与按钮重试沿用原段，最终正文只出现并采纳一份', async () => {
  const bound = workspace(mutationWorkspace('dialogue', '', 4));
  const scriptProgress = { segment: 2, episodeCount: 3, episode: 2, scene: 1 };
  const partial = id => ({ ...turn('completed', id), truncation, scriptProgress });
  const partialText = '第1集\n第1场：已完整输出';
  const completeText = partialText + '\n第2集\n第1场：正文\n第3集\n第1场：完';
  let originalId;
  let ui = await scriptPageFixture();
  const first = mockFetch([bound, completeHistory(''), conversationStream(), bound, { modelRef }, conversationStream(), call => {
    originalId = requestBody(call).requestId;
    return asJson(partial(originalId), 202);
  }, completeHistory(partialText)]);
  try {
    ui.render();
    await flush();
    await ui.send('请写三集长稿', 3, 60);
    assert.deepEqual(ui.links().map(link => link.children[0]), ['继续写完']);
    assert.equal(first.filter(call => call.url.endsWith('/adoptions')).length, 0);
    assert.equal(first.filter(call => call.url.endsWith('/messages')).length, 1);
    assert.equal(JSON.parse(localStorage.getItem(scriptTurnKey)).requestId, originalId);
    ui.unmount();

    const latest = adoptedWorkspace(completeText, 5, 3, 60);
    const resumed = mockFetch([
      bound, partial(originalId), completeHistory(partialText),
      () => { throw new TypeError('续写回执丢失'); }, partial(originalId), completeHistory(partialText),
      () => asJson(turn('input-persisted', originalId), 202), turn('completed', originalId),
      bound, latest, workspace(latest), completeHistory(completeText),
    ]);
    ui = await scriptPageFixture();
    ui.render();
    for (let index = 0; index < 3; index++) await flush();
    const continueAction = ui.links()[0].props.onClick;
    await Promise.all([continueAction(), continueAction()]);
    assert.deepEqual(ui.links().map(link => link.children[0]), ['继续写完']);
    await ui.links()[0].props.onClick();
    assert.deepEqual(ui.links().map(link => link.children[0]), ['确认初稿，进入剧本编排']);
    const resumePath = `${chatPath}/requests/${originalId}/resume`;
    const submissions = resumed.filter(call => call.url.endsWith('/resume'));
    assert.equal(submissions.length, 2);
    for (const attempt of submissions) checkCall(attempt, resumePath, 'POST', { segment: 2 });
    assert.equal(resumed.filter(call => call.url.endsWith('/messages')).length, 0);
    const adoption = resumed.filter(call => call.url.endsWith('/adoptions'));
    assert.equal(adoption.length, 1);
    assert.equal(requestBody(adoption[0]).turnRequestId, originalId);
    assert.equal(requestBody(adoption[0]).baseRevision, 4);
    assert.deepEqual(findNode(ui.render(), 'ScriptMessageArea').props.messages.map(message => message.content), [completeText]);
    assert.equal(localStorage.getItem(scriptTurnKey), null);
  } finally { ui.unmount(); localStorage.removeItem(scriptTurnKey); localStorage.removeItem(`miioo:script-view:${projectId}`); }
});

test('继续写完后关闭页面，重开查原轮并采纳统一稿；取消、未知和讨论无继续入口', async () => {
  const bound = workspace(mutationWorkspace('dialogue', '', 4));
  const saved = { ownerId, projectId, conversationId, requestId, trackAdoption: true, workspaceRevision: 4, resumeSegment: 2 };
  const progress = { segment: 2, episodeCount: 3, episode: 2, scene: 1 };
  for (const status of ['completed', 'cancelled', 'unknown']) {
    const latest = adoptedWorkspace('原轮次续写后的完整正文', 5, 3, 60);
    localStorage.setItem(scriptTurnKey, JSON.stringify(saved));
    const receipt = status === 'completed' ? turn(status) : { ...turn(status), truncation, scriptProgress: progress };
    const calls = status === 'completed'
      ? mockFetch([bound, receipt, bound, latest, workspace(latest), completeHistory(latest.text)])
      : mockFetch([bound, receipt, completeHistory('带中断状态的原对话')]);
    const ui = await scriptPageFixture();
    try {
      ui.render();
      for (let index = 0; index < 4; index++) await flush();
      assert.equal(ui.links().some(link => link.children[0] === '继续写完'), false);
      assert.equal(calls.filter(call => call.url.endsWith('/resume') || call.url.endsWith('/messages')).length, 0);
      assert.equal(calls.filter(call => call.url.endsWith('/adoptions')).length, status === 'completed' ? 1 : 0);
      if (status === 'completed') {
        assert.equal(requestBody(calls[3]).turnRequestId, requestId);
        assert.equal(localStorage.getItem(scriptTurnKey), null);
      }
    } finally { ui.unmount(); localStorage.removeItem(scriptTurnKey); localStorage.removeItem(`miioo:script-view:${projectId}`); }
  }
  const ui = await scriptPageFixture();
  try {
    const discussion = turn('completed');
    mockFetch([bound, completeHistory('讨论后续人物关系'), conversationStream(discussion), discussion, completeHistory('讨论后续人物关系')]);
    ui.render();
    for (let index = 0; index < 3; index++) await flush();
    assert.deepEqual(ui.links(), []);
  } finally { ui.unmount(); }
});

test('采纳估时校准后按服务端正式正文预览，重开保留原回复与已校齐正文', async () => {
  const bound = workspace(mutationWorkspace('dialogue', '', 4));
  const originalText = '## 第1集\n### 第1场 · 35秒\n画面：抬灯\n旁白：向前。\n### 第2场 · 35秒\n画面：雪停\n旁白：已经到了。';
  const officialText = originalText.replaceAll('35秒', '30秒');
  const saved = adoptedWorkspace(officialText, 5, 1, 60);
  const adjusted = { ...saved, estimateAdjustment: { targetSeconds: 60, originalEpisodeSeconds: [70] } };
  let id;
  let page = await scriptPageFixture();
  const calls = mockFetch([bound, completeHistory(''), conversationStream(), bound, { modelRef }, conversationStream(), call => {
    id = requestBody(call).requestId;
    return asJson(turn('completed', id), 202);
  }, bound, adjusted, workspace(saved), completeHistory(originalText)]);
  try {
    page.render();
    await flush();
    await page.send('拟定一集60秒剧本', 1, 60);
    assert.deepEqual(page.notices, [['分场估时已按每集 60 秒校齐', 'success']]);
    assert.equal(findNode(page.render(), 'ScriptMessageArea').props.currentScript, officialText);
    assert.equal(findNode(page.render(), 'ScriptMessageArea').props.messages[0].content, originalText);
    assert.deepEqual(findNode(page.messageTree(), 'summary').children, ['查看当前已采纳剧本']);
    assert.equal(requestBody(calls.find(call => call.url.endsWith('/adoptions'))).turnRequestId, id);
    page.unmount();

    const read = mockFetch([workspace(saved), completeHistory(originalText), conversationStream(turn('completed', id)),
      turn('completed', id), completeHistory(originalText)]);
    page = await scriptPageFixture();
    page.render();
    for (let index = 0; index < 4; index++) await flush();
    const props = findNode(page.render(), 'ScriptMessageArea').props;
    assert.equal(props.currentScript, officialText);
    assert.deepEqual(props.messages.map(message => message.content), [originalText]);
    assert.ok(findNode(page.messageTree(), 'summary'));
    assert.ok(read.every(call => (call.options.method ?? 'GET') === 'GET'));
  } finally { page.unmount(); localStorage.removeItem(scriptTurnKey); localStorage.removeItem(`miioo:script-view:${projectId}`); }
});

test('刷页时已确认的新段不会回退到重开的旧截断状态，沿原轮次采纳', async () => {
  const bound = workspace(mutationWorkspace('dialogue', '', 4));
  const official = adoptedWorkspace('接续后的同轮统一正文', 5, 3, 60);
  localStorage.setItem(scriptTurnKey, JSON.stringify({ ownerId, projectId, conversationId, requestId,
    trackAdoption: true, workspaceRevision: 4, resumeSegment: 2, acknowledgedScriptSegment: 3 }));
  const older = { ...turn('completed'), scriptSegment: 2, truncation, scriptProgress: { segment: 2, episodeCount: 3, episode: 2, scene: 1 } };
  const newer = { ...turn('completed'), scriptSegment: 3 };
  const calls = mockFetch([bound, older, newer, bound, official, workspace(official), completeHistory(official.text)]);
  const ui = await scriptPageFixture();
  try {
    ui.render();
    for (let index = 0; index < 4; index++) await flush();
    assert.deepEqual(ui.links().map(link => link.children[0]), ['确认初稿，进入剧本编排']);
    const { messages, currentScript } = findNode(ui.render(), 'ScriptMessageArea').props;
    assert.deepEqual(messages.map(message => message.content), [official.text]);
    assert.equal(currentScript, official.text);
    assert.equal(findNode(ui.messageTree(), 'summary'), undefined);
    assert.equal(calls.filter(call => call.url.endsWith('/resume') || call.url.endsWith('/messages')).length, 0);
    checkCall(calls[1], `${chatPath}/requests/${requestId}`, 'GET');
    checkCall(calls[2], `${chatPath}/requests/${requestId}`, 'GET');
    assert.equal(requestBody(calls.find(call => call.url.endsWith('/adoptions'))).turnRequestId, requestId);
    assert.equal(localStorage.getItem(scriptTurnKey), null);
  } finally { ui.unmount(); localStorage.removeItem(scriptTurnKey); localStorage.removeItem(`miioo:script-view:${projectId}`); }
});

test('续写源版本变化后保留原对话并解除该段的续写入口，刷新不重提交', async () => {
  const original = workspace(mutationWorkspace('dialogue', '已有正式文稿', 8));
  const partial = { ...turn('completed'), truncation, scriptProgress: { segment: 2, episodeCount: 3, episode: 2, scene: 1 } };
  const messages = completeHistory('第一集已写，属于早先版本');
  const calls = mockFetch([original, messages, conversationStream(partial), partial, messages,
    conflict('SCRIPT_DRAFT_SOURCE_CHANGED'), partial, messages, original, partial, messages]);
  let ui = await scriptPageFixture();
  try {
    ui.render();
    for (let index = 0; index < 4; index++) await flush();
    await ui.links().find(link => link.children[0] === '继续写完').props.onClick();
    assert.deepEqual(ui.links().map(link => link.children[0]), ['确认初稿，进入剧本编排']);
    assert.ok(nodes(ui.render()).some(node => node.props?.role === 'alert' && node.children.includes('原剧本版本已更新，已保留本轮未完成回复')));
    ui.unmount();
    ui = await scriptPageFixture();
    ui.render();
    for (let index = 0; index < 4; index++) await flush();
    assert.deepEqual(ui.links().map(link => link.children[0]), ['确认初稿，进入剧本编排']);
    assert.deepEqual(findNode(ui.render(), 'ScriptMessageArea').props.messages.map(item => item.content), ['第一集已写，属于早先版本']);
    assert.deepEqual(calls.filter(call => call.options.method === 'POST').map(call => call.url), [`${chatPath}/requests/${requestId}/resume`]);
  } finally { ui.unmount(); localStorage.removeItem(scriptTurnKey); }
});

test('旁白或场次时长草稿问题保留旧正文和采用目标，正常对话展示具体原因', async () => {
  for (const [draftIssue, expected] of [
    ['NARRATION_FORMAT_INVALID', '本轮剧本的旁白格式不符合要求，已保留回复和原剧本'],
    ['SCENE_DURATION_MISMATCH', '本轮剧本的场次时长与目标不一致，已保留回复和原剧本'],
  ]) {
    const previous = workspace(adoptedWorkspace('旧采用正文', 7, 2, 60));
    const invalid = { ...previous, applied: false, draftIssue };
    const calls = mockFetch([previous, completeHistory(previous.text), conversationStream(), previous, { modelRef }, conversationStream(),
      call => asJson(turn('completed', requestBody(call).requestId), 202), previous, invalid, completeHistory('新稿需修订')]);
    const ui = await scriptPageFixture();
    try {
      ui.render();
      await flush();
      await ui.send('重写', 3, 90);
      assert.deepEqual(ui.notices, [[expected, 'warning']]);
      assert.equal(calls.filter(call => call.url.endsWith('/adoptions')).length, 1);
      assert.equal(findNode(ui.composer().props.toolbar, 'EpisodeCountSelector').props.value, 2);
      assert.equal(findNode(ui.composer().props.toolbar, 'EpisodeDurationSelector').props.value, 60);
      assert.equal(findNode(ui.render(), 'ScriptMessageArea').props.messages.at(-1).content, '新稿需修订');
    } finally { ui.unmount(); localStorage.removeItem(scriptTurnKey); }
  }
});

test('初读从工作区获取已有大纲，采纳新轮后保持新稿确认入口', async () => {
  const previous = workspace({ ...mutationWorkspace('structured', '旧稿正文', 5), structure: scriptStructure(5) });
  const adoption = deferred();
  let messageId;
  const calls = mockFetch([previous, completeHistory(previous.text), conversationStream(),
    previous, { modelRef }, conversationStream(), call => {
      messageId = requestBody(call).requestId;
      return asJson(turn('completed', messageId), 202);
    }, previous, () => adoption.promise, workspace(adoptedWorkspace('本轮新稿', 6)), completeHistory('本轮新稿')]);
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
    adopted, resolved, completeHistory(adopted.text)]);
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
    { input: '重写整稿', reply: '## 第1集\n先写到这里', truncation, scriptResumeError: 'SCRIPT_DRAFT_PLAN_MISSING', notices: [] },
  ];
  for (const sample of cases) {
    const previous = workspace({ ...adoptedWorkspace('原稿正文', 5, 4, 90), stage: 'structured', structure: scriptStructure(5) });
    const unchanged = mutationWorkspace(previous.stage, previous.text, previous.revision,
      { applied: false, dialogueSettings: previous.dialogueSettings, truncation: sample.truncation });
    const calls = mockFetch([previous, completeHistory(previous.text), conversationStream(), previous, { modelRef },
      conversationStream(), call => asJson({ ...turn('completed', requestBody(call).requestId), truncation: sample.truncation, scriptResumeError: sample.scriptResumeError }, 202),
      ...(sample.truncation ? [] : [previous, unchanged]), completeHistory(sample.reply)]);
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
      if (sample.scriptResumeError) {
        assert.ok(nodes(ui.render()).some(node => node.props?.role === 'alert' && node.children.includes('本轮未得到可核对的总集数，已保留未完成回复')));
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
  const calls = mockFetch([adopted, completeHistory(adopted.text), conversationStream(previous), previous, completeHistory(adopted.text),
    adopted, { modelRef }, conversationStream(previous), call => {
      sentMessage = requestBody(call);
      return asJson(turn('completed', sentMessage.requestId), 202);
    }, adopted, conflict('SCRIPT_PUBLISHED'), () => readingHistory.promise,
    published, completeHistory('本轮聊天仍可见'), conversationStream(),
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
    readingHistory.resolve(asJson(completeHistory('本轮聊天仍可见'), 200));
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
    checkCall(calls[13], chatHistoryPath, 'GET');
    assert.equal(findNode(ui.render(), 'InputCard').props.disabled, false);
    assert.equal(localStorage.getItem(scriptTurnKey), null);
    assert.equal(findNode(ui.render(), 'ScriptMessageArea').props.messages.at(-1).content, '本轮聊天仍可见');
    await ui.links().at(-1).props.onClick();
    checkCall(calls[16], `${scriptPath}/confirm`, 'POST', {
      requestId: dramaId(requestBody(calls[16]).requestId), baseRevision: 8, modelRef,
    });
    assert.equal(calls.length, 18);
    assert.deepEqual(calls.filter(call => call.options.method === 'POST').map(call => call.url),
      [`${chatPath}/messages`, `${scriptPath}/adoptions`, `${scriptPath}/reopen`, `${scriptPath}/confirm`]);
  } finally { ui.unmount(); localStorage.removeItem(`miioo:script-view:${projectId}`); localStorage.removeItem(scriptTurnKey); }
});

test('仅有已完成对话的空工作区刷新后展示回复，确认入口取决于采纳记录或正文', async () => {
  const complete = { ...turn('completed'), truncation };
  const original = workspace(mutationWorkspace('dialogue', '', 12));
  const history = completeHistory('## 第1集\n仅有回执的助手回复');
  const calls = mockFetch([original, history, conversationStream(complete), complete, history]);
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
      { items: [{ ...chatModel, modelRef: 'disabled-model', runnable: false }, chatModel] },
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
    const recovery = mockFetch([restored, turn('completed', messageId), completeHistory('本轮新稿'), { items: [chatModel] },
      ...(changed ? [{ items: [chatModel] }] : [adoptedWorkspace('本轮新稿', 11, null, 80),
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
    }, original, () => { throw new TypeError('模拟采纳回包丢失'); }, completeHistory(adopted.text)]);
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
  const recovery = mockFetch([workspace(adopted), turn('completed', messageId), completeHistory(adopted.text), { items: [chatModel] }, adopted, workspace(adopted),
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
    adopted, unavailable, completeHistory(adopted.text), adopted, workspace(adopted),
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
    checkCall(calls[11], `${scriptPath}/adoptions`, 'POST', frozen);
    checkCall(calls[12], scriptPath, 'GET');
    checkCall(calls[13], `${scriptPath}/confirm`, 'POST', {
      requestId: dramaId(requestBody(calls[13]).requestId), baseRevision: 11, modelRef,
    });
    assert.equal(localStorage.getItem(scriptTurnKey), null);
  } finally { ui.unmount(); localStorage.removeItem(scriptTurnKey); localStorage.removeItem(`miioo:script-view:${projectId}`); }
});

test('恢复确认遇版本冲突、已发布、缺正文或无模型立即停止并显示原因', async () => {
  const complete = turn('completed');
  const cases = [
    { expects: '剧本版本已更新', responses: [conflict('REVISION_CONFLICT')],
      stage: 'published', actions: ['reopen'] },
    { expects: '剧本已发布', responses: [conflict('SCRIPT_PUBLISHED')],
      stage: 'dialogue', actions: ['adoptions'] },
    { expects: '请先生成或导入剧本正文',
      responses: [mutationWorkspace('dialogue', '', 7, { applied: false })],
      stage: 'dialogue', actions: ['adoptions'] },
    { expects: '请选择可用的对话模型', responses: [], stage: 'dialogue', actions: [] },
  ];
  for (const { expects, responses, stage, actions } of cases) {
    const published = stage === 'published';
    const original = workspace({ ...mutationWorkspace(stage, published ? '已发布正文' : '', 7),
      structure: published ? scriptStructure(7, true) : null });
    if (!published) localStorage.setItem(scriptTurnKey, JSON.stringify({
      ownerId, projectId, conversationId, requestId, completed: true, trackAdoption: true, workspaceRevision: 7,
    }));
    const load = published ? [original, completeHistory('历史正文'), conversationStream()]
      : [original, complete, completeHistory('历史正文')];
    const calls = mockFetch([...load, { items: [{ ...chatModel, runnable: actions.length > 0 }] }, ...responses]);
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
  const initial = mockFetch([original, { items: [chatModel] }, call => {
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
  const calls = mockFetch([original, edited, edited, edited,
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
    checkCall(calls[4], `${scriptPath}/structure/blueprint/extractions`, 'POST', {
      requestId: dramaId(requestBody(calls[4]).requestId), baseRevision: 5, modelRef, instruction: '按现稿梳理',
    });
    assert.equal(view().data.episodes[0].itemId, itemId);
    assert.equal(view().data.episodes[0].content, structure.items[0].text);
  } finally { ui.unmount(); openScriptTaskJournal(ownerId, projectId).clear(); }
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
    assert.deepEqual(navigation, [['char', { modelRef }]]);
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
    assert.deepEqual(navigation, [['char', { modelRef }]]);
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
      assert.deepEqual(navigation, [['char', { modelRef }]]);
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
    assert.deepEqual(navigation, [['char', { modelRef }]]);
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
      assert.deepEqual(navigation, [['char', { modelRef }]]);
      assert.equal(calls.length, 5);
    } finally { ui.unmount(); }
  }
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

test('主体批量界面从 55 项中显式提交改选后的 54 项，只传模型支持的 size', async () => {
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
  const activeModel = { value: modelRef, resolutions: ['1024x1024'], defaultResolution: '1024x1024' };
  const calls = mockFetch([task('subject_image')]);
  const render = () => {
    index = 0;
    return component({
      activeTab: 'prop', models: [activeModel], onClose() {}, subjects, unavailable: {}, limit: subject.SUBJECT_BATCH_LIMIT,
      onConfirm: ({ model, resolution, mode, subjectIds, onlyWithoutPrimary }) => subject.apiBatchGenerate(projectId, {
        requestId, baseRevision: 4, subjectIds, onlyWithoutPrimary, ...buildSubjectGenerationParams({ model, resolution, generationMode: mode }),
      }),
    });
  };
  const allNodes = node => Array.isArray(node) ? node.flatMap(allNodes) : node && typeof node === 'object'
    ? [node, ...allNodes(node.children)] : [];
  const checkbox = (name) => allNodes(render()).find(node => node.type === 'Checkbox' && node.props['aria-label'] === name);
  const confirm = () => allNodes(render()).find(node => node.type === 'button' && node.props.disabled !== undefined);
  assert.equal(confirm().props.disabled, true);
  assert.deepEqual(allNodes(render()).filter(node => node.type === 'Select').map(node => node.props.label), ['选择模型', '尺寸']);
  for (const item of subjects.slice(0, 54)) checkbox(item.name).props.onChange({ target: {} });
  assert.equal(checkbox(subjects[54].name).props.disabled, true);
  checkbox(subjects[0].name).props.onChange({ target: {} });
  checkbox(subjects[54].name).props.onChange({ target: {} });
  assert.equal(confirm().props.disabled, false);
  await confirm().props.onClick();
  checkCall(calls[0], base + '/subject-generations', 'POST', {
    requestId, baseRevision: 4, modelRef, generationMode: 'three_view',
    parameters: { size: '1024x1024' }, subjectIds: subjects.slice(1).map(item => item.id), onlyWithoutPrimary: true,
  });
  const input = { requestId, baseRevision: 4, modelRef, subjectIds: subjects.map(item => item.id) };
  assert.throws(() => subject.apiBatchGenerate(projectId, input), /54 个/);
  for (const key of ['aspect_ratio', 'output_format', 'output_compression']) {
    assert.throws(() => subject.apiGenerateSubjectImage(projectId, subjectId, { ...input, parameters: { [key]: 'ignored' } }), /不受支持/);
  }
  assert.equal(buildSubjectGenerationParams({ model: activeModel, resolution: '4096x4096', generationMode: 'single' }).parameters, undefined);
  assert.equal(calls.length, 1);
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
      { subjectId: succeededId, status: 'succeeded', jobId: uuid(175), candidateIds: [candidateId], errorCode: null },
      { subjectId: unresolvedId, status: state, jobId: uuid(176), candidateIds: [], errorCode: 'IMAGE_RESULT_PENDING' },
      { subjectId: failedId, status: 'failed', jobId: uuid(177), candidateIds: [], errorCode: 'IMAGE_FAILED' },
    ];
    const result = { id: previousSubjectTaskId, state, output: rows };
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
