import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const send = globalThis.fetch;
const { request, deferred } = await import('./lib/mio-contract-harness.mjs');
const api = await import('../src/api/dramaStoryboard.js');
const { assetRefId } = await import('../src/utils/DramaShotFields.js');
const { storyboardMediaType } = await import('../src/utils/storyboardMediaDedup.js');
const { dramaFinalizedCandidates } = await import('../src/utils/StoryboardFinalization.js');
const { isBackendStoryboardId } = await import('../src/utils/storyboardDataAdapter.js');
const id = () => crypto.randomUUID();
const candidateBatch = '/api/v1/drama-shots/candidates/batch';
const source = readFileSync(new URL('../src/pages/StoryboardPage.jsx', import.meta.url), 'utf8');
function slice(first, next) {
  const start = source.indexOf(first);
  const end = source.indexOf(next, start);
  assert.ok(start >= 0 && end > start, first);
  return source.slice(start, end);
}

function shot(index) {
  return {
    id: id(), revision: 1, shotNumber: index + 1, sortOrder: index, dialogues: [], audioClips: [], subjectIds: [],
    creationForm: { references: [] }, finalImageCandidateId: id(), finalImageAssetId: id(),
    finalVideoCandidateId: null, finalVideoAssetId: null,
  };
}

// 使用真实页面回调、API 适配、认证、HTTP 传输及分块器。仅替代 React 宿主、文件上传与远端服务。
async function session(t, count = 119) {
  const projectId = id(), generationEpisodeId = id();
  const metadata = { set: { id: id(), revision: 1 }, shots: Array.from({ length: count }, (_, i) => shot(i)) };
  const storyboard = '/api/v1/drama-episodes/' + generationEpisodeId + '/storyboard';
  const calls = [];
  const pending = new Map();
  const videos = new Map();
  const denied = new Set();
  const rows = new Map();
  function publish(row, assetId = id()) {
    row.revision++;
    metadata.set.revision++;
    const video = videos.has(assetId);
    row.finalImageAssetId = video ? null : assetId;
    row.finalImageCandidateId = video ? null : id();
    row.finalVideoAssetId = video ? assetId : null;
    row.finalVideoCandidateId = video ? id() : null;
    return { id: row.finalImageCandidateId || row.finalVideoCandidateId, assetId, mediaType: video ? 'video' : 'image', revision: row.revision };
  }
  function candidateList(row) {
    return { revision: row.revision, finalImageCandidateId: row.finalImageCandidateId,
      finalVideoCandidateId: row.finalVideoCandidateId, items: [{ id: row.finalImageCandidateId || row.finalVideoCandidateId,
        assetId: row.finalImageAssetId || row.finalVideoAssetId, mediaType: row.finalVideoCandidateId ? 'video' : 'image' }] };
  }
  const server = createServer(async (req, res) => {
    let data = '';
    for await (const chunk of req) data += chunk;
    const body = data && JSON.parse(data);
    const { url, method } = req;
    calls.push({ url, method, body });
    const reply = value => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(value));
    };
    if (url === storyboard || url === storyboard + '/versions/' + metadata.set.id) {
      const copy = structuredClone(metadata);
      const wait = pending.get('metadata');
      wait?.started.resolve();
      if (wait) await wait.done.promise;
      return reply(copy);
    }
    if (url === '/api/v1/assets/resolve') return reply({
      materials: [], assets: body.assetIds.map(assetId => ({
        assetId, contentType: 'image/png', available: true, expiresIn: 600,
        originalUrl: '/original/' + assetId, thumbnailUrl: '/thumb/' + assetId, downloadUrl: '/download/' + assetId,
        ...videos.get(assetId),
      })),
    });
    if (method === 'POST' && url === candidateBatch) {
      const requested = new Set(body.shotIds);
      const rows = metadata.shots.filter(row => requested.has(row.id) && !denied.has(row.id));
      return reply({ shots: Object.fromEntries(rows.map(row => [row.id, candidateList(row)])) });
    }
    const row = metadata.shots.find(item => url.startsWith('/api/v1/drama-shots/' + item.id + '/'));
    if (!row) { res.writeHead(404); return res.end(); }
    if (denied.has(row.id)) { res.writeHead(403); return res.end(); }
    if (method === 'POST') {
      if (body.baseRevision !== row.revision) { res.writeHead(409); return res.end(); }
      return reply(publish(row, body.assetId));
    }
    const list = candidateList(row);
    const wait = pending.get(row.id);
    wait?.started.resolve();
    if (wait) await wait.done.promise;
    return reply(list);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { for (const wait of pending.values()) wait.done.resolve(); server.close(resolve); }));
  t.mock.method(globalThis, 'fetch', (url, options) => send('http://127.0.0.1:' + server.address().port + url, options));
  const initial = await api.apiReadDramaStoryboard(projectId, generationEpisodeId);
  calls.length = 0;
  const shotsRef = { current: initial.shots };
  const episodeSnapshotRef = { current: initial };
  const candidates = Object.fromEntries(initial.shots.map(item => [item.id, [item.storyboardImage]]));
  const state = { candidates, finalized: { ...candidates }, loading: {} };
  const update = key => fn => { state[key] = fn(state[key]); };
  const noop = () => {};
  const handlers = runInNewContext([
    slice('  const mediaReadOrder =', '  const generatingEpisodeRef'),
    slice('  const queueShotMutation =', '  const queueShotPatch ='),
    slice('  const getLatestShot =', '  useEffect('),
    slice('  const loadShotCandidates =', '  function loadMoreShots('),
    slice('  const refreshCandidateForShot =', '  useEffect('),
    slice('  const publishStoryboard =', '  async function editShotVideo('),
    '({ apply: shotMediaTasks, saveCandidateMedia, saveShotImageEdit, loadShotCandidates })',
  ].join('\n'), {
    ...api, ...request, crypto, DOMException, assetRefId, storyboardMediaType, dramaFinalizedCandidates, isBackendStoryboardId,
    apiListStoryboardMediaCandidates: api.apiListDramaShotCandidates,
    projectId, generationEpisodeId, ownerId: id(), archived: false, isGenerating: false, storyboardBindingSubjects: [],
    useDramaShotMedia: options => options.apply, useRef: current => ({ current }), useCallback: fn => fn,
    captureGenerationScope: () => () => true, STORYBOARD_PAGE_SIZE: 10,
    shotsRef, episodeSnapshotRef, episodeReadVersion: { current: 0 }, shotWriteHeadsRef: { current: rows },
    storyboardSaveQueuesRef: { current: new Map() }, mediaRequestVersionRef: { current: new Map() },
    finalizationPendingRef: { current: new Set() }, prepareShotView: item => item,
    publishEpisodeSnapshot: value => { episodeSnapshotRef.current = value; },
    setShots: value => { shotsRef.current = typeof value === 'function' ? value(shotsRef.current) : value; },
    setCandidateMediaMap: update('candidates'), setFinalizedMediaMap: update('finalized'), setMediaLoadingMap: update('loading'),
    setLoadedEpisodeDataKey: noop, setHasLoadedEpisodeData: noop, setIsLoadingEpisode: noop, setStoryboardLoadError: noop,
    hydrateCreationForms: noop, flushCreationFormSave: noop, invalidate: noop, K: { projectOverview: noop },
    apiUploadCreationImage: async ({ file }) => ({ assetId: file.assetId }), showGlobalToast: assert.fail,
  });
  const signal = new AbortController().signal;
  return {
    ...handlers, metadata, calls, initial, state, publish, shotsRef, episodeSnapshotRef, heads: rows, videos, denied,
    hold(key) {
      const wait = { started: deferred(), done: deferred() };
      pending.set(key, wait);
      return { started: wait.started.promise, detach() { pending.delete(key); }, release() { pending.delete(key); wait.done.resolve(); } };
    },
    complete: row => handlers.apply({ itemId: row.id, output: { candidateId: row.finalImageCandidateId || row.finalVideoCandidateId } }, signal),
    snapshots: () => calls.filter(call => call.url === storyboard),
    batches: () => calls.filter(call => call.method === 'POST' && call.url === candidateBatch).map(call => call.body.shotIds),
    candidates: () => calls.filter(call => call.method === 'GET' && call.url.endsWith('/candidates')),
    resolves: () => calls.filter(call => call.url === '/api/v1/assets/resolve').map(call => call.body.assetIds),
  };
}

test('119 镜连续生成、选库和编辑，每次只读一镜并使用上一笔写入的真实修订', async t => {
  const page = await session(t);
  const row = page.metadata.shots[63], other = page.initial.shots[11];
  const heldCandidates = page.state.candidates[other.id];
  const heldFinalized = page.state.finalized[other.id];
  // 让全部旧图过期，排除全量回读被缓存掩盖。
  const later = Date.now() + 601000;
  t.mock.method(Date, 'now', () => later);
  for (const mode of ['generation', 'library', 'edit']) {
    page.calls.length = 0;
    const assetId = id();
    let saved;
    if (mode === 'generation') {
      page.publish(row, assetId);
      saved = await page.complete(row);
    } else if (mode === 'library') {
      saved = await page.saveCandidateMedia(row.id, { assetId, media_type: 'image', url: '/local' });
    } else {
      saved = await page.saveShotImageEdit(row.id, row.finalImageCandidateId, { assetId });
    }
    assert.equal(saved.assetId, assetId);
    assert.equal(saved.url, '/original/' + assetId);
    assert.equal(saved.downloadUrl, '/download/' + assetId);
    assert.equal(saved.thumbnail_url, '/thumb/' + assetId);
    assert.equal(page.snapshots().length, 1);
    assert.deepEqual(page.candidates().map(c => c.url), ['/api/v1/drama-shots/' + row.id + '/candidates']);
    assert.deepEqual(page.resolves(), [[assetId]]);
    assert.equal(page.shotsRef.current[63].revision, row.revision);
    assert.equal(page.episodeSnapshotRef.current.set.revision, page.metadata.set.revision);
    assert.equal(page.state.finalized[row.id][0].id, row.finalImageCandidateId);
    assert.equal(page.shotsRef.current[11], other);
    assert.equal(page.state.candidates[other.id], heldCandidates);
    assert.equal(page.state.finalized[other.id], heldFinalized);
  }
});

test('10 镜一起完成，1 次分集快照、1 次候选批量 POST、1 次合签', async t => {
  const page = await session(t);
  const rows = page.metadata.shots.slice(0, 10);
  for (const row of rows) page.publish(row);
  const gate = page.hold('metadata');
  const first = page.complete(rows[0]);
  await gate.started;
  const results = Promise.all([first, ...rows.slice(1).map(page.complete)]);
  gate.release();
  assert.deepEqual((await results).map(item => item.id), rows.map(row => row.finalImageCandidateId));
  assert.equal(page.snapshots().length, 1);
  assert.deepEqual(page.batches(), [rows.map(row => row.id)]);
  assert.equal(page.candidates().length, 0);
  assert.deepEqual(page.resolves(), [rows.map(row => row.finalImageAssetId)]);
  assert.equal(page.episodeSnapshotRef.current.set.revision, 11);
});

test('首屏 10 镜有一镜被省略，其他镜头完成回填并结束加载', async t => {
  const page = await session(t, 10);
  const rows = page.metadata.shots;
  const missing = rows[3].id;
  page.denied.add(missing);
  delete page.state.candidates[missing];
  delete page.state.finalized[missing];
  const loaded = await page.loadShotCandidates(rows);
  assert.deepEqual(page.batches(), [rows.map(row => row.id)]);
  assert.equal(page.candidates().length, 0);
  assert.equal(Object.hasOwn(loaded, missing), false);
  assert.equal(Object.hasOwn(page.state.candidates, missing), false);
  assert.equal(Object.hasOwn(page.state.finalized, missing), false);
  for (const row of rows) {
    assert.equal(page.state.loading[row.id], false);
    if (row.id !== missing) {
      assert.equal(page.state.candidates[row.id][0].id, row.finalImageCandidateId);
      assert.equal(page.state.finalized[row.id][0].assetId, row.finalImageAssetId);
    }
  }
});

test('批量回读省略已显示的镜头时保留原候选和定稿', async t => {
  const page = await session(t, 2);
  const [row] = page.metadata.shots;
  const candidates = page.state.candidates[row.id], finalized = page.state.finalized[row.id];
  page.denied.add(row.id);
  await page.loadShotCandidates(page.metadata.shots);
  assert.equal(page.state.candidates[row.id], candidates);
  assert.equal(page.state.finalized[row.id], finalized);
  assert.equal(page.state.loading[row.id], false);
});

test('合并回读的候选领先快照且一镜缺失时，补读整集后只回填已返回的候选', async t => {
  const page = await session(t, 2);
  const [first, missing] = page.metadata.shots;
  page.publish(first);
  page.publish(missing);
  page.denied.add(missing.id);
  const gate = page.hold('metadata');
  const reading = page.complete(first);
  await gate.started;
  // 取样后表单保存只推进修订，不替换本次回执的候选。
  first.revision++;
  page.metadata.set.revision++;
  gate.release();
  assert.equal((await reading).id, first.finalImageCandidateId);
  assert.equal(page.snapshots().length, 2);
  assert.deepEqual(page.batches(), [[first.id, missing.id]]);
  assert.equal(page.candidates().length, 0);
  assert.equal(page.state.candidates[first.id][0].assetId, first.finalImageAssetId);
});

test('新回执晚于快照采样时，补读元数据后按最新镜头修订合签', async t => {
  const page = await session(t, 2);
  const [first, second] = page.metadata.shots;
  const gate = page.hold('metadata');
  page.publish(first);
  const result = page.complete(first);
  await gate.started;
  page.publish(second);
  const next = page.complete(second);
  gate.release();
  await Promise.all([result, next]);
  assert.equal(page.snapshots().length, 2);
  assert.deepEqual(page.batches(), [[first.id, second.id]]);
  assert.equal(page.candidates().length, 0);
  assert.deepEqual(page.resolves(), [[first.finalImageAssetId, second.finalImageAssetId]]);
  assert.equal(page.shotsRef.current[1].revision, second.revision);
  assert.equal(page.episodeSnapshotRef.current.set.revision, 3);
});

test('同时出现非目标增删改与排序时合并差异，切换版本不残留旧候选', async t => {
  const page = await session(t, 4);
  const [target, deleted, changed, unchanged] = page.metadata.shots;
  const added = shot(4);
  page.publish(target);
  page.publish(changed);
  page.metadata.shots = [target, unchanged, changed, added];
  await page.complete(target);
  assert.deepEqual(page.shotsRef.current.map(item => item.id), page.metadata.shots.map(item => item.id));
  assert.equal(page.state.candidates[deleted.id], undefined);
  assert.equal(page.state.finalized[deleted.id], undefined);
  assert.equal(page.state.candidates[changed.id][0].assetId, changed.finalImageAssetId);
  assert.deepEqual(page.batches(), [[target.id, changed.id, added.id]]);
  assert.equal(page.candidates().length, 0);
  assert.deepEqual(page.resolves(), [[target.finalImageAssetId, changed.finalImageAssetId, added.finalImageAssetId]]);
  page.metadata.set = { id: id(), revision: 1 };
  page.metadata.shots = [shot(0)];
  assert.equal(await page.complete(target), null);
  assert.deepEqual(Object.keys(page.state.candidates), [page.metadata.shots[0].id]);
  assert.equal(page.episodeSnapshotRef.current.set.id, page.metadata.set.id);
});

test('另一镜表单保存先推进 set.revision，合签迟到时只补一次元数据，淘汰旧写头', async t => {
  const page = await session(t, 3);
  const [first, second] = page.metadata.shots;
  page.heads.set(first.id, { revision: first.revision });
  const gate = page.hold(first.id);
  page.publish(first);
  const result = page.complete(first);
  await gate.started;
  second.revision++;
  page.metadata.set.revision++;
  const current = page.episodeSnapshotRef.current;
  page.episodeSnapshotRef.current = { ...current, set: { ...page.metadata.set } };
  gate.release();
  assert.equal((await result).assetId, first.finalImageAssetId);
  assert.equal(page.calls.filter(call => call.url.includes('/versions/')).length, 1);
  assert.equal(page.episodeSnapshotRef.current.set.revision, 3);
  assert.equal(page.shotsRef.current[0].revision, 2);
  assert.equal(page.shotsRef.current[1].revision, 2);
  assert.equal(page.heads.has(first.id), false);
  assert.deepEqual(page.resolves(), [[first.finalImageAssetId]]);
});

test('旧批次已开始读候选时新批次可先完成，不能被迟到的读回覆盖', async t => {
  const page = await session(t, 2);
  const [first, second] = page.metadata.shots;
  page.publish(first);
  const gate = page.hold(first.id);
  const older = page.complete(first);
  await gate.started;
  // 放行新批次读取，仍阻塞第一批的响应。
  gate.detach();
  page.publish(second);
  await page.complete(second);
  gate.release();
  await older;
  assert.equal(page.episodeSnapshotRef.current.set.revision, 3);
  assert.equal(page.shotsRef.current[1].revision, 2);
  assert.equal(page.state.finalized[second.id][0].assetId, second.finalImageAssetId);
});

test('新视频缺封面时保留原片，20 秒内不重复合签，之后自然读取候选时更新封面和预览片', async t => {
  const page = await session(t, 3);
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const videos = page.metadata.shots.slice(0, 2);
  for (const row of videos) {
    const assetId = id();
    page.videos.set(assetId, { contentType: 'video/mp4', thumbnailUrl: null, posterUrl: null, previewVideoUrl: null });
    page.publish(row, assetId);
  }
  const assets = videos.map(row => row.finalVideoAssetId);
  await Promise.all(videos.map(page.complete));
  assert.deepEqual(page.resolves(), [assets]);
  const ids = videos.map(row => row.id);
  assert.deepEqual(page.batches(), [ids]);
  assert.equal(page.candidates().length, 0);
  for (const row of videos) {
    const item = page.state.candidates[row.id][0];
    assert.equal(item.poster_url, null);
    assert.equal(item.url, '/original/' + row.finalVideoAssetId);
    const video = page.videos.get(row.finalVideoAssetId);
    video.posterUrl = '/poster/' + row.finalVideoAssetId;
    video.previewVideoUrl = '/preview/' + row.finalVideoAssetId;
  }
  now += 19_000;
  await page.loadShotCandidates(videos);
  assert.deepEqual(page.resolves(), [assets]);
  for (const row of videos) assert.equal(page.state.finalized[row.id][0].poster_url, null);
  now += 2000;
  await page.loadShotCandidates(videos);
  assert.deepEqual(page.resolves(), [assets, assets]);
  assert.equal(page.snapshots().length, 1);
  assert.deepEqual(page.batches(), [ids, ids, ids]);
  assert.equal(page.candidates().length, 0);
  for (const row of videos) {
    assert.equal(page.state.candidates[row.id][0].poster_url, '/poster/' + row.finalVideoAssetId);
    assert.equal(page.state.finalized[row.id][0].poster_url, '/poster/' + row.finalVideoAssetId);
    assert.equal(page.state.finalized[row.id][0].preview_video_url, '/preview/' + row.finalVideoAssetId);
    assert.equal(page.state.finalized[row.id][0].url, '/original/' + row.finalVideoAssetId);
  }
});

test('另一镜先发布了相同版本的编辑图，迟到的保存仍按候选编号读回', async t => {
  const page = await session(t, 2);
  const [editing, generating] = page.metadata.shots;
  const gate = page.hold(editing.id);
  const assetId = id();
  const edit = page.saveShotImageEdit(editing.id, editing.finalImageCandidateId, { assetId });
  await gate.started;
  gate.detach();
  page.publish(generating);
  await page.complete(generating);
  gate.release();
  assert.equal((await edit).assetId, assetId);
  assert.equal(page.calls.filter(call => call.method === 'POST' && call.url.endsWith('/candidate-edits')).length, 1);
  assert.equal(page.state.finalized[editing.id][0].assetId, assetId);
  assert.equal(page.episodeSnapshotRef.current.set.revision, 3);
});

test('候选读取权限失败时不把空列表写回现有分镜，也不签名', async t => {
  const page = await session(t, 2);
  const first = page.metadata.shots[0];
  const before = page.state.candidates[first.id];
  page.publish(first);
  page.denied.add(first.id);
  await assert.rejects(page.complete(first), error => error.status === 403);
  assert.equal(page.state.candidates[first.id], before);
  assert.equal(page.episodeSnapshotRef.current.set.revision, 1);
  assert.equal(page.resolves().length, 0);
});
