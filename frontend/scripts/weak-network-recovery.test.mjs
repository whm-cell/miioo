import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mockFetch, storage } from './lib/mio-contract-harness.mjs';
import { addPendingTask, removePendingTask } from '../src/utils/taskPersistence.js';
import { dramaCompleted } from '../src/api/dramaRequest.js';
import { test } from 'node:test';
import { SourceTextModule, SyntheticModule, runInNewContext } from 'node:vm';
import { mergeStoryboardMediaItems } from '../src/utils/storyboardMediaDedup.js';
import { createProjectSaveQueue, applyProjectSave } from '../src/utils/ProjectSaveQueue.js';
import { createStoryboardGenerationTracker } from '../src/utils/StoryboardGenerationTracker.js';

const { finishDramaShotMediaTask, getDramaShotMediaTasks } = await import('../src/utils/DramaShotMediaTasks.js');

const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};
const flush = () => new Promise((resolve) => setImmediate(resolve));

async function loadHook(path, react) {
  const module = new SourceTextModule(readFileSync(new URL(path, import.meta.url), 'utf8'));
  await module.link(() => new SyntheticModule(Object.keys(react), function () {
    for (const [key, value] of Object.entries(react)) this.setExport(key, value);
  }));
  await module.evaluate();
  return module.namespace;
}

test('最新读取生效，旧响应与卸载后响应失效', async () => {
  let cleanup;
  const hook = await loadHook('../src/hooks/useLatestRequest.js', {
    useRef: (value) => ({ current: value }),
    useCallback: (fn) => fn,
    useEffect: (effect) => { cleanup = effect(); },
  });
  const begin = hook.default();
  const old = begin();
  const latest = begin();
  assert.equal(old(), false);
  assert.equal(latest(), true);
  cleanup();
  assert.equal(latest(), false);
});

test('project saves serialize per project and recover after failure', async () => {
  const enqueue = createProjectSaveQueue();
  const first = deferred();
  const calls = [];
  const a = enqueue('a', () => { calls.push('a1'); return first.promise; });
  const failure = assert.rejects(a);
  const b = enqueue('a', () => calls.push('a2'));
  await enqueue('b', () => calls.push('b'));
  assert.deepEqual(calls, ['a1', 'b']);
  first.reject(new Error('offline'));
  await failure;
  await b;
  assert.deepEqual(calls, ['a1', 'b', 'a2']);
});

test('late project save cannot change another project or reopen a closed project', () => {
  const b = { id: 'b', name: 'B' };
  assert.equal(applyProjectSave(b, 'a', { name: 'A' }), b);
  assert.equal(applyProjectSave(null, 'a', { name: 'A' }), null);
  assert.deepEqual(applyProjectSave({ id: 'a' }, 'a', { name: 'A' }), { id: 'a', name: 'A' });
});

function restoredTask(type, id = 'task', fields = {}) {
  const storyboard = type === 'storyboard';
  return { id, projectId: 'p', state: 'succeeded', action: storyboard ? 'storyboard_generate' : `shot_${type}`,
    itemId: storyboard ? 'e' : 'shot', output: storyboard ? null : [{ shotId: 'shot', candidateIds: [`${id}-candidate`] }],
    ...fields };
}

async function recovery(type, fetchTask, options = {}) {
  const cleanups = [];
  const removed = [];
  const recovered = [];
  const queries = [];
  const notices = [];
  const task = { taskId: 'task', shotId: 'shot', type, ownerId: 'owner' };
  const history = { image: options.history ?? {}, video: options.history ?? {} };
  const generating = { image: new Set(), video: new Set() };
  const removedCandidates = [];
  const updateHistory = (media) => (update) => { history[media] = update(history[media]); };
  const updateGenerating = (media) => (update) => { generating[media] = update(generating[media]); };
  const beginMediaTask = createStoryboardGenerationTracker({
    image: updateGenerating('image'), video: updateGenerating('video'),
  });
  const dependencies = {
    '../api/dramaRequest.js': { dramaCompleted },
    react: { useRef: (value) => ({ current: value }), useEffect: (effect) => { cleanups.push(effect()); } },
    '../api/subject.js': { apiGetScriptTask: (projectId, taskId) => {
      queries.push([projectId, taskId]);
      return fetchTask(taskId);
    } },
    '../components/storyboard/storyboardControlUtils': { getEpisodeId: (episode) => episode.id },
    '../utils/taskPersistence': {
      getPendingTasks: () => {
        if (options.readError) throw new Error('任务记录读取失败');
        return options.tasks?.map((task) => ({ ownerId: 'owner', ...task })) ?? [task];
      },
      removePendingTask: (...args) => {
        if (options.removeError) throw new Error('任务记录清理失败');
        removed.push(args);
      },
    },
  };
  const module = new SourceTextModule(readFileSync(new URL('../src/hooks/useStoryboardTaskRecovery.js', import.meta.url), 'utf8'));
  await module.link((name) => {
    const exports = dependencies[name];
    return new SyntheticModule(Object.keys(exports), function () {
      for (const [key, value] of Object.entries(exports)) this.setExport(key, value);
    });
  });
  await module.evaluate();
  const noop = () => {};
  module.namespace.default({
    projectId: 'p', episode: { id: 'e' }, pollTask: options.pollTask ?? fetchTask,
    ownerId: 'owner', captureGenerationScope: () => options.isCurrent ?? (() => true),
    showToast: (...args) => notices.push(args),
    setIsGenerating: noop, setEpisodeGenerationError: noop,
    beginMediaTask,
    addPendingCandidate: noop, removePendingCandidate: (...args) => removedCandidates.push(args),
    setGenVideoHistoryMap: updateHistory('video'), setGenImageHistoryMap: updateHistory('image'),
    onStoryboardRecovered: (...args) => recovered.push(args),
    onMediaRecovered: (receipt, isCurrent) => { recovered.push(receipt); return options.onMediaRecovered?.(receipt, isCurrent); },
  });
  return { removed, recovered, notices, queries, history, generating, removedCandidates, beginMediaTask, leave: () => cleanups.forEach((cleanup) => cleanup?.()) };
}

const uuid = value => `a0000000-0000-4000-8000-${String(value).padStart(12, '0')}`;
const native = { projectId: uuid(1), episodeId: uuid(2), ownerId: uuid(3), shotId: uuid(4) };
const mediaTaskId = uuid(5), candidateId = uuid(6), secondShotId = uuid(7);
const command = { baseRevision: 1, modelRef: 'onelink:model:test' };
const mediaResult = (shotId, type, requestId, extra = {}) => ({
  id: mediaTaskId, ...native, itemId: shotId, action: `shot_${type}`, requestId,
  state: 'succeeded', modelRef: command.modelRef, output: [{ shotId, candidateIds: [candidateId] }], ...extra,
});
const requestIdOf = ({ options }) => JSON.parse(options.body).requestId;

function initializeMediaStorage() { globalThis.localStorage = storage(); }

function batchGeneration(type, generate, overrides = {}) {
  const source = readFileSync(new URL('../src/pages/StoryboardPage.jsx', import.meta.url), 'utf8');
  const start = source.indexOf('  async function startBatchVisual(');
  const end = source.indexOf('\n  /* ── 批量下载模式', start);
  const notices = [];
  const noop = () => {};
  const execute = runInNewContext(`${source.slice(start, end)}; startBatchVisual`, {
    projectId: native.projectId, generationEpisodeId: native.episodeId, ownerId: native.ownerId,
    shots: [{ id: native.shotId }], episodeSnapshot: null, videoModels: [], archived: false,
    generatingImages: false, generatingVideos: false, isGenerating: false,
    setGeneratingImages: noop, setGeneratingVideos: noop, captureGenerationScope: () => () => true,
    getDramaShotMediaTasks, chooseBatchStoryboardVideoMode: () => 'full',
    showToast: (...entry) => notices.push(entry),
    generateShotVisual: async (shot, mediaType, _params, { propagateError = false, onAccepted } = {}) => {
      try { return (await generate(shot.id, mediaType, onAccepted))?.view ?? null; }
      catch (error) {
        if (propagateError) throw error;
        notices.push([error.message, 'error']);
        return null;
      }
    },
    ...overrides,
  });
  return { run: () => execute(type, {}), notices };
}

test('分镜生成独立透传回执通知和错误传播选项', async () => {
  const source = readFileSync(new URL('../src/pages/StoryboardPage.jsx', import.meta.url), 'utf8');
  const start = source.indexOf('  async function generateShotVisual(');
  const end = source.indexOf('\n  useEffect(', start);
  const calls = [];
  const generate = runInNewContext(`${source.slice(start, end)}; generateShotVisual`, {
    archived: false,
    isGenerating: false,
    shotMediaTasks: { run: async (_shotId, _type, _prepare, options) => { calls.push(options); } },
  });
  const shot = { id: native.shotId };
  const onAccepted = () => {};
  await generate(shot, 'video', {}, { onAccepted });
  await generate(shot, 'video', {}, { propagateError: true });
  assert.deepEqual(calls.map(options => [options.propagateError, options.onAccepted]), [[false, onAccepted], [true, undefined]]);
});

test('批量视频等回执落盘后填满五路，结束一路即补位，离页保留其余五路原归属', async t => {
  initializeMediaStorage();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const controller = new AbortController();
  const shots = Array.from({ length: 7 }, (_, index) => ({ id: uuid(20 + index) }));
  const firstReceipt = deferred();
  const polls = shots.map(() => deferred());
  const submissions = [];
  const reads = [];
  const active = new Set();
  let peak = 0;
  const respond = async call => {
    if (call.options.method === 'POST') {
      const index = submissions.length;
      const { id: shotId } = shots[index];
      assert.equal(call.url, `/api/v1/drama-shots/${shotId}/video-generations`);
      const receipt = mediaResult(shotId, 'video', requestIdOf(call), { id: uuid(40 + index), state: 'running' });
      submissions.push(receipt);
      if (index === 0) await firstReceipt.promise;
      return Response.json(receipt, { status: 202 });
    }
    const index = submissions.findIndex(({ id }) => call.url.endsWith(`/${id}`));
    assert.notEqual(index, -1);
    reads.push(index);
    await polls[index].promise;
    return Response.json({ ...submissions[index], state: 'succeeded' });
  };
  const calls = mockFetch(Array.from({ length: 14 }, () => respond));
  const busy = [];
  const updates = [];
  const execution = batchGeneration('video', async (shotId, type, onAccepted) => {
    active.add(shotId);
    peak = Math.max(peak, active.size);
    try {
      return await finishDramaShotMediaTask({ ...native, shotId, type, command, onAccepted, signal: controller.signal,
        apply: task => { updates.push(task.itemId); return { id: candidateId }; },
      });
    } finally {
      active.delete(shotId);
    }
  }, { shots, captureGenerationScope: () => () => !controller.signal.aborted, setGeneratingVideos: value => busy.push(value) });
  const running = execution.run();
  try {
    await flush();
    assert.equal(calls.length, 1);
    assert.equal(active.size, 1);
    firstReceipt.resolve();
    await flush();
    assert.equal(submissions.length, 5);
    assert.equal(active.size, 5);

    t.mock.timers.tick(2500);
    await flush();
    assert.deepEqual(reads, [0, 1, 2, 3, 4]);
    polls[2].resolve();
    await flush();
    assert.equal(submissions.length, 6);
    assert.equal(active.size, 5);
    assert.deepEqual(updates, [shots[2].id]);
  } finally {
    controller.abort();
    firstReceipt.resolve();
    polls.forEach(poll => poll.resolve());
    await running;
  }
  assert.equal(peak, 5);
  assert.equal(active.size, 0);
  assert.equal(calls.length, 11);
  assert.equal(submissions.length, 6);
  const retained = submissions.filter((_, index) => index !== 2);
  const records = getDramaShotMediaTasks(native.projectId, native.episodeId, native.ownerId);
  assert.deepEqual(records.map(({ episodeId, ownerId, shotId, mediaTaskId, mediaInput }) => [episodeId, ownerId, shotId, mediaTaskId, mediaInput.requestId]),
    retained.map(receipt => [native.episodeId, native.ownerId, receipt.itemId, receipt.id, receipt.requestId]));
  assert.deepEqual(updates, [shots[2].id]);
  assert.deepEqual(busy, [true]);
  assert.deepEqual(execution.notices, []);
});

function mediaSnapshotReadback({ waitForCandidate, initialSet, single = false, firstTask, runFirst, pageSize = 20 } = {}) {
  const source = readFileSync(new URL('../src/pages/StoryboardPage.jsx', import.meta.url), 'utf8');
  const slice = (from, to) => {
    const start = source.indexOf(from);
    return source.slice(start, source.indexOf(to, start));
  };
  const pendingReads = [deferred(), deferred(), deferred()];
  const [firstRead, secondRead, extraRead] = pendingReads;
  const controller = new AbortController();
  const snapshots = [];
  const readback = [];
  const reads = [];
  const shotsRef = { current: [] };
  const firstCandidates = [{ id: candidateId }, { id: uuid(14), is_finalized: true }];
  let candidateMediaMap = {}, finalizedMediaMap = {}, mediaLoadingMap = {};
  let snapshotState, currentKey, currentVisit, cleanupScope;
  const noop = () => {};
  const { apply, applySnapshot, episodeSnapshotRef, episodeReadVersion, publishEpisodeSnapshot, registerScope, mediaReadOrder } = runInNewContext([
    slice('function areStoryboardValuesEqual(', '\nfunction needsLiveMaterialPreview('),
    slice('  const [episodeSnapshot, setEpisodeSnapshot]', '\n  const generatingEpisodeRef'),
    `function registerScope(ownerId, projectId, generationEpisodeId) { ${slice('  const generationViewKey =', '\n  const [previousGenerationViewKey,')} }`,
    slice('function fallbackCandidates(', '\n  function loadMoreShots('),
    slice('  const refreshCandidateForShot =', '\n  async function saveCandidateMedia('),
    slice('  const publishStoryboard =', '\n  const shotMediaTasks = useDramaShotMedia('),
    slice('  const shotMediaTasks = useDramaShotMedia(', '\n  async function editShotVideo('),
    '({ apply: shotMediaTasks, applySnapshot: applyEpisodeStoryboard, episodeSnapshotRef, episodeReadVersion, publishEpisodeSnapshot, registerScope, mediaReadOrder })',
  ].join('\n'), {
    projectId: native.projectId, generationEpisodeId: native.episodeId, ownerId: native.ownerId,
    DOMException, useDramaShotMedia: options => options.apply,
    useRef: current => ({ current }),
    useState: initial => {
      snapshotState = initial;
      return [initial, snapshot => {
        snapshotState = snapshot;
        if (snapshot) snapshots.push(snapshot.set.revision);
      }];
    },
    useLayoutEffect: (bind, [key]) => {
      if (currentKey === key) return;
      cleanupScope?.();
      currentKey = key;
      currentVisit = {};
      cleanupScope = bind();
    },
    useCallback: callback => callback, isBackendStoryboardId: Boolean,
    captureGenerationScope: () => {
      const visit = currentVisit;
      return () => visit === currentVisit && !controller.signal.aborted;
    },
    mediaRequestVersionRef: { current: new Map() }, finalizationPendingRef: { current: new Set() }, shotWriteHeadsRef: { current: new Map() },
    dramaFinalizedCandidates: items => items.filter(item => item.is_finalized),
    setCandidateMediaMap: update => { candidateMediaMap = update(candidateMediaMap); },
    setFinalizedMediaMap: update => { finalizedMediaMap = update(finalizedMediaMap); },
    setMediaLoadingMap: update => { mediaLoadingMap = update(mediaLoadingMap); },
    STORYBOARD_PAGE_SIZE: pageSize, shotsRef, getLatestShot: id => shotsRef.current.find(shot => shot.id === id),
    apiGetDramaStoryboard: (episodeId, { setId }) => {
      reads.push({ episodeId, setId });
      return pendingReads.shift().promise;
    },
    apiResolveDramaStoryboardChanges: async (_projectId, _episodeId, snapshot) => ({
      snapshot,
      candidates: Object.fromEntries(snapshot.shots.slice(0, pageSize).map(shot => [shot.id,
        shot.id === secondShotId ? [{ id: uuid(11) }] : snapshot.set.revision === 3 ? [] : firstCandidates,
      ])),
    }),
    apiListDramaShotCandidatesBatch: async (_projectId, ids) => Object.fromEntries(
      ids.map(id => [id, id === secondShotId ? [{ id: uuid(11) }] : firstCandidates])),

    prepareShotView: shot => shot, setShots: noop, hydrateCreationForms: noop,
    setLoadedEpisodeDataKey: noop, setHasLoadedEpisodeData: noop, setIsLoadingEpisode: noop, setStoryboardLoadError: noop,
    apiListStoryboardMediaCandidates: async (_projectId, shotId, { signal } = {}) => {
      if (shotId === secondShotId) return [{ id: uuid(11) }];
      if (signal) {
        assert.equal(signal, controller.signal);
        readback.push(shotId);
        await waitForCandidate;
      }
      return firstCandidates;
    },
  });
  const visit = (scope = {}) => registerScope(scope.ownerId ?? native.ownerId, scope.projectId ?? native.projectId, scope.episodeId ?? native.episodeId);
  visit();
  if (initialSet) {
    publishEpisodeSnapshot({ set: initialSet, shots: [{ id: native.shotId }], episodeId: native.episodeId });
    snapshots.length = 0;
  }
  const { signal } = controller;
  const first = runFirst ? runFirst(task => apply(task, signal))
    : apply(firstTask ?? mediaResult(native.shotId, 'video', uuid(12)), signal);
  const startSecond = () => {
    // 独立批次的迟到保护。并发加入同一批的网络计数另由分镜增量用例覆盖。
    mediaReadOrder.current.pending.clear();
    return apply(mediaResult(secondShotId, 'video', uuid(13), {
      output: [{ shotId: secondShotId, candidateIds: [uuid(11)] }],
    }), signal);
  };
  const second = single ? undefined : startSecond();
  const snapshot = revision => ({ set: { id: uuid(15), revision }, shots: [{ id: native.shotId }, { id: secondShotId }] });
  const candidates = (shotId = native.shotId) => candidateMediaMap[shotId];
  const finalized = () => finalizedMediaMap[native.shotId];
  const view = () => episodeSnapshotRef.current && { set: episodeSnapshotRef.current.set, shots: shotsRef.current };
  const restore = restored => applySnapshot(restored, native.episodeId);
  return { first, second, startSecond, firstRead, secondRead, extraRead, snapshot, snapshots, reads, readback,
    episodeReadVersion, candidates, finalized, firstCandidates, controller, view, restore, visit,
    currentSnapshot: () => episodeSnapshotRef.current, renderedSnapshot: () => snapshotState,
  };
}

test('较早的视频快照迟到时将单镜候选填入当前页面，保留已应用的新快照', async () => {
  const { first, second, firstRead, secondRead, snapshot, snapshots, readback, candidates, finalized, firstCandidates } = mediaSnapshotReadback();
  secondRead.resolve(snapshot(3));
  assert.equal((await second).id, uuid(11));
  assert.equal(candidates().length, 0);
  firstRead.resolve(snapshot(2));
  assert.equal((await first).id, candidateId);
  assert.deepEqual(candidates(), firstCandidates);
  assert.deepEqual(finalized(), [firstCandidates[1]]);
  assert.deepEqual(snapshots, [3]);
  assert.deepEqual(readback, [native.shotId]);
});

test('单镜候选查询期间离页，迟到结果不更新候选列表', async () => {
  const reply = deferred();
  const { first, second, firstRead, secondRead, snapshot, controller, candidates, readback } = mediaSnapshotReadback({ waitForCandidate: reply.promise });
  secondRead.resolve(snapshot(3));
  await second;
  firstRead.resolve(snapshot(2));
  await flush();
  assert.deepEqual(readback, [native.shotId]);
  controller.abort();
  reply.resolve();
  await assert.rejects(first, { name: 'AbortError' });
  assert.equal(candidates().length, 0);
});

test('较新的视频快照读取失败时，较早成功的快照仍可应用，页面加载版本不提前失效', async () => {
  const { first, second, firstRead, secondRead, snapshot, snapshots, readback, episodeReadVersion } = mediaSnapshotReadback();
  const failed = assert.rejects(second, /整集暂不可读/);
  secondRead.reject(new Error('整集暂不可读'));
  await failed;
  assert.equal(episodeReadVersion.current, 0);
  firstRead.resolve(snapshot(2));
  assert.equal((await first).id, candidateId);
  assert.deepEqual(snapshots, [2]);
  assert.deepEqual(readback, []);
  assert.equal(episodeReadVersion.current, 1);
});

test('发起顺序与取样顺序相反时，同一分镜集的修订号仍只向前', async () => {
  const { first, second, firstRead, secondRead, snapshot, snapshots } = mediaSnapshotReadback();
  secondRead.resolve(snapshot(2));
  assert.equal((await second).id, uuid(11));
  firstRead.resolve(snapshot(4));
  assert.equal((await first).id, candidateId);
  assert.deepEqual(snapshots, [2, 4]);

  const next = mediaSnapshotReadback();
  next.firstRead.resolve(next.snapshot(4));
  assert.equal((await next.first).id, candidateId);
  next.secondRead.resolve(next.snapshot(2));
  assert.equal((await next.second).id, uuid(11));
  assert.deepEqual(next.snapshots, [4]);
});

test('同集恢复另一分镜集后，迟到视频快照保留恢复版本及其可见候选', async () => {
  const initialSet = { id: uuid(15), revision: 5 };
  const restoredSet = { id: uuid(16), revision: 1 };
  const restored = { set: restoredSet, shots: [{ id: secondShotId }] };
  const { first, firstRead, restore, view, candidates, snapshots } = mediaSnapshotReadback({ initialSet, single: true });
  await restore(restored);
  assert.deepEqual(candidates(secondShotId), [{ id: uuid(11) }]);

  firstRead.resolve({ set: { ...initialSet, revision: 6 }, shots: [{ id: native.shotId }] });
  assert.equal((await first).id, candidateId);
  assert.deepEqual(view(), restored);
  assert.deepEqual(candidates(secondShotId), [{ id: uuid(11) }]);
  assert.deepEqual(snapshots, [restoredSet.revision]);
});

test('切集后同步清空当前快照和页面状态，旧回读即使尚未收到取消也不能写入', async () => {
  const initialSet = { id: uuid(15), revision: 5 };
  const { first, firstRead, visit, snapshot, currentSnapshot, renderedSnapshot, controller, candidates } = mediaSnapshotReadback({ initialSet, single: true });
  assert.equal(currentSnapshot(), renderedSnapshot());
  assert.equal(currentSnapshot().set, initialSet);
  visit({ episodeId: uuid(18) });
  assert.equal(currentSnapshot(), null);
  assert.equal(renderedSnapshot(), null);
  assert.equal(controller.signal.aborted, false);

  firstRead.resolve(snapshot(6));
  await assert.rejects(first, { name: 'AbortError' });
  assert.equal(currentSnapshot(), null);
  assert.equal(renderedSnapshot(), null);
  assert.equal(candidates(), undefined);
});

const audioRequestId = uuid(70);
const audioTask = mediaResult(native.shotId, 'audio', audioRequestId, {
  output: [{ shotId: native.shotId, status: 'succeeded', lines: [{ dialogueIndex: 0, speed: 1 }] }],
});
const clip = { id: uuid(71), assetId: uuid(72), dialogueIndex: 0 };
const audioUrl = 'blob:readback-audio';

function snapshotWithNarration(snapshot, revision, hasResult) {
  const current = snapshot(revision);
  return { ...current, shots: [current.shots[1], {
    ...current.shots[0], revision: 2, audioClips: hasResult ? [clip] : [],
    narration: { segments: [{ lines: '配音回读', audioUrl: hasResult ? audioUrl : undefined }] },
  }] };
}

for (const offscreen of [false, true]) {
  test(`无候选或片段编号的回执补读${offscreen ? '尚未分页' : '可见'}镜头的音频`, async () => {
    const page = mediaSnapshotReadback({ firstTask: audioTask, pageSize: offscreen ? 1 : 20 });
    page.secondRead.resolve(snapshotWithNarration(page.snapshot, 3, false));
    await page.second;
    page.firstRead.resolve(snapshotWithNarration(page.snapshot, 2, true));
    await flush();
    assert.deepEqual(page.reads.map(({ setId }) => setId), [undefined, undefined, uuid(15)]);

    page.extraRead.resolve(snapshotWithNarration(page.snapshot, 4, true));
    await page.first;
    const applied = page.renderedSnapshot().shots.find(shot => shot.id === native.shotId);
    assert.equal(applied.audioClips[0].id, clip.id);
    assert.equal(applied.narration.segments[0].audioUrl, audioUrl);
    const visible = page.view().shots.find(shot => shot.id === native.shotId);
    if (offscreen) assert.equal(visible, undefined);
    else assert.equal(visible.narration.segments[0].audioUrl, audioUrl);
    assert.equal(page.currentSnapshot(), page.renderedSnapshot());
    assert.deepEqual(page.snapshots, [3, 4]);
  });
}

test('无候选编号的快照已正常应用时直接使用回读结果', async () => {
  const page = mediaSnapshotReadback({ firstTask: audioTask, single: true });
  page.firstRead.resolve(snapshotWithNarration(page.snapshot, 3, true));
  await page.first;
  assert.equal(page.reads.length, 1);
  assert.deepEqual(page.snapshots, [3]);
  assert.equal(page.view().shots.find(shot => shot.id === native.shotId).narration.segments[0].audioUrl, audioUrl);
});

test('恢复另一分镜集后，无候选编号的旧回执保留已恢复的分镜数据', async () => {
  const page = mediaSnapshotReadback({ firstTask: audioTask, initialSet: { id: uuid(15), revision: 5 }, single: true });
  const restored = { set: { id: uuid(16), revision: 1 }, shots: [{ id: secondShotId }] };
  await page.restore(restored);
  page.firstRead.resolve(snapshotWithNarration(page.snapshot, 6, true));
  await page.first;
  assert.equal(page.reads.length, 1);
  assert.deepEqual(page.view(), restored);
});

for (const covered of [false, true]) {
  const description = covered ? '较新快照已包含无候选编号的补读结果时正常清理回执'
    : '无候选编号结果补读落后且当前快照仍缺少音频时保留任务回执';
  test(description, async () => {
    initializeMediaStorage();
    addPendingTask(native.projectId, { ...native, type: 'audio', taskId: audioRequestId, mediaTaskId,
      mediaInput: { ...command, requestId: audioRequestId },
    });
    const calls = mockFetch([audioTask]);
    const page = mediaSnapshotReadback({ single: true, runFirst: apply => finishDramaShotMediaTask({ ...native, type: 'audio', apply }) });
    const outcome = covered ? page.first : assert.rejects(page.first, /等待分镜结果读回/);
    await flush();
    assert.equal(page.reads.length, 1);
    const second = page.startSecond();
    page.secondRead.resolve(snapshotWithNarration(page.snapshot, 3, false));
    await second;
    page.firstRead.resolve(snapshotWithNarration(page.snapshot, 2, true));
    await flush();
    assert.equal(page.reads.length, 3);

    const latest = snapshotWithNarration(page.snapshot, 5, covered);
    latest.shots[0] = { ...latest.shots[0], revision: 3 };
    await page.restore(latest);
    page.extraRead.resolve(snapshotWithNarration(page.snapshot, 4, true));
    const finished = await outcome;
    assert.deepEqual(page.snapshots, [3, 5]);
    assert.deepEqual(page.view(), latest);
    assert.equal(page.reads.length, 3);
    assert.equal(calls.length, 1);
    const pending = getDramaShotMediaTasks(native.projectId, native.episodeId, native.ownerId);
    if (covered) {
      assert.equal(finished.state, 'succeeded');
      assert.equal(finished.requestId, audioRequestId);
      assert.equal(page.view().shots[1].narration.segments[0].audioUrl, audioUrl);
      assert.deepEqual(pending, []);
    } else {
      assert.equal(pending[0].taskId, audioRequestId);
      assert.equal(pending[0].mediaTaskId, mediaTaskId);
    }
  });
}

for (const type of ['image', 'video']) {
  for (const batch of [false, true]) {
    test(`${type} ${batch ? '批量' : '单独'}：存储不可写时不提交生成`, async () => {
      initializeMediaStorage();
      globalThis.localStorage.setItem = () => { throw new Error('磁盘只读'); };
      const calls = mockFetch([]);
      const generate = (shotId = native.shotId, _mediaType, onAccepted) =>
        finishDramaShotMediaTask({ ...native, shotId, type, command, onAccepted, apply: () => assert.fail() });
      if (batch) {
        const execution = batchGeneration(type, generate);
        await execution.run();
        assert.ok(execution.notices.some(([message]) => message.includes('任务记录')));
      } else await assert.rejects(generate(), /任务记录/);
      assert.equal(calls.length, 0);
    });

    for (const stage of ['submit', 'poll', 'readback']) {
      test(`${type} ${batch ? '批量' : '单独'}：${stage}期间离页保留原归属并停止新提交`, async () => {
        initializeMediaStorage();
        const entered = deferred(), waiting = deferred();
        const secondEntered = deferred();
        const secondCanStart = batch && stage === 'readback';
        const controller = new AbortController();
        const requestId = uuid(8);
        const task = mediaResult(native.shotId, type, requestId);
        if (stage === 'poll') addPendingTask(native.projectId, { ...native, taskId: requestId, type,
          mediaInput: { ...command, requestId }, mediaTaskId });
        const handlers = [async (call) => {
          if (stage === 'submit' || stage === 'poll') { entered.resolve(); await waiting.promise; }
          return Response.json(stage === 'poll' ? task : mediaResult(native.shotId, type, requestIdOf(call)));
        }];
        if (secondCanStart) handlers.push(async call => {
          secondEntered.resolve();
          await waiting.promise;
          return Response.json(mediaResult(secondShotId, type, requestIdOf(call), { id: uuid(9) }));
        });
        const calls = mockFetch(handlers);
        let updates = 0;
        const generate = (shotId = native.shotId, _mediaType, onAccepted) => finishDramaShotMediaTask({ ...native, shotId, type, command, onAccepted, signal: controller.signal,
          apply: async () => {
            if (stage === 'readback') { entered.resolve(); await waiting.promise; }
            if (!controller.signal.aborted) updates++;
          },
        });
        const running = batch ? batchGeneration(type, generate, {
          shots: [native.shotId, secondShotId, uuid(10)].map(id => ({ id })),
          captureGenerationScope: () => () => !controller.signal.aborted,
        }).run() : assert.rejects(generate(), { name: 'AbortError' });
        await entered.promise;
        if (secondCanStart) await secondEntered.promise;
        controller.abort();
        waiting.resolve();
        await running;
        assert.equal(calls.length, secondCanStart ? 2 : 1);
        assert.equal(updates, 0);
        const records = getDramaShotMediaTasks(native.projectId, native.episodeId, native.ownerId);
        const [pending] = records;
        assert.equal(pending.shotId, native.shotId);
        assert.equal(pending.mediaInput.requestId, stage === 'poll' ? requestId : requestIdOf(calls[0]));
        if (secondCanStart) {
          assert.equal(pending.mediaTaskId, mediaTaskId);
          assert.equal(records[1].shotId, secondShotId);
          assert.equal(records[1].mediaInput.requestId, requestIdOf(calls[1]));
          assert.equal(records[1].mediaTaskId, undefined);
        }
        assert.deepEqual(getDramaShotMediaTasks(native.projectId, native.episodeId, secondShotId), []);
      });
    }
  }

  test(`${type} 批量：原回执存储失败限制后续提交，不把结果显示为完成`, async () => {
    initializeMediaStorage();
    const save = globalThis.localStorage.setItem;
    let writes = 0;
    globalThis.localStorage.setItem = (...args) => {
      if (++writes > 2) throw new Error('落盘失败');
      return save(...args);
    };
    const calls = mockFetch([call => Response.json(mediaResult(native.shotId, type, requestIdOf(call)))]);
    const execution = batchGeneration(type, (shotId, _mediaType, onAccepted) => finishDramaShotMediaTask({ ...native, shotId, type, command, onAccepted, apply: () => assert.fail() }), {
      shots: [{ id: native.shotId }, { id: secondShotId }],
    });
    await execution.run();
    assert.equal(calls.length, 1);
    const [original] = getDramaShotMediaTasks(native.projectId, native.episodeId, native.ownerId);
    assert.equal(original.mediaTaskId, mediaTaskId);
    assert.ok(execution.notices.some(([message]) => message.includes('结果待确认 1')));
    if (type === 'video') {
      const recovered = mediaResult(native.shotId, type, original.taskId);
      const reads = mockFetch([recovered, recovered]);
      const resume = onAccepted => finishDramaShotMediaTask({ ...native, type, onAccepted, apply: () => ({ id: candidateId }) });
      await assert.rejects(resume(() => assert.fail('未落盘的回执不能放行')), { code: 'TASK_STORAGE' });
      globalThis.localStorage.setItem = save;
      let accepted = false;
      await resume(() => {
        const [saved] = JSON.parse(globalThis.localStorage.getItem('miioo:pending_tasks'));
        assert.equal(saved.mediaTaskId, mediaTaskId);
        accepted = true;
      });
      assert.equal(accepted, true);
      assert.deepEqual(reads.map(({ url, options }) => [url, options.method ?? 'GET']),
        Array.from({ length: 2 }, () => [`/api/v1/drama-projects/${native.projectId}/tasks/${mediaTaskId}`, 'GET']));
    }
    globalThis.localStorage.setItem = save;
    removePendingTask(native.projectId, original.taskId, native.ownerId);
  });

  test(`${type}恢复不查询其他账号或无账号归属的历史任务`, async () => {
    let reads = 0;
    const state = await recovery(type, async () => { reads++; return restoredTask(type); }, {
      tasks: [
        { taskId: 'other', type, shotId: 'shot', ownerId: 'other' },
        { taskId: 'legacy', type, shotId: 'shot', ownerId: undefined },
      ],
    });
    await flush();
    assert.equal(reads, 0);
    assert.equal(state.removed.length, 0);
  });
}

test('生成访问身份：离开后返回不能复活旧回调，会话变更立即失效，刷新令牌不误停', async () => {
  let ref;
  let cleanup;
  let session = 1;
  let token = 'token';
  const dependencies = {
    react: {
      useRef: (value) => ref ??= { current: value },
      useCallback: (callback) => callback,
      useLayoutEffect: (effect) => { cleanup?.(); cleanup = effect(); },
    },
    '../api/request': { getAuthSessionGeneration: () => session, getToken: () => token },
  };
  const module = new SourceTextModule(readFileSync(new URL('../src/hooks/useStoryboardGenerationScope.js', import.meta.url), 'utf8'));
  await module.link((name) => new SyntheticModule(Object.keys(dependencies[name]), function () {
    for (const [key, value] of Object.entries(dependencies[name])) this.setExport(key, value);
  }));
  await module.evaluate();
  const visit = (episode) => module.namespace.default('owner', 'p', episode)();
  const first = visit('a');
  assert.equal(first(), true);
  token = 'refreshed';
  assert.equal(first(), true);
  const second = visit('b');
  assert.equal(first(), false);
  const returned = visit('a');
  assert.equal(first(), false);
  assert.equal(second(), false);
  assert.equal(returned(), true);
  session++;
  assert.equal(returned(), false);
  const latest = visit('a');
  cleanup();
  assert.equal(latest(), false);
});

for (const type of ['image', 'video']) {
  for (const batch of [false, true]) {
    for (const scenario of ['offline', 'timeout', 'unknown', 'missing-result', 'save-failure', 'failed', 'success']) {
      test(`${type} ${batch ? '批量' : '单独'}：${scenario}按确认结果保留或清理原任务`, async () => {
        initializeMediaStorage();
        const requestId = uuid(8);
        const state = scenario === 'failed' || scenario === 'unknown' ? scenario : 'succeeded';
        const output = scenario === 'missing-result' ? [] : [{ shotId: native.shotId, candidateIds: [candidateId] }];
        if (scenario === 'timeout') addPendingTask(native.projectId, { ...native, taskId: requestId, type,
          mediaInput: { ...command, requestId }, mediaTaskId });
        const calls = mockFetch([call => {
          if (scenario === 'offline' || scenario === 'timeout') return Response.json({ code: 'UNAVAILABLE' }, { status: scenario === 'offline' ? 503 : 504 });
          return Response.json(mediaResult(native.shotId, type, requestIdOf(call), { state, output }));
        }]);
        let readbacks = 0;
        const generate = (_shotId, _mediaType, onAccepted) => finishDramaShotMediaTask({ ...native, type, command, onAccepted, apply: () => {
          readbacks++;
          if (scenario === 'save-failure') throw new Error('候选读取失败');
          return { id: candidateId };
        } });
        if (batch) await batchGeneration(type, generate).run();
        else if (scenario === 'success') assert.equal((await generate()).view.id, candidateId);
        else await assert.rejects(generate());
        assert.equal(calls.length, 1);
        if (scenario === 'timeout') assert.equal(calls[0].options.method ?? 'GET', 'GET');
        const [record] = getDramaShotMediaTasks(native.projectId, native.episodeId, native.ownerId);
        const retained = !['success', 'failed'].includes(scenario);
        assert.equal(Boolean(record), retained);
        if (retained) assert.equal(record.mediaInput.requestId, scenario === 'timeout' ? requestId : requestIdOf(calls[0]));
        assert.equal(readbacks, ['offline', 'timeout', 'missing-result'].includes(scenario) ? 0 : 1);
      });
    }
  }
  test(`${type}恢复候选回读失败保留记录，离页后不得清理`, async () => {
    const saved = deferred();
    const state = await recovery(type, async () => restoredTask(type), {
      onMediaRecovered: () => saved.promise,
    });
    await flush();
    state.leave();
    saved.reject(new Error('offline'));
    await flush();
    assert.equal(state.removed.length, 0);
    assert.equal(state.generating[type].has('shot'), true);
  });
}

for (const type of ['image', 'video']) {
  for (const batch of [false, true]) {
    test(`${type} ${batch ? '批量' : '单独'}：旧任务等待确认时，当前镜头不能重复提交`, async () => {
      initializeMediaStorage();
      addPendingTask(native.projectId, { ...native, taskId: uuid(8), type });
      const calls = mockFetch([call => Response.json(mediaResult(secondShotId, type, requestIdOf(call)))]);
      const generate = (shotId = native.shotId, _mediaType, onAccepted) =>
        finishDramaShotMediaTask({ ...native, shotId, type, command, onAccepted, apply: () => null });
      if (batch) await batchGeneration(type, generate, { shots: [{ id: native.shotId }, { id: secondShotId }] }).run();
      else {
        await assert.rejects(generate(), /原任务/);
        await generate(secondShotId);
      }
      assert.equal(calls.length, 1);
      assert.match(calls[0].url, new RegExp(secondShotId));
    });
  }
  test(`${type}：重复恢复注册幂等，新任务独立，其他分镜和类型隔离`, () => {
    const state = { image: new Set(), video: new Set() };
    const begin = createStoryboardGenerationTracker(Object.fromEntries(['image', 'video'].map((media) => [
      media, (update) => { state[media] = update(state[media]); },
    ])));
    begin(type, 'shot', 'restored');
    const finishRestored = begin(type, 'shot', 'restored');
    const finishNew = begin(type, 'shot');
    const finishOther = begin(type, 'other');
    const otherType = type === 'image' ? 'video' : 'image';
    const finishOtherType = begin(otherType, 'shot');
    finishRestored();
    finishRestored();
    assert.equal(state[type].has('shot'), true);
    finishNew();
    assert.equal(state[type].has('shot'), false);
    assert.equal(state[type].has('other'), true);
    assert.equal(state[otherType].has('shot'), true);
    finishOther();
    finishOtherType();
    assert.equal(state.image.size + state.video.size, 0);
  });
}

function mediaRecoveryCallback(read) {
  const source = readFileSync(new URL('../src/pages/StoryboardPage.jsx', import.meta.url), 'utf8');
  const start = source.indexOf('  const recoverMediaTask = useCallback(');
  const end = source.indexOf('\n  useStoryboardTaskRecovery(', start);
  let candidates = {};
  const histories = { image: {}, video: {} };
  const callback = runInNewContext(`${source.slice(start, end)}; recoverMediaTask`, {
    useCallback: fn => fn,
    projectId: 'p', mergeStoryboardMediaItems,
    apiListStoryboardMediaCandidates: read,
    setCandidateMediaMap: update => { candidates = update(candidates); },
    setGenVideoHistoryMap: update => { histories.video = update(histories.video); },
    setGenImageHistoryMap: update => { histories.image = update(histories.image); },
  });
  return { callback, candidates: () => candidates, history: type => histories[type] };
}

const savedCandidate = (media_type, fields = {}) => ({
  id: 'task-candidate', taskId: 'task', media_type, url: 'https://cos.test/saved-result', is_finalized: false, ...fields,
});

for (const type of ['image', 'video']) {
  for (const outcome of ['success', 'failure', 'leave', 'missing']) {
    test(`${type} 恢复在候选回读 ${outcome} 后按原回执收尾`, async () => {
      const reading = deferred();
      const page = mediaRecoveryCallback(() => reading.promise);
      const state = await recovery(type, async () => restoredTask(type), { onMediaRecovered: page.callback });
      await flush();
      assert.equal(state.removed.length, 0);
      assert.equal(state.generating[type].has('shot'), true);
      assert.equal(page.candidates().shot, undefined);
      if (outcome === 'leave') state.leave();
      if (outcome === 'failure') reading.reject(new Error('候选回读断网'));
      else reading.resolve([savedCandidate(type, outcome === 'missing' ? { taskId: 'another' } : {})]);
      await flush();
      const succeeded = outcome === 'success';
      assert.equal(state.removed.length, succeeded ? 1 : 0);
      assert.equal(state.removedCandidates.length, succeeded ? 1 : 0);
      assert.equal(Boolean(page.candidates().shot), succeeded);
      assert.equal(Boolean(page.history(type).shot), succeeded);
      if (['failure', 'missing'].includes(outcome)) {
        assert.equal(state.generating[type].has('shot'), true);
        assert.match(state.notices[0][0], /候选回读暂时失败/);
      }
    });
  }
}

test('视频从原候选读回，重复恢复去重并保留服务器定稿状态', async () => {
  const calls = [];
  const page = mediaRecoveryCallback(async (...args) => {
    calls.push(args);
    return [savedCandidate('video', { is_finalized: true }), savedCandidate('video', { id: 'other' })];
  });
  for (let i = 0; i < 2; i++) {
    const state = await recovery('video', async () => restoredTask('video'), { onMediaRecovered: page.callback });
    await flush();
    assert.deepEqual(state.queries, [['p', 'task']]);
    assert.equal(state.removed.length, 1);
  }
  assert.deepEqual(calls, [['p', 'shot'], ['p', 'shot']]);
  assert.equal(page.candidates().shot.length, 1);
  assert.equal(page.candidates().shot[0].id, 'task-candidate');
  assert.equal(page.history('video').shot.length, 1);
  assert.equal(page.history('video').shot[0].settled, true);
});

test('运行中的恢复任务只轮询原项目任务编号', async () => {
  const reads = [];
  const state = await recovery('video', async () => restoredTask('video', 'task', { state: 'running' }), {
    pollTask: async (taskId, maxPolls, isCurrent) => {
      reads.push([taskId, maxPolls]);
      assert.equal(isCurrent(), true);
      return restoredTask('video', taskId);
    },
  });
  await flush();
  assert.deepEqual(state.queries, [['p', 'task']]);
  assert.deepEqual(reads, [['task', 1200]]);
  assert.equal(state.removed.length, 1);
});

test('异项目回执、未知状态或结果缺失保留原任务和占位', async () => {
  for (const fields of [{ projectId: 'other' }, { state: 'unknown' }, { output: [] }]) {
    const state = await recovery('image', async () => restoredTask('image', 'task', fields));
    await flush();
    assert.deepEqual(state.queries, [['p', 'task']]);
    assert.equal(state.removed.length, 0);
    assert.equal(state.recovered.length, 0);
    assert.equal(state.generating.image.has('shot'), true);
  }
});

for (const type of ['video', 'image']) {
  for (const firstStatus of ['succeeded', 'failed']) {
    test(`${type}: ${firstStatus} task settles alone while another task is pending`, async () => {
      const first = deferred();
      const second = deferred();
      const state = await recovery(type, (id) => id === 'first' ? first.promise : second.promise, {
        history: { shot: [{ id: 'existing', url: 'existing-result' }] },
        tasks: ['first', 'second'].map((taskId) => ({ taskId, shotId: 'shot', type })),
      });
      first.resolve(restoredTask(type, 'first', { state: firstStatus }));
      await flush();
      assert.deepEqual(state.history[type].shot.map((item) => item.id), ['existing', 'pending-resume-second']);
      assert.equal(state.generating[type].has('shot'), true);
      assert.deepEqual(state.removed, [['p', 'first', 'owner']]);
      assert.deepEqual(state.removedCandidates, [['first', 'shot']]);
      if (firstStatus === 'succeeded') assert.deepEqual({ ...state.recovered[0] }, { shotId: 'shot', taskId: 'first', type, candidateIds: ['first-candidate'] });
      second.resolve(restoredTask(type, 'second'));
      await flush();
      assert.deepEqual(state.history[type].shot.map((item) => item.id), ['existing']);
      assert.equal(state.generating[type].has('shot'), false);
      assert.equal(state.removed.length, 2);
    });
  }
  test(`${type}: temporary failure keeps its placeholder and generating marker after another task completes`, async () => {
    const first = deferred();
    const second = deferred();
    const state = await recovery(type, (id) => id === 'first' ? first.promise : second.promise, {
      tasks: ['first', 'second'].map((taskId) => ({ taskId, shotId: 'shot', type })),
    });
    second.reject(new Error('offline'));
    await flush();
    first.resolve(restoredTask(type, 'first'));
    await flush();
    assert.deepEqual(state.history[type].shot.map((item) => item.id), ['pending-resume-second']);
    assert.equal(state.generating[type].has('shot'), true);
    assert.deepEqual(state.removed, [['p', 'first', 'owner']]);
  });
  test(`${type}: recovery preserves candidates and other pending tasks without duplicate placeholders`, async () => {
    const request = deferred();
    const candidate = { id: 'existing', url: 'saved-result', settled: false };
    const otherShot = [{ id: 'other', url: 'other-result' }];
    const state = await recovery(type, () => request.promise, {
      history: {
        shot: [candidate, { id: 'pending-resume-task-1', url: null, settled: false }],
        other: otherShot,
      },
      tasks: ['task-1', 'task-2'].map((taskId) => ({ taskId, shotId: 'shot', type })),
    });
    assert.deepEqual(state.history[type].shot.map((item) => item.id), [
      'existing', 'pending-resume-task-1', 'pending-resume-task-2',
    ]);
    assert.equal(state.history[type].shot[0], candidate);
    assert.equal(state.history[type].other, otherShot);
    state.leave();
    request.resolve(restoredTask(type, 'task-1'));
    await flush();
    assert.equal(state.recovered.length, 0);
    assert.equal(state.removed.length, 0);
  });
}

for (const type of ['storyboard', 'video', 'image']) {
  test(`${type}：存储读取失败提示后暂停恢复，不查询任务`, async () => {
    let queries = 0;
    const state = await recovery(type, async () => { queries++; }, { readError: true });
    await flush();
    assert.equal(queries, 0);
    assert.equal(state.removed.length, 0);
    assert.match(state.notices[0][0], /读取失败/);
  });
  test(`${type}：恢复清理失败不产生未处理异常，保留任务占位`, async () => {
    const state = await recovery(type, async () => restoredTask(type), { removeError: true });
    await flush();
    assert.equal(state.removed.length, 0);
    assert.equal(state.removedCandidates.length, 0);
    if (type !== 'storyboard') assert.equal(state.generating[type].has('shot'), true);
    assert.match(state.notices[0][0], /清理失败/);
  });
  test(`${type}: temporary read failure preserves recovery record`, async () => {
    const state = await recovery(type, async () => { throw new Error('offline'); });
    await flush();
    assert.equal(state.removed.length, 0);
    assert.equal(state.notices.length, 1);
  });
  test(`${type}: successful recovery clears record`, async () => {
    const state = await recovery(type, async () => restoredTask(type));
    await flush();
    assert.equal(state.recovered.length, 1);
    assert.equal(state.removed.length, 1);
  });
  test(`${type}: late response after leaving cannot write or clear record`, async () => {
    const request = deferred();
    const state = await recovery(type, () => request.promise);
    state.leave();
    request.resolve(restoredTask(type));
    await flush();
    assert.equal(state.recovered.length, 0);
    assert.equal(state.removed.length, 0);
  });
  test(`${type}: confirmed terminal failure clears record and reports failure`, async () => {
    const state = await recovery(type, async () => restoredTask(type, 'task', {
      state: 'failed', errorCode: 'MODEL_FAILED', errorMessage: '模型请求失败',
      output: type === 'storyboard' ? null : [{ shotId: 'shot', status: 'failed', errorMessage: '当前镜头被拒绝' }],
    }));
    await flush();
    assert.equal(state.removed.length, 1);
    assert.deepEqual(state.notices, [[type === 'storyboard' ? '模型请求失败' : '当前镜头被拒绝', 'error']]);
  });
}
