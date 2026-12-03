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
const { buildEpisodeStatusMap } = await import('../src/utils/episodeStatusAdapter.js');
const { resolveEpisodeSteps } = await import('../src/utils/EpisodeEditingProgress.js');
const { apiResolveAssetDownload } = await import('../src/api/AssetDownloads.js');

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
  schema: 'mio.drama.structure.v1', worldbuilding: '世界设定', scriptDesign: '故事梗概',
  subjects: [{ kind: 'character', name: '角色', description: '说明' }],
  items: [{ itemId, title: '集标题', summary: '集摘要', text: '分集正文' }],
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
  await assert.rejects(subject.apiUploadScriptWorkspace(projectId, new File(['abc'], 'old.doc'), { requestId, baseRevision: 3 }), /不支持/);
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
    assert.equal(await first.render(projectId, ownerId).send('只应发一次', modelRef), true);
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
      ['dialogue returned existing', modelRef], ['model', conversationId, modelRef], ['message', conversationId, '使用乙的模型'],
    ]);
  } finally { hook.unmount(); }
});

test('分集出现关系复选框按点击反转，保存完整集合并保留其他主体', async () => {
  const source = readFileSync(new URL('../src/components/subject/SubjectEpisodes.jsx', import.meta.url), 'utf8');
  const start = source.indexOf('  const toggle =');
  const end = source.indexOf('  return <ConfirmDialog', start);
  const block = source.slice(start, end);
  const members = [uuid(90)];
  let state = { items: [{ episode, members }], editing: {}, loading: false };
  const sent = [];
  const scope = { current: new AbortController() };
  const view = () => new Function('setState', 'state', 'scope', 'busy', 'setBusy', 'setError', 'projectId',
    'subjectId', 'apiSetEpisodeSubjects', 'onSaved', 'onClose', block + '; return { toggle, save };')(
    updater => { state = updater(state); }, state, scope, false, () => {}, () => {}, projectId, subjectId,
    async (_, id, input) => {
      sent.push({ id, subjectIds: input.subjectIds, baseRevision: input.baseRevision });
      return { subjectIds: input.subjectIds, revision: input.baseRevision + 1 };
    }, () => {}, () => {},
  );

  // Shared Checkbox calls its handler with a role=checkbox div, not an input checked value.
  view().toggle(episode, members, { target: { role: 'checkbox' } });
  await view().save();
  const changed = state.items[0];
  view().toggle(changed.episode, changed.members, { target: { role: 'checkbox' } });
  await view().save();
  assert.deepEqual(sent, [
    { id: episodeId, subjectIds: [...members, subjectId], baseRevision: 2 },
    { id: episodeId, subjectIds: members, baseRevision: 3 },
  ]);
});

test('定稿预览过期或不可签发时，概况卡片仍与 overview 的定稿数一致', () => {
  const source = readFileSync(new URL('../src/pages/GlobalSettings.jsx', import.meta.url), 'utf8');
  const start = source.indexOf('  const finalizedCount =');
  const end = source.indexOf('  const emptyIcon =', start);
  const renderCounts = new Function('counts', 'subjects', source.slice(start, end) + '; return [finalizedCount, total];');
  assert.deepEqual(renderCounts(overview.subjects.character, [subjectRow({ imageUrl: null })]), [1, 1]);
});

test('已发布项目的历史弹窗可以直接恢复，UI 不重新发布或改动正式分集', async () => {
  const source = readFileSync(new URL('../src/components/script/ScriptDraftControls.jsx', import.meta.url), 'utf8')
    .replace(/^import .+;\n/gm, '').replace('export default function ', 'function ');
  const { code } = await transformWithOxc(source, 'ScriptDraftControls.jsx', { jsx: { runtime: 'classic' } });
  const slots = [];
  let cursor = 0;
  const useState = initial => {
    const index = cursor++;
    if (!(index in slots)) slots[index] = initial;
    return [slots[index], value => { slots[index] = value; }];
  };
  const useRef = current => ({ current });
  const React = { Fragment: 'fragment', createElement: (type, props, ...children) => ({ type, props, children }) };
  const controls = new Function('useState', 'useRef', 'React', 'Button', 'TextField', 'ConfirmDialog',
    code + '\nreturn ScriptDraftControls;')(useState, useRef, React, 'button', 'text', 'dialog');
  const publishedWorkspace = workspace({ stage: 'published', revision: 8,
    structure: { revision: 4, data: structure, publishedRevision: 4, publishedData: structure } });
  const revisionId = uuid(57);
  const priorStructure = { ...structure, items: [{ ...structure.items[0], text: '旧稿正文' }] };
  const priorRevision = { id: revisionId, revision: 3, createdAt: '2026-12-03T00:00:00Z', text: '旧稿正文', stage: 'structured', structure: priorStructure };
  const restoredWorkspace = workspace({ stage: 'structured', revision: 9, text: priorRevision.text,
    structure: { revision: 5, data: priorStructure, publishedRevision: 4, publishedData: structure } });
  const calls = mockFetch([
    { items: [priorRevision] }, priorRevision, workspace({ stage: 'structured', revision: 9 }), restoredWorkspace,
    { items: [episode] },
  ]);
  const render = (archived = false) => {
    cursor = 0;
    return controls({
      workspace: publishedWorkspace, archived,
      onRevisions: () => subject.apiGetScriptRevisions(projectId),
      onRevision: id => subject.apiGetScriptRevision(projectId, id),
      onRestore: async id => {
        await subject.apiRestoreScriptRevision(projectId, { revisionId: id, requestId, baseRevision: 8 });
      },
    });
  };
  const find = (nodes, predicate) => {
    for (const node of nodes.flat(Infinity)) {
      if (node && typeof node === 'object') {
        if (predicate(node)) return node;
        const child = find(node.children ?? [], predicate);
        if (child) return child;
      }
    }
  };
  const historyButton = find([render()], node => node.type === 'button' && node.children.includes('历史版本'));
  historyButton.props.onClick();
  await flush();
  const dialog = () => find([render()], node => node.type === 'dialog');
  assert.ok(dialog().props.confirmDisabled);
  const historyPanel = find([dialog()], node => node.props?.onSelect && node.props?.items?.length);
  await historyPanel.props.onSelect(revisionId);
  assert.equal(dialog().props.confirmDisabled, false);
  assert.equal(find([render(true)], node => node.type === 'dialog').props.confirmDisabled, true);
  await dialog().props.onConfirm();
  const restored = await subject.apiGetScriptWorkspace(projectId);
  assert.deepEqual(restored.structure.publishedData, publishedWorkspace.structure.publishedData);
  assert.equal(restored.structure.publishedRevision, 4);
  assert.equal(restored.structure.data.items[0].text, '旧稿正文');
  assert.equal((await subject.apiGetEpisodes(projectId))[0].id, episode.id);
  assert.deepEqual(calls.filter(call => call.options.method === 'POST').map(call => call.url), [`${base}/script/restore`]);
  checkCall(calls[2], `${base}/script/restore`, 'POST', { revisionId, requestId, baseRevision: 8 });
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
  try {
    assert.equal(await first.render(projectId, ownerId).send('原用户输入', modelRef), false);
    assert.equal(first.render(projectId, ownerId).retryText, '原用户输入');
    first.unmount();
    await next.render(projectId, ownerId).restore(conversationId, new AbortController().signal);
    assert.equal(next.render(projectId, ownerId).retryText, '原用户输入');
    assert.equal(await next.render(projectId, ownerId).send('原用户输入', modelRef), true);
    assert.deepEqual(sent[0], sent[1]);
    assert.equal(next.render(projectId, ownerId).retryText, '');
  } finally { first.unmount(); next.unmount(); }
});

test('项目原有比例、模式和风格控件保存当前修订，旁白选择与解绑只 PATCH narratorVoiceRef', async () => {
  const page = readFileSync(new URL('../src/pages/GlobalSettings.jsx', import.meta.url), 'utf8');
  const start = page.indexOf('export default function GlobalSettings');
  const { code } = await transformWithOxc(page.slice(start).replace('export default function', 'function'),
    'GlobalSettings.jsx', { jsx: { runtime: 'classic' } });
  const slots = [];
  let cursor = 0;
  const useState = initial => {
    const index = cursor++;
    if (!(index in slots)) slots[index] = initial;
    return [slots[index], value => { slots[index] = typeof value === 'function' ? value(slots[index]) : value; }];
  };
  const useRef = current => {
    const index = cursor++;
    slots[index] ??= { current };
    return slots[index];
  };
  const tags = ['Tabs', 'Button', 'OptionTabs', 'TextField', 'DramaOverviewMedia', 'ProjectEpisodes',
    'ScriptProgress', 'SubjectOverviewCard', 'AdjustIcon', 'ProjectVisualStyles', 'CoverUpload', 'DubbingVoiceModal'];
  const constants = {
    React: { createElement: (type, props, ...children) => ({ type, props, children }), Fragment: 'fragment' },
    useState, useRef, useCallback: callback => callback, useEffect() {},
    FONT: 'sans', FONT_MEDIUM: 'sans', TAB_OPTIONS: [{ value: 'overview' }, { value: 'info' }],
    VISUAL_STYLES: { anime: { label: '动漫' } },
    ...Object.fromEntries(tags.map(name => [name, name])),
  };
  const component = new Function(...Object.keys(constants), code + '\nreturn GlobalSettings;')(...Object.values(constants));
  const voiceRef = uuid(56);
  const calls = mockFetch([projectRow({ revision: 9 }), projectRow({ revision: 10, narratorVoiceRef: voiceRef }), projectRow({ revision: 11 })]);
  const render = (revision = 8, narratorVoiceRef = null) => {
    cursor = 0;
    return component({
      ownerId, projectId, projectName: '原名', projectStyle: '淡彩剪纸', projectRevision: revision,
      projectNarratorVoiceRef: narratorVoiceRef, projectOverview: overview, onBack() {},
      onProjectUpdate: (changes, baseRevision) => project.apiUpdateProject(projectId, { ...changes, baseRevision }),
    });
  };
  const locate = (node, predicate) => {
    if (Array.isArray(node)) {
      for (const child of node) {
        const found = locate(child, predicate);
        if (found) return found;
      }
    } else if (node && typeof node === 'object') {
      if (predicate(node)) return node;
      return locate(node.children, predicate);
    }
  };
  locate(render(), node => node.type === 'Tabs').props.onChange('info');
  const first = render();
  const ratio = locate(first, node => node.type === 'OptionTabs' && node.props.showRatioIcon);
  const mode = locate(first, node => node.type === 'OptionTabs' && !node.props.showRatioIcon);
  const stylePicker = locate(first, node => node.type === 'ProjectVisualStyles');
  assert.equal(stylePicker.props.value, '淡彩剪纸');
  assert.ok(ratio.props.options.some(option => option.value === '1:1'));
  ratio.props.onChange('1:1');
  mode.props.onChange('narration');
  stylePicker.props.onApply(`custom:${styleId}`);
  const back = locate(render(), node => node.type === 'svg' && node.props.onClick);
  await back.props.onClick();
  locate(render(9), node => node.type === 'Button' && node.children.includes('选择旁白音色')).props.onClick();
  await locate(render(9), node => node.type === 'DubbingVoiceModal').props.onConfirm(voiceRef, '测试声线');
  await locate(render(10, voiceRef), node => node.type === 'Button' && node.children.includes('解绑旁白')).props.onClick();
  checkCall(calls[0], base, 'PATCH', { baseRevision: 8, aspectRatio: '1:1', creationMode: 'narration', visualStyle: `custom:${styleId}` });
  checkCall(calls[1], base, 'PATCH', { baseRevision: 9, narratorVoiceRef: voiceRef });
  checkCall(calls[2], base, 'PATCH', { baseRevision: 10, narratorVoiceRef: null });
});

test('项目信息可独立新增自定义风格并应用，创建请求不连带新建项目', async () => {
  const raw = readFileSync(new URL('../src/components/project/ProjectVisualStyles.jsx', import.meta.url), 'utf8');
  const { code } = await transformWithOxc(raw.replace(/^import .*\n/gm, '').replace('export default function', 'function'),
    'ProjectVisualStyles.jsx', { jsx: { runtime: 'classic' } });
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
    NEW_VISUAL_STYLE_GROUPS: [], VISUAL_STYLE_LIST: [],
    apiCreateUserStyle: style.apiCreateUserStyle, apiDeleteUserStyle: style.apiDeleteUserStyle, apiUpdateUserStyle: style.apiUpdateUserStyle,
    ConfirmDialog: 'ConfirmDialog', Button: 'Button', Select: 'Select', Tabs: 'Tabs', TextField: 'TextField',
  };
  const component = new Function(...Object.keys(env), code + '\nreturn ProjectVisualStyles;')(...Object.values(env));
  const applied = [];
  const calls = mockFetch([() => asJson({ id: styleId, name: '光影', profile: '淡彩与自然光', revision: 1 }, 201)]);
  const allNodes = node => Array.isArray(node) ? node.flatMap(allNodes) : node && typeof node === 'object'
    ? [node, ...allNodes(node.children)] : [];
  const findNode = predicate => {
    index = 0;
    return allNodes(component({ value: '初始自由风格', onApply: value => applied.push(value) })).find(predicate);
  };
  const tag = (type, label) => findNode(node => node.type === type && (!label || node.props.label === label || node.children.includes(label)));
  tag('Button', '更换视觉风格').props.onClick();
  tag('Tabs').props.onChange('manage');
  tag('Button', '新增自定义风格').props.onClick();
  assert.equal(tag('ConfirmDialog').props.confirmDisabled, true);
  tag('TextField', '风格名称').props.onChange({ target: { value: '光影' } });
  tag('TextField', '风格描述').props.onChange({ target: { value: '淡彩与自然光' } });
  await tag('ConfirmDialog').props.onConfirm();
  tag('Tabs').props.onChange('apply');
  const choices = tag('Select');
  assert.deepEqual(choices.props.options, [{ value: 'custom:' + styleId, label: '光影' }]);
  choices.props.onChange('custom:' + styleId);
  await tag('ConfirmDialog').props.onConfirm();
  assert.deepEqual(applied, ['custom:' + styleId]);
  const { requestId: originalRequestId } = requestBody(calls[0]);
  dramaId(originalRequestId);
  checkCall(calls[0], '/api/v1/visual-styles', 'POST', { requestId: originalRequestId, name: '光影', profile: '淡彩与自然光' });
  assert.equal(calls.length, 1);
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
