import assert from 'node:assert/strict';
import test from 'node:test';
import { deferred, mockFetch, request } from './lib/mio-contract-harness.mjs';
import { flush, hookFixture } from './lib/workbench-hook-harness.mjs';
import { dispatchCanvasAssetsChanged } from '../src/utils/canvasAssetsEvents.js';
import { SMART_UPSCALE_SCENE } from '../src/utils/MediaEditPolicy.js';
import { getProviderModelMessage, isUnsupportedScene, resolvePublicErrorMessage,
  withSmartUpscaleErrorMessage } from '../src/utils/ProviderModelMessages.js';
import { ACTIVE_CANVAS_EXECUTIONS, SUCCESSFUL_CANVAS_EXECUTIONS, isCanvasExecutionSubmissionUnknown,
  needsCanvasExecutionRead, readKnownCanvasExecution } from '../src/components/canvas/CanvasExecutionResults.js';

const api = await import('../src/api/canvas.js');
const { restoreCanvasNodeStates } = await import('../src/components/canvas/CanvasServerResults.js');
const copyright = 'The request failed because the output video may be related to copyright restrictions.';
const before = '2026-12-01T00:00:00.000Z';
const createdAt = '2026-12-02T00:00:00.000Z';
const after = '2026-12-03T00:00:00.000Z';
const canvasId = crypto.randomUUID();
const video = (id, data = {}) => ({ id, type: 'video', data });
const refused = (nodeId, fields = {}) => ({
  executionId: crypto.randomUUID(), operation: 'video.generate', nodeId, status: 'failed', createdAt,
  errorCode: 'VIDEO_UPSTREAM_FAILED', errorMessage: copyright, outputs: [], ...fields,
});

async function mount(t, nodes, responses) {
  const calls = mockFetch(responses);
  const toasts = [];
  const hook = await hookFixture('../../src/components/canvas/UseCanvasExecutions.js', 'useCanvasExecutions', {
    ...api, dispatchCanvasAssetsChanged, SMART_UPSCALE_SCENE, isUnsupportedScene, resolvePublicErrorMessage, isCanvasExecutionSubmissionUnknown,
    ACTIVE: ACTIVE_CANVAS_EXECUTIONS, SUCCESS: SUCCESSFUL_CANVAS_EXECUTIONS,
    needsCanvasExecutionRead, readKnownCanvasExecution, getAuthRequestSignal: request.getAuthRequestSignal,
    useLayoutEffect: (effect) => effect(), getCanvasDirectUpstreamIds: () => [],
    showGlobalToast: (message, type) => toasts.push({ message, type }),
  });
  t.after(hook.unmount);
  const setNodes = apply => { nodes = apply(nodes); };
  const runner = hook.render({
    canvasId, ready: true, getNodes: () => nodes, setNodes,
    dispatch: (_node, send, { signal }) => send({ baseRevision: 0, expectedOutputVersion: 0 }, signal),
    synchronize: async view => view.nodeId, cancelPendingClicks: () => {},
  });
  await flush();
  return { runner, calls, toasts, setNodes, data: id => nodes.find(node => node.id === id).data };
}

test('公开说明、局部映射、场景映射与兜底按优先级展示，未迁移的解析器保持原优先级', () => {
  const code = 'VIDEO_UPSTREAM_FAILED';
  const overrides = { [code]: '画布局部说明' };
  assert.equal(resolvePublicErrorMessage({ code, message: '  ' + copyright + '  ', overrides }), copyright);
  assert.equal(resolvePublicErrorMessage({ code, message: code, overrides }), '画布局部说明');
  assert.equal(resolvePublicErrorMessage({ code, message: null, fallback: '任务未完成' }), '视频生成失败，请检查模型和参数');
  assert.equal(resolvePublicErrorMessage({ code: 'SCENE_NOT_ENABLED', sceneKey: SMART_UPSCALE_SCENE }), '智能超清场景尚未启用');
  assert.equal(resolvePublicErrorMessage({ message: '  请先选择参考图  ' }), '请先选择参考图');
  assert.equal(resolvePublicErrorMessage({ message: 7 }), '操作失败，请稍后重试');
  assert.equal(resolvePublicErrorMessage({ code: 'NO_MAPPING', message: null, fallback: '任务未完成' }), '任务未完成');
  assert.equal(resolvePublicErrorMessage(), '操作失败，请稍后重试');
  assert.equal(resolvePublicErrorMessage({ message: ' ', fallback: '' }), '');
  assert.equal(getProviderModelMessage(code, copyright), '视频生成失败，请检查模型和参数');
});

test('智能超清只在缺少说明或说明等于错误码时补场景文案', () => {
  const code = 'SCENE_NOT_ENABLED';
  for (const message of [undefined, '', code]) {
    assert.equal(withSmartUpscaleErrorMessage({ code, message }).message, '智能超清场景尚未启用');
  }
  const error = Object.assign(new Error('请检查原图尺寸'), { code, requestId: 'server' });
  assert.equal(withSmartUpscaleErrorMessage(error), error);
  assert.equal(error.message, '请检查原图尺寸');
});

test('漫剧智能超清任务缺少公开说明时仍使用原场景映射', async () => {
  const { finishDramaShotMediaTask } = await import('../src/utils/DramaShotMediaTasks.js');
  const projectId = crypto.randomUUID();
  const shotId = crypto.randomUUID();
  const code = 'IMAGE_OPERATION_UNSUPPORTED';
  const calls = mockFetch([({ options }) => Response.json({
    id: crypto.randomUUID(), requestId: JSON.parse(options.body).requestId, projectId, itemId: shotId,
    action: 'shot_image_edit', state: 'failed', errorCode: code,
  })]);
  await assert.rejects(finishDramaShotMediaTask({
    projectId, episodeId: crypto.randomUUID(), ownerId: crypto.randomUUID(), shotId, type: 'image-edit',
    command: { baseRevision: 3, candidateId: crypto.randomUUID(), operation: 'smart_upscale',
      instruction: '提高细节', parameters: { size: '4K', aspect_ratio: '16:9' } },
    apply: async () => null,
  }), { code, taskTerminal: true, message: '智能超清场景不支持当前图片比例和画质组合' });
  assert.equal(calls.length, 1);
});

test('画布视频同步 400 把实际字数与上限传给节点和调用方，裸码走中文兜底', async t => {
  const code = 'VIDEO_INPUT_INVALID';
  const reason = '视频提示词共 5462 字，超出单次最高 5000 字上限（当前所选模型上限可能更低，请精简后重试）';
  const cases = [[reason, reason], [code, '视频参数或参考素材无效，请核对当前模式的要求'], ['SAFETY_BLOCKED', 'SAFETY_BLOCKED']];
  const { runner, data, calls } = await mount(t, [video('video')], [
    { items: [] }, ...cases.map(([message]) => () => Response.json({ error: { code, message } }, { status: 400 })),
  ]);
  for (const [, message] of cases) {
    await assert.rejects(runner.start('video', { operation: 'video.generate' }, { wait: true }), { code, status: 400, message });
    assert.equal(data('video').canvasExecution.status, 'failed');
    assert.equal(data('video').generationError, message);
  }
  assert.deepEqual(calls.map(call => call.options.method ?? 'GET'), ['GET', 'POST', 'POST', 'POST']);
});

test('视频轮询拒绝的节点、Toast 和 wait 均显示版权说明，只读原执行', async t => {
  const failed = refused('video');
  const queued = { ...failed, status: 'queued', errorCode: null, errorMessage: null };
  const { runner, data, calls, toasts } = await mount(t, [video('video')], [{ items: [] }, queued, failed]);
  const result = runner.start('video', { operation: failed.operation }, { wait: true });
  await flush();
  assert.equal(data('video').canvasExecution.status, 'queued');
  assert.equal(data('video').generationError, '');
  await assert.rejects(result, { message: copyright });
  assert.equal(data('video').generationError, copyright);
  assert.deepEqual(toasts, [{ type: 'error', message: copyright }]);
  assert.deepEqual(calls.map(call => call.options.method ?? 'GET'), ['GET', 'POST', 'GET']);
  assert.equal(calls[2].url, '/api/v1/canvases/' + canvasId + '/executions/' + failed.executionId);
});

test('缺少公开说明时，节点、Toast 及 wait 都保留中文映射，各自独立兜底', async t => {
  const failed = refused('video', { errorMessage: null });
  const { runner, data, toasts } = await mount(t, [video('video')], [
    { items: [] }, failed, refused('video', { errorMessage: null, errorCode: null }),
  ]);
  const run = () => runner.start('video', { operation: failed.operation }, { wait: true });
  const message = '视频生成失败，请检查模型和参数';
  await assert.rejects(run(), { message });
  assert.equal(data('video').generationError, message);
  assert.deepEqual(toasts, [{ type: 'error', message }]);
  await assert.rejects(run(), { message: '任务未完成，可返回节点核对原任务' });
  assert.equal(data('video').generationError, '任务未完成');
  assert.equal(toasts[1].message, '任务未完成');
});

test('未映射的失败、可恢复和未知任务保留节点操作提示，恢复成功后清空', async t => {
  const fields = { errorCode: 'UNMAPPED_TASK_ERROR', errorMessage: null };
  const failed = refused('failed', { ...fields, canRecover: true });
  const partial = refused('partial', { ...fields, status: 'partial', canRecover: true });
  const unknown = refused('unknown', { ...fields, status: 'unknown' });
  const succeeded = { ...failed, status: 'succeeded', errorCode: null, canRecover: false };
  const { data, runner, calls, toasts } = await mount(t, [video('failed'), video('partial'), video('unknown')], [
    { items: [failed, partial, unknown] }, succeeded,
  ]);
  for (const view of [failed, partial, unknown]) {
    assert.deepEqual(data(view.nodeId).canvasExecution, view);
    assert.equal(data(view.nodeId).generationError, '任务未完成');
  }
  await runner.control('failed', 'recover');
  assert.equal(calls[1].url, '/api/v1/canvases/' + canvasId + '/executions/' + failed.executionId + '/recover');
  assert.equal(data('failed').canvasExecution.status, 'succeeded');
  assert.equal(data('failed').generationError, '');
  assert.deepEqual(toasts, []);
});

test('跨页刷新只恢复每节点最新失败，已有更新批次或后续成功则忽略，不弹历史 Toast', async t => {
  const state = (...times) => ({ canvasNodeState: { batches: times.map(createdAt => ({ createdAt })) } });
  const latest = refused('latest');
  const { data, toasts, calls } = await mount(t, [
    video('latest', state(before, createdAt)), video('uploaded', state(before, after)), video('done'),
  ], [
    { items: [latest, refused('uploaded'), refused('done', { status: 'succeeded', errorCode: null, errorMessage: null })], nextCursor: 'more' },
    { items: [refused('latest', { createdAt: before, errorMessage: '更早的失败' }), refused('done', { createdAt: before })] },
  ]);
  assert.equal(data('latest').canvasExecution.executionId, latest.executionId);
  assert.equal(data('latest').generationError, copyright);
  assert.equal(data('uploaded').canvasExecution, undefined);
  assert.equal(data('done').canvasExecution, undefined);
  assert.equal(calls.length, 2);
  assert.deepEqual(toasts, []);
});

test('从真实详情结构恢复时按需读节点批次，跳过上传后的旧错，读失败不影响其余节点', async t => {
  const ids = ['manual', 'unavailable', 'earlier'];
  const states = ids.map(nodeId => ({
    nodeId, currentResultId: nodeId, currentResult: { resultId: nodeId, assetId: crypto.randomUUID() },
    outputVersion: 1, usedInputs: [],
  }));
  const nodes = restoreCanvasNodeStates(ids.map(id => video(id)), states);
  assert.deepEqual(nodes[0].data.canvasNodeState.batches, []);
  const { calls, data, toasts } = await mount(t, [...nodes, video('empty')], [
    { items: [...ids, 'empty'].map(id => refused(id)) },
    { batches: [{ createdAt: after }] },
    () => Response.json({ error: { code: 'CANVAS_NOT_FOUND', message: 'CANVAS_NOT_FOUND' } }, { status: 404 }),
    { batches: [{ createdAt: before }] },
  ]);
  assert.deepEqual(calls.slice(1).map(call => call.url), ids.map(id => '/api/v1/canvases/' + canvasId + '/nodes/' + id + '/results'));
  assert.ok(calls.every(call => (call.options.method ?? 'GET') === 'GET'));
  assert.equal(data('manual').canvasExecution, undefined);
  assert.equal(data('unavailable').canvasExecution, undefined);
  assert.equal(data('earlier').generationError, copyright);
  assert.equal(data('empty').generationError, copyright);
  assert.deepEqual(toasts, []);
});

test('迟到的历史批次不能解锁新提交，提交失联后继续拒绝重发', async t => {
  const history = deferred();
  const post = deferred();
  const { calls, data, runner, toasts } = await mount(t, [
    video('running', { canvasNodeState: { currentResultId: 'existing', batches: [], outputVersion: 1 } }),
  ], [
    { items: [refused('running')] }, () => history.promise, () => post.promise,
  ]);
  const start = () => runner.start('running', { operation: 'video.generate' });
  const submitted = start();
  await flush();
  assert.equal(data('running').submissionLocked, true);
  history.resolve(Response.json({ batches: [{ createdAt: before }] }));
  await flush();
  const locked = data('running').submissionLocked;
  post.reject(new TypeError('network'));
  await assert.rejects(submitted);
  assert.equal(locked, true);
  assert.equal(data('running').canvasExecution.status, 'submissionUnknown');
  await assert.rejects(start(), /核对当前节点/);
  assert.deepEqual(calls.map(call => call.options.method ?? 'GET'), ['GET', 'GET', 'POST']);
  assert.deepEqual(toasts, []);
});

test('等待批次期间用户已上传新结果，迟到的旧批次不再恢复失败', async t => {
  const history = deferred();
  const { data, setNodes, toasts } = await mount(t, [
    video('replaced', { canvasNodeState: { currentResultId: 'existing', outputVersion: 1, batches: [] } }),
  ], [{ items: [refused('replaced')] }, () => history.promise]);
  setNodes(() => [video('replaced', {
    canvasNodeState: { currentResultId: 'new', outputVersion: 2, batches: [{ createdAt: after }] },
  })]);
  history.resolve(Response.json({ batches: [{ createdAt: before }] }));
  await flush();
  assert.equal(data('replaced').canvasExecution, undefined);
  assert.deepEqual(toasts, []);
});

test('其他节点手动查询整张画布时，历史失败不能覆盖已开始的提交', async t => {
  const post = deferred();
  const { runner, data, calls, toasts } = await mount(t, [
    video('lost', { canvasExecution: { status: 'submissionUnknown' } }), video('submitting'),
  ], [{ items: [] }, () => post.promise, { items: [refused('submitting')] }]);
  const submitted = runner.start('submitting', { operation: 'video.generate' });
  await flush();
  await runner.control('lost', 'read');
  const locked = data('submitting').submissionLocked;
  post.reject(new TypeError('network'));
  await assert.rejects(submitted);
  assert.equal(locked, true);
  assert.equal(data('submitting').canvasExecution.status, 'submissionUnknown');
  assert.deepEqual(calls.map(call => call.options.method ?? 'GET'), ['GET', 'POST', 'GET']);
  assert.deepEqual(toasts.map(toast => toast.type), ['warning']);
});
