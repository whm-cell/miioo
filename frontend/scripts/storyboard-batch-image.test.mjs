import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { deferred, mockFetch, request, storage } from './lib/mio-contract-harness.mjs';
import { flush, hookFixture } from './lib/workbench-hook-harness.mjs';

const media = await import('../src/utils/DramaShotMediaTasks.js');
const { dramaCreationChanges, writeDramaPrompt } = await import('../src/utils/DramaShotFields.js');
const { addPendingTask, removePendingTask } = await import('../src/utils/taskPersistence.js');
const page = readFileSync(new URL('../src/pages/StoryboardPage.jsx', import.meta.url), 'utf8');
function block(from, to) {
  const start = page.indexOf(from);
  const end = page.indexOf(to, start);
  assert.ok(start >= 0 && end > start, from);
  return page.slice(start, end);
}

async function batchPage(t, count, apply, apiPatchDramaShot) {
  globalThis.localStorage = storage();
  const projectId = crypto.randomUUID(), episodeId = crypto.randomUUID(), ownerId = crypto.randomUUID();
  const shots = Array.from({ length: count }, (_, i) => ({ id: crypto.randomUUID(), revision: i + 1 }));
  const notices = [], busy = [];
  const noop = () => {};
  const hook = await hookFixture('../../src/hooks/useDramaShotMedia.js', 'useDramaShotMedia', {
    ...media, getAuthRequestSignal: request.getAuthRequestSignal, showGlobalToast: assert.fail,
  });
  t.after(() => hook.unmount());
  const shotMediaTasks = hook.render({ projectId, episodeId, ownerId, apply });
  await flush();
  const scope = {
    ...media, shotMediaTasks, projectId, generationEpisodeId: episodeId, ownerId, projectRatio: '16:9',
    archived: false, isGenerating: false, generatingImages: false, generatingVideos: false,
    setGeneratingImages: value => busy.push(value), setGeneratingVideos: value => busy.push(value),
    showToast: (...args) => notices.push(args),
    useCallback: fn => fn, captureGenerationScope: () => () => true, getAuthSessionGeneration: request.getAuthSessionGeneration,
    episodeSnapshot: { shots }, shotsRef: { current: shots.slice(0, 10) }, episodeSnapshotRef: { current: { shots } },
    shotWriteHeadsRef: { current: new Map() }, storyboardSaveQueuesRef: { current: new Map() },
    creationFormSaveTimersRef: { current: new Map() }, storyboardBindingSubjects: [], setShots: noop,
    publishEpisodeSnapshot: noop, invalidate: noop, K: { projectOverview: noop }, showGlobalToast: assert.fail,
    apiPatchDramaShot, writeDramaPrompt, dramaCreationChanges,
  };
  const actions = new Function(...Object.keys(scope), [
    block('  const queueShotMutation =', '  useEffect('),
    block('  async function generateShotVisual(', '  useEffect('),
    block('  async function startBatchVisual(', '  /* ── 批量下载模式'),
    'return { startBatchVisual, queueShotMutation, scheduleCreationFormSave };',
  ].join('\n'))(...Object.values(scope));
  return {
    ...actions, shots, notices, busy, projectId, episodeId, ownerId,
    episodeSnapshotRef: scope.episodeSnapshotRef, shotsRef: scope.shotsRef,
    run: () => actions.startBatchVisual('image', { model: 'test-image' }),
    records: () => media.getDramaShotMediaTasks(projectId, episodeId, ownerId),
  };
}

function receipt(projectId, itemId, requestId) {
  return { projectId, itemId, requestId, id: crypto.randomUUID(), action: 'shot_image', state: 'succeeded',
    output: [{ shotId: itemId, candidateIds: [crypto.randomUUID()] }] };
}

test('119 镜批量生图等回执落盘才放行，含未展开镜头，最大在途 5，逆序回读不串镜', async t => {
  const first = deferred();
  const gates = new Map();
  const completed = [];
  const batch = await batchPage(t, 119, async task => {
    const gate = deferred();
    gates.set(task.itemId, gate);
    await gate.promise;
    completed.push(task.itemId);
    return { id: task.output[0].candidateIds[0] };
  });
  let peak = 0;
  const calls = mockFetch(batch.shots.map(({ id }, index) => async call => {
    const records = batch.records();
    peak = Math.max(peak, records.length);
    assert.ok(records.every(record => record.shotId === id || record.mediaTaskId));
    if (index === 0) await first.promise;
    return Response.json(receipt(batch.projectId, id, JSON.parse(call.options.body).requestId), { status: 202 });
  }));
  const running = batch.run();
  await flush();
  assert.equal(calls.length, 1);
  first.resolve();
  await flush();
  assert.equal(gates.size, 5);
  for (let i = 0; i < batch.shots.length; i++) {
    assert.equal(calls.length, Math.min(i + 5, 119));
    const id = [...gates.keys()].at(-1);
    gates.get(id).resolve();
    gates.delete(id);
    await flush();
  }
  await running;
  assert.equal(peak, 5);
  assert.equal(new Set(completed).size, 119);
  assert.deepEqual(calls.map(({ url, options }) => [url, options.method, JSON.parse(options.body).baseRevision]),
    batch.shots.map(shot => [`/api/v1/drama-shots/${shot.id}/image-generations`, 'POST', shot.revision]));
  assert.deepEqual(batch.records(), []);
  assert.deepEqual(batch.busy, [true, false]);
  assert.deepEqual(batch.notices, [['已生成 119 个，失败 0 个，结果待确认 0 个', 'success']]);
});

test('119 镜排队期间整集快照和可见行分别更新，可见行优先，未展开镜头取最新修订', async t => {
  const batch = await batchPage(t, 119, task => task.output[0]);
  const calls = mockFetch(batch.shots.map(({ id }, index) => call => {
    if (index === 0) {
      batch.episodeSnapshotRef.current = {
        shots: batch.shots.map(shot => ({ ...shot, revision: shot.revision + 100 })),
      };
    }
    if (index === 1) {
      batch.shotsRef.current = batch.shotsRef.current.map(shot => ({ ...shot, revision: shot.revision + 200 }));
    }
    if (index === 9) {
      batch.episodeSnapshotRef.current = {
        shots: batch.shots.map(shot => ({ ...shot, revision: shot.revision + 300 })),
      };
    }
    return Response.json(receipt(batch.projectId, id, JSON.parse(call.options.body).requestId));
  }));
  await batch.run();
  const revisions = calls.map(call => JSON.parse(call.options.body).baseRevision);
  assert.deepEqual(revisions.slice(0, 10), [1, 2, 203, 204, 205, 206, 207, 208, 209, 210]);
  assert.deepEqual(revisions.slice(10), batch.shots.slice(10).map(shot => shot.revision + 300));
  assert.deepEqual(batch.records(), []);
});

test('批量生图逐镜等待排队和防抖保存，使用已落盘但尚未渲染的修订号', async t => {
  const saving = deferred(), patches = [];
  const batch = await batchPage(t, 2, task => task.output[0], async (id, patch) => {
    patches.push([id, patch.baseRevision, patch.fields.creationForm.imagePromptOverride]);
    return { revision: patch.baseRevision + 1, creationForm: patch.fields.creationForm };
  });
  const [a, b] = batch.shots;
  const calls = mockFetch(batch.shots.map(({ id }) => call =>
    Response.json(receipt(batch.projectId, id, JSON.parse(call.options.body).requestId))));
  void batch.queueShotMutation(a, () => saving.promise);
  batch.scheduleCreationFormSave(a, { image: { promptOverride: '第一镜' } });
  const running = batch.run();
  await batch.queueShotMutation(b, async () => ({ revision: 8 }));
  await flush();
  assert.equal(calls.length, 0);
  saving.resolve({ revision: 4 });
  await running;
  assert.deepEqual(patches, [[a.id, 4, '第一镜']]);
  assert.deepEqual(calls.map(call => JSON.parse(call.options.body).baseRevision), [5, 8]);
  assert.deepEqual(batch.records(), []);
});

function savePendingImage(batch, task) {
  addPendingTask(batch.projectId, {
    ownerId: batch.ownerId, episodeId: batch.episodeId, shotId: task.itemId, type: 'image', taskId: task.requestId,
    mediaInput: { requestId: task.requestId, baseRevision: 1 }, mediaTaskId: task.id,
  });
}

test('批量生图只恢复原任务，等待期间其他镜头已清理回执时不重新生成', async t => {
  const first = deferred();
  const batch = await batchPage(t, 3, task => task.output[0]);
  const [a, b] = batch.shots.map(shot => receipt(batch.projectId, shot.id, crypto.randomUUID()));
  for (const task of [a, b]) savePendingImage(batch, task);
  const calls = mockFetch([async () => { await first.promise; return Response.json(a); }]);
  const running = batch.run();
  await flush();
  removePendingTask(batch.projectId, b.requestId, batch.ownerId);
  first.resolve();
  await running;
  assert.deepEqual(calls.map(call => call.url), [`/api/v1/drama-projects/${batch.projectId}/tasks/${a.id}`]);
  assert.deepEqual(batch.records(), []);
  assert.deepEqual(batch.notices, [['已生成 1 个，失败 0 个，结果待确认 0 个', 'success']]);
});

test('原生图任务明确失败时仍计入本次恢复的失败数', async t => {
  const batch = await batchPage(t, 2, () => null);
  const task = receipt(batch.projectId, batch.shots[0].id, crypto.randomUUID());
  savePendingImage(batch, task);
  batch.shots[0].shotNumber = 7;
  const calls = mockFetch([{ ...task, state: 'failed', errorMessage: '任务失败',
    output: [{ shotId: task.itemId, status: 'failed', errorCode: 'IMAGE_REJECTED', errorMessage: '请更换参考图' }] }]);
  await batch.run();
  assert.deepEqual(calls.map(call => call.url), [`/api/v1/drama-projects/${batch.projectId}/tasks/${task.id}`]);
  assert.deepEqual(batch.records(), []);
  assert.deepEqual(batch.notices.at(-1), ['已生成 0 个，失败 1 个，结果待确认 0 个；镜头 7：请更换参考图', 'warning', { compact: true }]);
});

test('待确认只汇总 503 公开说明，不汇总裸码映射、缺说明的兜底或其他状态', async t => {
  const cases = [
    [503, 'UPSTREAM_UNAVAILABLE', '服务容量不足，请稍后查询'],
    [503, 'MATERIAL_VERIFICATION_UNAVAILABLE', 'MATERIAL_VERIFICATION_UNAVAILABLE'],
    [503, 'MATERIAL_VERIFICATION_UNAVAILABLE', undefined],
    [503, 'UPSTREAM_UNAVAILABLE', 'UPSTREAM_UNAVAILABLE'],
    [503, undefined, undefined],
    [502, 'UPSTREAM_UNAVAILABLE', '网关未返回结果'],
  ];
  const batch = await batchPage(t, cases.length, assert.fail);
  batch.shots.forEach((shot, i) => { shot.shotNumber = i + 1; });
  const calls = mockFetch(cases.map(([status, code, message]) => () =>
    Response.json({ error: { code, message } }, { status })));
  await batch.run();
  assert.equal(calls.length, cases.length);
  assert.equal(batch.records().length, cases.length);
  assert.deepEqual(batch.notices, [
    ['服务容量不足，请稍后查询', 'error', { compact: true }],
    ['网关未返回结果', 'error', { compact: true }],
    ['已生成 0 个，失败 0 个，结果待确认 6 个；镜头 1：服务容量不足，请稍后查询', 'warning', { compact: true }],
  ]);
});

test('批量生成的终态冲突与本地参数校验均按镜号汇总，且不保留待确认项', async t => {
  const batch = await batchPage(t, 1, () => null);
  const [shot] = batch.shots;
  shot.shotNumber = 5;
  const task = receipt(batch.projectId, shot.id, crypto.randomUUID());
  savePendingImage(batch, task);
  const calls = mockFetch([{ ...task, state: 'conflicted', errorMessage: '旧说明', output: null }]);
  await batch.run();
  assert.deepEqual(batch.notices.at(-1), ['已生成 0 个，失败 1 个，结果待确认 0 个；镜头 5：分镜图像期间内容已变更，请刷新后检查',
    'warning', { compact: true }]);
  assert.deepEqual(batch.records(), []);
  await batch.startBatchVisual('image', { model: 'test-image', inputReferences: [{ contentType: 'image/png' }],
    imageParameters: { allowedInputImageTypes: ['image/jpeg'] } });
  assert.equal(calls.length, 1);
  assert.deepEqual(batch.records(), []);
  assert.deepEqual(batch.notices.at(-1), ['已生成 0 个，失败 1 个，结果待确认 0 个；镜头 5：当前模型不支持 PNG',
    'warning', { compact: true }]);
});

test('多镜头素材预检 503 保留原请求，每条说明均可从同一条紧凑汇总查看', async t => {
  const batch = await batchPage(t, 5, assert.fail);
  const failures = batch.shots.map((shot, index) => {
    shot.shotNumber = index + 1;
    const requestId = crypto.randomUUID();
    addPendingTask(batch.projectId, {
      ownerId: batch.ownerId, episodeId: batch.episodeId, shotId: shot.id, type: 'video', taskId: requestId,
      mediaInput: { requestId, baseRevision: 1, modelRef: 'onelink:model:test',
        expectedCapabilitiesVersion: 'v1', parameters: { mode: 'full' } },
    });
    return { requestId, message: '素材所属账号无法访问' + String(index + 1).repeat(300) };
  });
  const calls = mockFetch(failures.map(({ message }) => () => Response.json({
    error: { code: 'MATERIAL_VERIFICATION_UNAVAILABLE', message },
  }, { status: 503 })));
  await batch.startBatchVisual('video', {});
  assert.deepEqual(calls.map(call => JSON.parse(call.options.body).requestId), failures.map(failure => failure.requestId));
  assert.equal(batch.records().length, failures.length);
  assert.deepEqual(batch.notices.slice(0, -1), failures.map(({ message }) => [message, 'error', { compact: true }]));
  const [summary, level, options] = batch.notices.at(-1);
  assert.equal(level, 'warning');
  assert.equal(options.compact, true);
  assert.ok(summary.startsWith('已生成 0 个，失败 0 个，结果待确认 5 个'));
  for (const [index, { message }] of failures.entries()) assert.ok(summary.includes('镜头 ' + (index + 1) + '：' + message));
});
