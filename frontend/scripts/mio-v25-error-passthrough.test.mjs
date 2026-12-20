import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { readFileSync } from 'node:fs';
import { createElement, Fragment } from 'react';
import { transformWithOxc } from 'vite';
import { renderToStaticMarkup } from 'react-dom/server';
import { createTestViteServer } from './lib/create-test-vite-server.mjs';
import { offlineSession } from './lib/mio-offline-session.mjs';

const server = await createTestViteServer({
  server: { middlewareMode: true, hmr: false, ws: false, watch: null },
  optimizeDeps: { noDiscovery: true, include: [] }, appType: 'custom',
});
after(() => server.close());
const load = path => server.ssrLoadModule('/src/' + path);
const { setAuthSession } = await load('api/request.js');
const { generateCanvasMedia } = await load('api/CanvasMediaExecution.js');
const { apiGetCanvasTextSubmission } = await load('api/CanvasTextSubmissions.js');
const { normalizeConversationTurn } = await load('api/CreationConversationAdapter.js');
const { default: Results } = await load('components/creation/CreationConversationResults.jsx');
const { default: AssetCard } = await load('components/assets/SeedanceAssetCard.jsx');
const { default: VoiceCard } = await load('components/creation/DubbingVoiceCard.jsx');
const { materialView } = await load('api/MaterialLibraryAdapter.js');
const { createMaterialGroup, registerMaterial, deleteMaterialResource } = await load('api/MaterialsV1.js');
const { projectScriptTask } = await load('api/ScriptWorkspace.js');
const { projectStoryboardTask } = await load('api/StoryboardGenerationV1.js');
const { readSubjectGenerationTask } = await load('api/SubjectGeneration.js');
const { readShotMediaGeneration } = await load('api/ShotMediaGeneration.js');
const { getDramaTaskError } = await load('utils/DramaTaskError.js');

function respond(t, ...queue) {
  offlineSession(t, setAuthSession, async () => {
    assert.ok(queue.length, '不应发起额外请求');
    return Response.json(queue.shift());
  });
  t.after(() => assert.equal(queue.length, 0));
}
const render = (component, props) => renderToStaticMarkup(createElement(component, props));
const stale = '上一次失败原因';
const run = { executionId: 'e', canvasId: 'c', nodeId: 'n', status: 'failed' };

for (const type of ['image', 'video', 'audio']) {
  test(`画布 ${type} 失败读取公开说明，未知结果保留原任务`, async t => {
    const plan = { nodeId: 'n', requestId: crypto.randomUUID(), model: 'm', prompt: '测试',
      params: { voiceRef: 'v', expectedCapabilitiesVersion: 1 } };
    const bridge = { ready: true, canvasId: 'c', current: () => true, revision: () => 1, persist: async () => true,
      getNodes: () => [{ id: 'n', data: { generationRequestId: plan.requestId } }] };
    const result = { nodeId: 'n', outputVersion: 0 };
    const failure = { ...run, operation: type + '.generate', errorCode: 'INTERNAL_CODE', errorMessage: '参考素材不符合要求' };
    respond(t, result, failure, result, { ...failure, status: 'unknown', errorMessage: stale });
    await assert.rejects(generateCanvasMedia(bridge, 'c', plan, type, {}), { code: failure.errorCode, message: failure.errorMessage });
    await assert.rejects(generateCanvasMedia(bridge, 'c', plan, type, {}), { outcomeUnknown: true, message: /结果待确认.*勿重复生成/ });
  });
}

test('画布文本回执仅在失败时透出原因', async t => {
  const text = { ...run, operation: 'text.generate', errorMessage: '提示词超出模型限制' };
  respond(t, text, { ...text, status: 'unknown' }, { ...text, status: 'succeeded' });
  const read = () => apiGetCanvasTextSubmission('c', 'n', 'r', undefined, 'e');
  assert.equal((await read()).error_message, text.errorMessage);
  const unknown = await read();
  assert.equal(unknown.status, 'outcome_unknown');
  assert.equal(unknown.error_message, null);
  assert.equal((await read()).error_message, null);
});

for (const mediaType of ['image', 'video', 'audio']) {
  test(`创作 ${mediaType} 失败卡片优先显示说明，无说明映射中文，恢复后清空`, () => {
    const card = { type: mediaType, id: 'card', index: 0, status: 'failed', errorCode: 'AUDIO_UPSTREAM_REJECTED' };
    const turn = overrides => normalizeConversationTurn({
      id: 'turn', sessionId: 'session', sequence: 1, requestId: 'req', input: {}, mediaType,
      state: 'failed', expectedCount: 1, cards: [{ ...card, ...overrides }],
    }, 'session');
    const content = render(Results, { turn: turn({ errorMessage: '请调整提示词并重试' }) });
    assert.match(content, /title="请调整提示词并重试"/);
    assert.doesNotMatch(content, /AUDIO_UPSTREAM_REJECTED/);
    assert.match(render(Results, { turn: turn({ errorMessage: card.errorCode }) }), /配音请求被服务商拒绝/);
    assert.match(render(Results, { turn: turn({ errorCode: 'PRIVATE_CODE' }) }), /生成失败/);
    for (const status of ['processing', 'unknown', 'ready']) {
      const current = turn({ status, errorMessage: stale });
      assert.equal(current.cards[0].errorMessage, undefined);
      if (status === 'unknown') assert.match(render(Results, { turn: current }), /结果待确认/);
    }
  });
}

test('多图部分成功保留可用结果，失败卡片独立显示原因', () => {
  const turn = normalizeConversationTurn({
    id: 'turn', sessionId: 'session', sequence: 1, requestId: 'req', input: {}, mediaType: 'image',
    state: 'partial', expectedCount: 2, cards: [
      { id: 'a', index: 0, type: 'image', status: 'ready', previewUrl: '/ready.jpg', errorMessage: stale },
      { id: 'b', index: 1, type: 'image', status: 'failed', errorMessage: '模型未生成第二张图片' },
    ],
  }, 'session');
  assert.equal(turn.cards[0].imageUrl, '/ready.jpg');
  const html = render(Results, { turn, actions: {} });
  // AsyncImagePreview 在浏览器完成加载后才挂载图片，SSR 验证已进入结果预览分支。
  assert.match(html, /data-result-slot="0".*aria-label="媒体加载中".*data-result-slot="1"/);
  assert.match(html, /模型未生成第二张图片/);
  assert.doesNotMatch(html, /上一次失败原因/);
});

const task = { id: 't', projectId: 'p', state: 'failed', errorMessage: '任务失败原因', errorCode: 'MODEL_CONTEXT_OVERFLOW' };
test('剧本、分镜复用错误说明，冲突和重试不带旧说明', () => {
  for (const project of [projectScriptTask, value => projectStoryboardTask({ ...value, itemId: 'e', requestId: 'r', action: 'storyboard_generate' }, { projectId: 'p', episodeId: 'e', requestId: 'r' })]) {
    assert.equal(project(task).error_message, task.errorMessage);
    assert.match(project({ ...task, errorMessage: null }).error_message, /上下文/);
    const conflict = project({ ...task, state: 'conflicted' });
    assert.equal(conflict.errorMessage, null);
    assert.match(conflict.error?.message || conflict.error, /内容已变化/);
    for (const state of ['pending', 'running', 'succeeded']) {
      const projected = project({ ...task, state });
      assert.equal(projected.errorMessage, null);
      assert.equal(projected.error_message, null);
    }
  }
  assert.equal(projectScriptTask(task).error.message, task.errorMessage);
  assert.match(projectScriptTask({ ...task, state: 'unknown' }).error.message, /尚未确认/);
});

test('主体逐项读取原因，其他子项不使用首项错误，单项失败抛出具体说明', async t => {
  const output = [
    { subjectId: 'a', status: 'failed', errorMessage: task.errorMessage },
    { subjectId: 'b', status: 'failed', errorMessage: '第二项失败' },
    { subjectId: 'c', status: 'failed', errorCode: 'SUBJECT_IMAGE_FAILED' },
    { subjectId: 'd', status: 'unknown', errorMessage: stale },
    { subjectId: 'e', status: 'conflicted', errorMessage: stale },
  ];
  respond(t, { ...task, output }, { ...task, output: [output[1]] }, { ...task, output: [{ subjectId: 'f', status: 'failed' }] });
  const batch = await readSubjectGenerationTask('p', 't', { batch: true });
  assert.deepEqual(batch.results.map(item => item.subject_id), ['a', 'b', 'c', 'e']);
  assert.equal(batch.results[0].error, task.errorMessage);
  assert.equal(batch.results[1].error, '第二项失败');
  assert.match(batch.results[2].error, /主体图片生成失败/);
  assert.match(batch.results[3].error, /内容已变化/);
  await assert.rejects(readSubjectGenerationTask('p', 't'), { taskTerminal: true, message: '第二项失败' });
  await assert.rejects(readSubjectGenerationTask('p', 't'), { taskTerminal: true, message: task.errorMessage });
});

test('批量主体的首个失败可取任务原因，后续无原因的失败不借用首项说明或码表', async t => {
  const output = [
    { subjectId: 'ready', status: 'succeeded' },
    { subjectId: 'a', status: 'failed' },
    { subjectId: 'b', status: 'failed' },
  ];
  respond(t, { ...task, output }, { ...task, output, errorMessage: null });
  for (const expected of [/任务失败原因/, /上下文/]) {
    const batch = await readSubjectGenerationTask('p', 't', { batch: true });
    assert.match(batch.results[0].error, expected);
    assert.equal(batch.results[1].error, '主体生成未成功');
  }
});

test('批量生成从受理到逐项回调不把首项错误码传给其他主体', async t => {
  const { apiBatchGenerateStream } = await load('api/subject.js');
  const input = { model: 'image-model', subject_ids: ['a', 'b'] };
  const output = input.subject_ids.map(subjectId => ({ subjectId, status: 'failed' }));
  respond(t, { items: [{ modelRef: input.model, image: { runnable: true } }] }, { id: 'p', revision: 1 },
    { id: 't', projectId: 'p', state: 'pending' }, { ...task, errorMessage: null, output });
  const events = [];
  await assert.rejects(apiBatchGenerateStream('p', input, {
    onTaskCreated: id => events.push(['task', id]),
    onSubjectError: (id, message) => events.push([id, message]),
    onComplete: () => assert.fail('失败批次不能回调完成'),
  }), { code: 'BATCH_FAILED', message: /上下文/ });
  assert.deepEqual(events.map(([id]) => id), ['task', 'a', 'b']);
  assert.match(events[1][1], /上下文/);
  assert.equal(events[2][1], '主体生成未成功');
});

test('镜头配音只从本镜头补充首个失败行，后续失败行不继承整镜头错误码', async t => {
  const lines = [{ dialogueIndex: 0, status: 'succeeded' },
    { dialogueIndex: 1, status: 'failed' }, { dialogueIndex: 2, status: 'failed', errorMessage: null }];
  const target = { shotId: 'current', status: 'failed', lines };
  const audio = { ...task, action: 'shot_audio' };
  respond(t, { ...audio, output: [{ shotId: 'other', status: 'failed', errorMessage: task.errorMessage }, target] },
    { ...audio, errorMessage: null, output: [{ ...target, errorCode: 'AUDIO_TEXT_INVALID' }] });
  const read = () => readShotMediaGeneration('p', 't', 'current', 'audio');
  assert.equal((await read()).error, '第2行：配音失败；第3行：配音失败');
  assert.equal((await read()).error, '第2行：配音文案无效，请检查内容和长度；第3行：配音失败');
});

test('镜头图、视频、配音按镜头和台词归属展示，选帧及裁剪只映射计算错误码', async t => {
  const shot = { shotId: 'shot', status: 'failed', errorMessage: '当前镜头失败' };
  const output = [{ ...shot, shotId: 'other', errorMessage: '其他镜头失败' }, shot];
  const lines = [{ dialogueIndex: 0, status: 'succeeded' },
    { dialogueIndex: 1, status: 'failed', errorMessage: '音色不可用' },
    { dialogueIndex: 2, status: 'failed', errorMessage: '文案过长' }];
  respond(t, { ...task, action: 'shot_image', output }, { ...task, action: 'shot_video', output },
    { ...task, action: 'shot_audio', output: [{ ...shot, lines }] },
    { ...task, state: 'unknown', action: 'shot_audio', output: [{ ...shot, lines }] });
  for (const type of ['image', 'video']) {
    assert.equal((await readShotMediaGeneration('p', 't', 'shot', type)).error, shot.errorMessage);
  }
  assert.equal((await readShotMediaGeneration('p', 't', 'shot', 'audio')).error, '第2行：音色不可用；第3行：文案过长');
  const unknown = await readShotMediaGeneration('p', 't', 'shot', 'audio');
  assert.equal(unknown.status, 'unknown');
  assert.equal(unknown.error, null);
  assert.equal(unknown.errorMessage, null);
  assert.match(getDramaTaskError({ state: 'failed', errorCode: 'INPUT_INVALID' }), /时间范围/);
  assert.match(getDramaTaskError({ state: 'failed', errorCode: 'EXECUTION_FAILED' }), /视频处理失败/);
});

test('建组、登记、删组、删素材保留公开原因，未知状态不误报失败', async t => {
  const op = { operationId: 'op', state: 'failed', errorCode: 'UPSTREAM_REJECTED', errorMessage: '请检查素材组权限' };
  const options = { revision: 1, scope: 'upstream' };
  respond(t, ...Array.from({ length: 4 }, () => ({ operation: op })),
    { operation: { ...op, errorMessage: null } }, { operation: { ...op, state: 'unknown', errorMessage: stale } });
  for (const request of [() => createMaterialGroup('组'), () => registerMaterial('g', 'a'),
    () => deleteMaterialResource('groups', 'g', options), () => deleteMaterialResource('items', 'a', options)]) {
    await assert.rejects(request(), { code: op.errorCode, message: op.errorMessage, status: 422, operationTerminal: true });
  }
  await assert.rejects(createMaterialGroup('组'), /服务商拒绝了本次操作/);
  await assert.rejects(createMaterialGroup('组'), /结果尚未确认.*稍后查询/);
});

test('素材卡审核拒绝与登记失败使用不同兜底，更新后不显示旧说明', async () => {
  const card = async (state, errorMessage) => render(AssetCard, { asset: await materialView({ materialId: 'm', state, errorMessage }) });
  assert.match(await card('failed', '文件无效，请更换'), /title="文件无效，请更换"/);
  assert.match(await card('failed'), /素材处理失败，请重新上传/);
  assert.match(await card('rejected'), /素材审核未通过，请更换清晰合规素材/);
  assert.doesNotMatch(await card('processing', stale), /上一次失败原因/);
});

test('素材轮询沿用已有预览，但错误码随审核结果更新、清空，卡片按说明、码表、状态取值', async () => {
  const source = readFileSync(new URL('../src/components/assets/SeedanceAssetLibraryPanel.jsx', import.meta.url), 'utf8');
  const body = source.slice(source.indexOf('  const applyServerAssets ='), source.indexOf('  const startAssetStatusPolling ='));
  const merge = new Function('useCallback', body + '\nreturn applyServerAssets;')(fn => fn);
  const previous = { id: 'm', status: 'processing', preview_url: '/kept.jpg', errorCode: 'UPSTREAM_REJECTED', errorMessage: stale };
  const update = async (current, fields) => {
    const asset = await materialView({ materialId: 'm', ...fields });
    const [merged] = merge([{ ...asset, preview_url: '/new.jpg' }], [current]);
    assert.equal(merged.preview_url, '/kept.jpg');
    return merged;
  };
  const failed = await update(previous, { state: 'failed', errorCode: 'MATERIAL_NOT_ACTIVE' });
  assert.equal(failed.errorCode, 'MATERIAL_NOT_ACTIVE');
  assert.equal(failed.errorMessage, null);
  assert.match(render(AssetCard, { asset: failed }), /认证素材尚不可用，请检查审核状态或更换素材/);
  const explained = await update(failed, { state: 'rejected', errorCode: failed.errorCode, errorMessage: '上传图片过暗' });
  assert.match(render(AssetCard, { asset: explained }), /title="上传图片过暗"/);
  const rejected = await update(explained, { state: 'rejected' });
  assert.equal(rejected.errorCode, null);
  assert.match(render(AssetCard, { asset: rejected }), /素材审核未通过，请更换清晰合规素材/);
});

test('紧凑提示含换行时仍为单行并保留完整标题，常规多行提示沿用原布局', async () => {
  const source = readFileSync(new URL('../src/components/feedback/GlobalToast.jsx', import.meta.url), 'utf8')
    .replace(/^import .*;$/gm, '').replace('export default function', 'function');
  const { code } = await transformWithOxc(source, 'GlobalToast.jsx', {
    jsx: { runtime: 'classic', pragma: 'createElement', pragmaFrag: 'Fragment' },
  });
  const message = '视频创作失败：参数不符合要求\n请更换时长';
  const toast = { id: 1, type: 'error', message, compact: true };
  const GlobalToast = new Function('createElement', 'Fragment', 'createPortal', 'document', 'useToastStore',
    code + '\nreturn GlobalToast;')(createElement, Fragment, node => node, {}, select => select({ toast, downloadToasts: [] }));
  const compact = render(GlobalToast);
  assert.match(compact, /max-width:min\(600px, 92vw\);align-items:center;white-space:nowrap/);
  assert.match(compact, /truncate/);
  assert.ok(compact.includes('title="' + message + '"'));
  toast.compact = false;
  const expanded = render(GlobalToast);
  assert.match(expanded, /max-width:min\(720px, 92vw\);align-items:flex-start;white-space:pre-line/);
  assert.doesNotMatch(expanded, /truncate/);
});

test('历史克隆失败使用公开原因，待确认与重新生成不继承旧说明', () => {
  const voice = { id: 'v', name: '我的音色', tags: [], unavailable: true, errorMessage: '录音样本过短' };
  const card = cloneStatus => render(VoiceCard, { voice: { ...voice, cloneStatus } });
  assert.match(card('failed'), /title="录音样本过短"/);
  assert.match(card('unknown'), /结果待确认/);
  assert.doesNotMatch(card('processing'), /录音样本过短/);
});
