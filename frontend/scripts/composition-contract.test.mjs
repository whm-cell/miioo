import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { createTestViteServer as createServer } from './lib/create-test-vite-server.mjs';

const server = await createServer({ server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom' });
after(() => server.close());
const { buildCompositionBody, normalizeComposition, apiGetCompositions, apiCreateComposition, apiCopyComposition } = await server.ssrLoadModule('/src/api/compositions.js');
const { serializeTimeline, formatTime, durationClampOf, useCompositionEditorStore: store } = await server.ssrLoadModule('/src/stores/compositionEditorStore.js');
const { prepareCompositionAsset } = await server.ssrLoadModule('/src/api/CompositionAssetImport.js');
const { buildInitialStoryboardTimeline, prepareInitialStoryboardTimeline } = await server.ssrLoadModule('/src/utils/InitialStoryboardTimeline.js');
const { getFinalizedStoryboardMedia, resolveFinalizedStoryboardAssets, selectFinalizedStoryboardAssets } = await server.ssrLoadModule('/src/utils/FinalizedStoryboardAssets.js');
const { exportProgress, readPendingCompositionRender, useCompositionExportStore: renders } = await server.ssrLoadModule('/src/stores/CompositionExportStore.js');
const { prepareOnlineEditing } = await server.ssrLoadModule('/src/api/CompositionDraftCreation.js');
const { apiCompositionPreview } = await server.ssrLoadModule('/src/api/CompositionPreview.js');
const { subtitleDisplayStyle } = await server.ssrLoadModule('/src/utils/SubtitleImport.js');
const { setAuthSession, getAuthRequestSignal } = await server.ssrLoadModule('/src/api/request.js');
const [projectId, episodeId, compId, assetId, otherEpisodeId] = Array.from({ length: 5 }, () => crypto.randomUUID());
const row = { id: compId, projectId, episodeId, revision: 1, name: '草稿', resolution: '1080p', aspectRatio: '9:16' };
const storage = () => {
  const values = new Map();
  return { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value),
    removeItem: key => values.delete(key), get length() { return values.size; } };
};

test('剪辑预览使用项目资产签名，保留原件与预览的选择以及媒体尺寸', async () => {
  const previous = { fetch: globalThis.fetch, localStorage: globalThis.localStorage, window: globalThis.window };
  globalThis.window = { dispatchEvent: () => {} };
  globalThis.localStorage = storage();
  let data = { assetId, available: true, contentType: 'video/mp4', width: 864, height: 496,
    originalUrl: 'https://example.test/original.mp4', previewVideoUrl: 'https://example.test/preview.mp4' };
  let request;
  globalThis.fetch = async (url, options) => { request = { url, options }; return Response.json({ assets: [data], materials: [] }); };
  try {
    assert.deepEqual(await apiCompositionPreview(projectId, assetId), {
      url: data.previewVideoUrl, ratio: { num: 864, den: 496 },
    });
    assert.ok(String(request.url).endsWith('/api/v1/assets/resolve'));
    assert.equal(request.options.method, 'POST');
    assert.deepEqual(JSON.parse(request.options.body), { assetIds: [assetId], materialIds: [], dramaProjectId: projectId });
    assert.equal((await apiCompositionPreview(projectId, assetId, { quality: 'original' })).url, data.originalUrl);
    data = { ...data, previewVideoUrl: null, width: null };
    assert.deepEqual(await apiCompositionPreview(projectId, assetId), { url: data.originalUrl, ratio: null });
    data = { ...data, contentType: 'audio/mpeg' };
    await assert.rejects(apiCompositionPreview(projectId, assetId), /预览视频暂不可用/);
  } finally { Object.assign(globalThis, previous); }
});

test('构图拖拽一次撤销、比例确认重置与旧片段兼容', () => {
  const manual = { version: 1, mode: 'manual', center_x: 0.2, center_y: 0.6, width: 1.3, height: 0.9 };
  store.setState({ ...store.getInitialState(), loaded: true, segments: [
    { id: 'old', assetId: 'old', type: 'image', duration: 3 },
    { id: 'new', assetId: 'new', type: 'video', duration: 3, visualTransform: { version: 1, mode: 'cover' } },
  ] });
  const before = store.getState();
  store.getState().previewTransform('new', manual);
  assert.equal(store.getState().past.length, 0);
  store.getState().commitTransform(before);
  assert.equal(store.getState().past.length, 1);
  assert.deepEqual(serializeTimeline(store.getState().segments)[1].visual_transform, manual);
  assert.equal('visual_transform' in serializeTimeline(store.getState().segments)[0], false);
  store.getState().requestAspectRatio('9:16');
  assert.equal(store.getState().aspectRatio, '16:9');
  store.getState().cancelAspectRatio();
  assert.equal(store.getState().segments[1].visualTransform.mode, 'manual');
  store.getState().requestAspectRatio('9:16');
  store.getState().confirmAspectRatio();
  assert.equal(store.getState().segments[1].visualTransform.mode, 'legacy_contain');
  assert.equal(store.getState().segments[0].visualTransform, undefined);
  store.getState().undo();
  assert.equal(store.getState().aspectRatio, '16:9');
  assert.deepEqual(store.getState().segments[1].visualTransform, manual);
  store.getState().undo();
  assert.equal(store.getState().segments[1].visualTransform.mode, 'cover');
  store.setState({ ...store.getInitialState() });
});

test('在线剪辑有草稿仅查询，无草稿创建一次；查询或创建失败不进入工作台', async () => {
  const originalFetch = globalThis.fetch;
  const originalStorage = globalThis.localStorage;
  const originalWindow = globalThis.window;
  globalThis.window = { dispatchEvent: () => {} };
  globalThis.localStorage = storage();
  const calls = [];
  let mode = 'existing';
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), options });
    if (mode === 'query-error') return Response.json({ detail: '查询失败' }, { status: 500 });
    if (options.method === 'POST') {
      if (mode === 'create-error') return Response.json({ detail: '创建失败' }, { status: 500 });
      if (mode === 'missing-id') return Response.json({ ...row, id: null });
      return Response.json(row);
    }
    if (String(url).endsWith('/compositions')) return Response.json({ items: mode === 'existing' ? [row] : [] });
    assert.equal(url, `/api/v1/drama-episodes/${episodeId}/storyboard`);
    return Response.json({ set: null, shots: [] });
  };
  try {
    assert.deepEqual(await prepareOnlineEditing(projectId, episodeId), { draft: null, skipped: 0 });
    assert.equal(calls.length, 1);
    mode = 'empty';
    const result = await prepareOnlineEditing(projectId, episodeId);
    assert.equal(result.draft.id, compId);
    const posts = calls.filter(({ options }) => options.method === 'POST');
    assert.equal(posts.length, 1);
    const { requestId, ...body } = JSON.parse(posts[0].options.body);
    assert.match(requestId, /^[\da-f-]{36}$/);
    assert.deepEqual(body, { name: '草稿01', resolution: '1080p' });
    assert.equal(result.draft.aspectRatio, '9:16');
    mode = 'query-error';
    const count = calls.length;
    await assert.rejects(prepareOnlineEditing(projectId, episodeId));
    assert.equal(calls.length, count + 1);
    for (mode of ['create-error', 'missing-id']) await assert.rejects(prepareOnlineEditing(projectId, episodeId));
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.localStorage = originalStorage;
    globalThis.window = originalWindow;
  }
});

test('草稿按分集查询和过滤，创建必须持久化归属，复制沿用归属', async () => {
  const originalFetch = globalThis.fetch;
  const originalStorage = globalThis.localStorage;
  const originalWindow = globalThis.window;
  globalThis.window = { dispatchEvent: () => {} };
  globalThis.localStorage = storage();
  let wrongResponse = false;
  globalThis.fetch = async (url, options = {}) => {
    if (options.method === 'POST') {
      const body = JSON.parse(options.body);
      if (String(url).endsWith('/copies')) {
        assert.equal(url, `/api/v1/drama-compositions/${compId}/copies`);
        assert.equal(body.baseRevision, 1);
      } else assert.equal(url, `/api/v1/drama-episodes/${episodeId}/compositions`);
      return Response.json({ ...row, id: otherEpisodeId, ...(wrongResponse ? { episodeId: null } : {}) });
    }
    assert.equal(url, `/api/v1/drama-episodes/${episodeId}/compositions`);
    return Response.json({ items: wrongResponse ? [{ ...row, episodeId: otherEpisodeId }] : [row] });
  };
  try {
    const drafts = await apiGetCompositions(projectId, episodeId);
    assert.deepEqual(drafts.map((item) => item.id), [compId]);
    assert.equal((await apiCopyComposition(projectId, compId, { baseRevision: drafts[0].revision, name: '副本' })).episodeId, episodeId);
    wrongResponse = true;
    await assert.rejects(apiCreateComposition(projectId, { episodeId }), /不属于当前项目或分集/);
    await assert.rejects(apiGetCompositions(projectId, episodeId), /不属于当前项目或分集/);
    await assert.rejects(apiCreateComposition(projectId, {}), /资源编号无效/);
    await assert.rejects(prepareOnlineEditing(projectId), /选择分集/);
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.localStorage = originalStorage;
    globalThis.window = originalWindow;
  }
});

test('在线剪辑自动入轨回执丢失后，同号读回起始草稿并恢复入轨', async () => {
  const original = { fetch: globalThis.fetch, localStorage: globalThis.localStorage, window: globalThis.window };
  globalThis.localStorage = storage();
  globalThis.window = new EventTarget();
  const calls = [];
  let loseReceipt = true;
  globalThis.fetch = async (url, options) => {
    const body = options.body ? JSON.parse(options.body) : null;
    calls.push({ url, method: options.method, body });
    if (url.endsWith('/storyboard')) return Response.json({ set: { revision: 2 }, shots: [{
      id: crypto.randomUUID(), episodeId, shotNumber: '001', durationSeconds: 5, audioClips: [], subjectIds: [], dialogues: [],
      creationForm: { references: [] }, finalVideoAssetId: assetId, finalVideoCandidateId: crypto.randomUUID(),
    }] });
    if (url.endsWith('/assets/resolve')) return Response.json({
      assets: [{ assetId, available: true, contentType: 'video/mp4', originalUrl: 'https://example.test/final.mp4', durationSeconds: 4.5 }], materials: [],
    });
    if (url.endsWith('/compositions')) return Response.json(options.method === 'POST' ? row : { items: [] });
    if (loseReceipt) { loseReceipt = false; throw new TypeError('lost seed acknowledgment'); }
    return Response.json({ ...row, revision: 2, timeline: body.timeline });
  };
  try {
    await assert.rejects(prepareOnlineEditing(projectId, episodeId), /lost seed acknowledgment/);
    const result = await prepareOnlineEditing(projectId, episodeId);
    const creates = calls.filter(call => call.method === 'POST' && call.url.endsWith('/compositions'));
    const seeds = calls.filter(call => call.method === 'PATCH');
    assert.deepEqual(creates[0], creates[1]);
    assert.deepEqual(seeds[0], seeds[1]);
    assert.equal(seeds[0].body.baseRevision, 1);
    assert.equal(result.draft.timeline[0].clip_id, assetId);
    assert.equal(result.draft.timeline[0].duration, 4.5);
    assert.equal(calls.filter(call => call.url.endsWith('/storyboard')).length, 1);
  } finally { Object.assign(globalThis, original); }
});

test('音视频小数时长显示与源窗口上限保持精确', () => {
  assert.equal(formatTime(7.4, 1), '00:07.4');
  assert.equal(formatTime(59.96, 1), '01:00.0');
  assert.equal(formatTime(7.437, 2), '00:07.44');
  assert.equal(formatTime(59.996, 2), '01:00.00');
  assert.equal(formatTime(7.4), '00:07');
  for (const type of ['video', 'audio']) {
    store.setState({ ...store.getInitialState(), segments: [{ id: 'decimal', type, duration: 7, sourceDuration: 7.437, track: type === 'audio' ? 'A1' : 'V1' }] });
    const max = durationClampOf(store.getState().segments[0]).max;
    assert.equal(max, 7.437);
    store.getState().updateSegment('decimal', { duration: 7.43 });
    assert.equal(store.getState().segments[0].duration, 7.43);
    store.getState().updateSegment('decimal', { duration: max });
    assert.equal(store.getState().segments[0].duration, max);
    assert.equal(serializeTimeline(store.getState().segments)[0].duration, max);
  }
  store.setState({ ...store.getInitialState() });
});

test('关闭导出弹窗只隐藏 UI，真实百分比缺失不伪造', () => {
  store.setState({ ...store.getInitialState(), exportModalOpen: true, exportState: { status: 'exporting', taskId: 'task', progress: 25 } });
  store.getState().closeExport();
  assert.equal(store.getState().exportModalOpen, false);
  assert.equal(store.getState().exportState.status, 'exporting');
  assert.equal(store.getState().exportState.taskId, 'task');
  assert.equal(exportProgress({}), null);
  assert.equal(exportProgress({ progress: 0 }), 0);
  assert.equal(exportProgress({ progress_percent: 65 }), 65);
  assert.equal(exportProgress({ progress: 'bad' }), null);
  assert.equal(exportProgress({ progress: 150 }), 100);
  store.setState({ ...store.getInitialState() });
});

test('新建草稿按输入分镜顺序连续排列 V1，重复资产保留，异常素材跳过', () => {
  const video = { id: 'v', asset_type: 'video', file_url: '/v.mp4', duration: 4.5 };
  const timeline = buildInitialStoryboardTimeline([video, { ...video, id: 'b', duration: 3 },
    { ...video, asset_type: 'image' }, { ...video, duration: null }, { ...video, id: null }, video]);
  assert.deepEqual(timeline.map((item) => item.clip_id), ['v', 'b', 'v']);
  assert.deepEqual(timeline.map((item) => item.start), [0, 4.5, 7.5]);
  assert.ok(timeline.every((item) => item.track === 'V1' && item.offset === 0 && item.speed === 1));
  assert.deepEqual(buildInitialStoryboardTimeline([]), []);
});

test('正式分镜读回的有效配音进入当前分集素材区，新建草稿仅预填 V1 视频', async () => {
  const [shotId, videoId, candidateId, voiceId, staleId, missingUrlId, otherVoiceId] = Array.from({ length: 7 }, () => crypto.randomUUID());
  const dialogue = { speaker: '阿莲', text: '停一下', voiceRef: 'voice:one', speed: 1.25 };
  const clip = { assetId: voiceId, durationMs: 848, dialogueIndex: 0, transcript: '停一下', voiceRef: 'voice:one', dialogueSpeed: 1.25 };
  const shot = {
    id: shotId, episodeId, shotNumber: 7, dialogues: [dialogue, dialogue, dialogue], subjectIds: [], creationForm: { references: [] },
    finalVideoAssetId: videoId, finalVideoCandidateId: candidateId,
    audioClips: [clip, { ...clip, assetId: staleId, dialogueIndex: 1, dialogueSpeed: 1 }, { ...clip, assetId: missingUrlId, dialogueIndex: 2 }],
  };
  const otherShot = { ...shot, id: crypto.randomUUID(), episodeId: otherEpisodeId, finalVideoAssetId: null, finalVideoCandidateId: null,
    dialogues: [dialogue], audioClips: [{ ...clip, assetId: otherVoiceId }] };
  const storyboardPath = id => `/api/v1/drama-episodes/${id}/storyboard`;
  const resolvePath = '/api/v1/assets/resolve';
  const assetUrl = id => `https://media.example/${id}`;
  const previous = { fetch: globalThis.fetch, localStorage: globalThis.localStorage, window: globalThis.window };
  const requests = [];
  globalThis.window = { dispatchEvent: () => {} };
  globalThis.localStorage = storage();
  globalThis.fetch = async (url, options) => {
    requests.push(url);
    if (url === storyboardPath(episodeId)) return Response.json({ set: null, shots: [shot] });
    if (url === storyboardPath(otherEpisodeId)) return Response.json({ set: null, shots: [otherShot] });
    assert.equal(url, resolvePath);
    assert.equal(options.method, 'POST');
    const body = JSON.parse(options.body);
    assert.equal(body.dramaProjectId, projectId);
    return Response.json({ materials: [], assets: body.assetIds.map(id => ({
      assetId: id, available: true, contentType: id === videoId ? 'video/mp4' : 'audio/mpeg',
      durationSeconds: id === videoId ? 4.5 : 2, originalUrl: id === missingUrlId ? null : assetUrl(id),
    })) });
  };
  try {
    const current = await getFinalizedStoryboardMedia(projectId, episodeId);
    const other = await getFinalizedStoryboardMedia(projectId, otherEpisodeId);
    const finalized = [...current, ...other];
    const { assets, unavailable } = resolveFinalizedStoryboardAssets(finalized);
    assert.equal(unavailable, 0);
    assert.deepEqual(assets.map(asset => asset.id), [videoId, voiceId, otherVoiceId]);
    const selected = selectFinalizedStoryboardAssets(assets, finalized, episodeId);
    assert.deepEqual(selected.map(asset => [asset.id, asset.asset_type, asset.name, asset.duration, asset.file_url]), [
      [videoId, 'video', '分镜7定稿素材', 4.5, assetUrl(videoId)],
      [voiceId, 'audio', '分镜7配音 · 阿莲', 0.848, assetUrl(voiceId)],
    ]);
    const { timeline, skipped } = await prepareInitialStoryboardTimeline(projectId, episodeId);
    assert.deepEqual(timeline.map(item => [item.type, item.clip_id, item.track, item.start, item.duration]), [['video', videoId, 'V1', 0, 4.5]]);
    assert.equal(skipped, 0);
    assert.deepEqual(requests, [storyboardPath(episodeId), resolvePath, storyboardPath(otherEpisodeId), resolvePath, storyboardPath(episodeId), resolvePath]);
  } finally {
    Object.assign(globalThis, previous);
  }
});

test('创作音频仅建立草稿引用，不创建或修改项目资产', async () => {
  const originalFetch = globalThis.fetch;
  const originalStorage = globalThis.localStorage;
  const originalWindow = globalThis.window;
  globalThis.window = { dispatchEvent: () => {} };
  globalThis.localStorage = storage();
  const source = { assetId, available: true, contentType: 'audio/mpeg', originalUrl: 'https://media.example/voice.mp3', durationSeconds: 7 };
  const lookups = [];
  let sourceScope;
  globalThis.fetch = async (url, options = {}) => {
    assert.equal(url, '/api/v1/assets/resolve');
    const input = JSON.parse(options.body);
    lookups.push(input);
    return Response.json({ assets: [{ ...source, available: source.available && sourceScope === input.dramaProjectId }], materials: [] });
  };
  try {
    for (sourceScope of [undefined, projectId]) {
      const asset = await prepareCompositionAsset({ id: assetId }, projectId, 'audio');
      assert.equal(asset.id, assetId);
      assert.equal(asset.file_url, source.originalUrl);
      store.setState({ ...store.getInitialState() });
      store.getState().addAsset({ ...asset, fileUrl: asset.file_url, duration: 7 });
      assert.equal(store.getState().segments[0].sourceUrl, source.originalUrl);
      assert.equal(serializeTimeline(store.getState().segments)[0].clip_id, assetId);
    }
    assert.deepEqual(lookups.map(input => input.dramaProjectId), [undefined, undefined, projectId]);
    source.available = false;
    await assert.rejects(prepareCompositionAsset({ id: assetId }, projectId, 'audio'), /不可用/);
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.localStorage = originalStorage;
    globalThis.window = originalWindow;
    store.setState({ ...store.getInitialState() });
  }
});

test('移除转场后，新旧图片片段保存均显式关闭转场', () => {
  for (const transition of [undefined, 'fade', 'none']) {
    const [item] = serializeTimeline([{ id: 'image', type: 'image', assetId: 'asset', start: 0, duration: 3, transition }]);
    assert.equal(item.transition, 'none');
    assert.equal(item.duration, 3);
  }
});

test('普通 848ms 配音在刷新与倍速后仍读实际音源末端，左裁和拆分只保留原尾部语义', async () => {
  const asset = { id: assetId, asset_type: 'audio', duration: 0.848, name: '镜头配音' };
  const serialize = () => buildCompositionBody({ ...row, timeline: store.getState().buildTimeline() }).timeline;
  const round = value => Number(value.toFixed(6));
  const enter = (timeline) => store.getState().init({ projectId, compId, episodeId, compositions: [normalizeComposition({ ...row, timeline })] });
  try {
    store.setState({ ...store.getInitialState(), album: [asset] });
    await enter([]);
    store.getState().addAsset(asset);
    assert.deepEqual(serialize().map(item => [item.kind, item.sourceStartSeconds, item.durationSeconds, item.useSourceEnd]),
      [['audio', 0, 0.848, true]]);
    await enter(serialize());
    let segment = store.getState().segments[0];
    store.getState().setSpeed(segment.id, 2);
    assert.equal(serialize()[0].useSourceEnd, true);
    assert.equal(serialize()[0].durationSeconds, 0.424);
    store.setState({ selectedId: segment.id, cursor: 0.12 });
    store.getState().trimSelected('left');
    let [encoded] = serialize();
    assert.deepEqual([encoded.startSeconds, encoded.sourceStartSeconds, round(encoded.durationSeconds), encoded.useSourceEnd],
      [0.12, 0.24, 0.304, true]);
    await enter(serialize());
    segment = store.getState().segments[0];
    store.setState({ selectedId: segment.id, cursor: 0.22 });
    store.getState().splitSelected();
    assert.deepEqual(serialize().map(item => [round(item.startSeconds), round(item.sourceStartSeconds), round(item.durationSeconds), item.useSourceEnd]),
      [[0.12, 0.24, 0.1, undefined], [0.22, 0.44, 0.204, true]]);
    await enter(serialize());
    assert.equal(round(store.getState().segments[0].duration), 0.1);
    assert.equal(store.getState().segments[1].useSourceEnd, true);
    store.setState({ selectedId: store.getState().segments[1].id, cursor: 0.31 });
    store.getState().trimSelected('right');
    assert.ok(serialize().every(item => !Object.hasOwn(item, 'useSourceEnd')));
    assert.equal(round(serialize()[1].sourceStartSeconds), 0.44);

    await enter([{ kind: 'audio', track: 0, assetId, startSeconds: 0, sourceStartSeconds: 0, durationSeconds: 0.848 }]);
    assert.equal(serialize()[0].durationSeconds, 0.848);
    assert.equal(Object.hasOwn(serialize()[0], 'useSourceEnd'), false);
    store.getState().addAsset(asset);
    const fresh = store.getState().segments.at(-1);
    store.getState().updateSegment(fresh.id, { duration: 0.7 });
    [encoded] = serialize().slice(-1);
    assert.equal(encoded.durationSeconds, 0.7);
    assert.equal(Object.hasOwn(encoded, 'useSourceEnd'), false);
  } finally { store.setState({ ...store.getInitialState() }); }
});

test('工程 PATCH 区分省略与显式空值，读回完整原声、偏移、字幕与轨道', () => {
  const jsonBody = options => JSON.parse(JSON.stringify(buildCompositionBody(options)));
  assert.deepEqual(jsonBody({}), {});
  assert.deepEqual(jsonBody({ libraryAssetIds: [], trackSettings: {}, subtitleStyle: null }), { libraryAssetIds: [], trackSettings: [], subtitleStyle: null });
  const raw = { ...row, libraryAssetIds: [assetId], trackSettings: [{ kind: 'audio', index: 1, volume: 0, isMain: true, excludeGaps: false }],
    timeline: [
      { kind: 'video', track: 0, assetId, startSeconds: 0, durationSeconds: 2, sourceStartSeconds: 1, hasAudio: false,
        visualTransform: { x: 0, y: 0, scale: 1, rotation: 0, fit: 'manual', width: 540, height: 960 } },
      { kind: 'audio', track: 1, assetId, startSeconds: 0, durationSeconds: 2, sourceStartSeconds: 1, volume: 0, muted: false },
      { kind: 'subtitle', track: 0, text: '旁白', startSeconds: 0.5, durationSeconds: 1.25,
        style: { font: 'serif', alignment: 'bottom', margin: 108, color: '#aaeeffff' } },
    ] };
  const normalized = normalizeComposition(raw);
  assert.deepEqual(normalized.libraryAssetIds, [assetId]);
  assert.deepEqual(normalized.trackSettings, { A2: { volume: 0, isMain: true, excludeGaps: false } });
  const saved = jsonBody(normalized);
  assert.deepEqual(saved.trackSettings, raw.trackSettings);
  assert.deepEqual(saved.timeline.slice(0, 2), raw.timeline.slice(0, 2));
  assert.equal(saved.timeline[2].startSeconds, 0.5);
  assert.equal(saved.timeline[2].durationSeconds, 1.25);
  assert.equal(subtitleDisplayStyle(normalized.timeline[2].style).y, 90);
  assert.equal(saved.timeline[2].style.margin, 108);
  assert.equal('positionY' in saved.timeline[2].style, false);
  assert.equal('positionX' in saved.timeline[2].style, false);
  assert.equal('textAlign' in saved.timeline[2].style, false);
  assert.equal('fontFamily' in saved.timeline[2].style, false);
  assert.equal(subtitleDisplayStyle(normalized.timeline[2].style).fontFamily, 'serif');
  assert.equal(saved.timeline[2].style.color, '#aaeeff');
  const modified = { ...normalized.timeline[2], style: { ...normalized.timeline[2].style, fontFamily: 'Microsoft YaHei', outline: 7, outlineOn: false } };
  for (const resolution of ['720p', '1080p', '4k']) {
    const [subtitle] = jsonBody({ ...normalized, resolution, timeline: [modified] }).timeline;
    assert.equal(subtitle.style.margin, 108);
    assert.equal(subtitle.style.fontFamily, 'Microsoft YaHei');
    assert.equal(subtitle.style.outline, 7);
    assert.equal(subtitle.style.outlineOn, false);
    assert.equal(subtitleDisplayStyle(normalizeComposition({ ...raw, timeline: [subtitle] }).timeline[0].style).fontFamily, 'Microsoft YaHei');
  }
});

test('已显式调整的字幕位置和对齐原样回读，默认值保留继承关系', async () => {
  const raw = { ...row, subtitleStyle: { alignment: 'top', margin: 108, positionX: 44 },
    timeline: [
      { kind: 'subtitle', track: 0, text: '零坐标', startSeconds: 0, durationSeconds: 1,
        style: { positionX: 0, positionY: 0, textAlign: 'right' } },
      { kind: 'subtitle', track: 0, text: '读取继承', startSeconds: 2, durationSeconds: 1 },
    ],
  };
  store.setState({ ...store.getInitialState(), loaded: false });
  await store.getState().init({ projectId, compId, episodeId, compositions: [normalizeComposition(raw)] });
  try {
    const [edited, inherited] = store.getState().segments;
    assert.deepEqual(edited.style, { x: 0, y: 0, align: 'right' });
    assert.equal(subtitleDisplayStyle(inherited.style, store.getState().subtitleStyle).x, 44);
    assert.equal(subtitleDisplayStyle(inherited.style, store.getState().subtitleStyle).y, 10);
    store.getState().previewSubtitle(edited.id, { style: { x: 17.5, align: 'left' } });
    const encoded = JSON.parse(JSON.stringify(buildCompositionBody({ ...raw, timeline: store.getState().buildTimeline() })));
    assert.deepEqual(encoded.timeline[0].style, { positionX: 17.5, positionY: 0, textAlign: 'left' });
    assert.equal('style' in encoded.timeline[1], false);
    assert.deepEqual(normalizeComposition({ ...raw, timeline: encoded.timeline }).timeline[0].style, { x: 17.5, y: 0, align: 'left' });
  } finally { store.setState({ ...store.getInitialState() }); }
});

test('声音字段分类型输出，同素材多个引用保留', () => {
  const items = serializeTimeline([
    { id: 'v', type: 'video', assetId: 'a', duration: 2, hasAudio: false },
    { id: 'a', type: 'audio', assetId: 'a', duration: 2, volume: 1.555 },
    { id: 's', type: 'subtitle', duration: 2, text: '字幕' },
  ]);
  assert.equal(items[0].has_audio, false);
  assert.equal(items[1].volume, 1.56);
  assert.equal(items[1].clip_id, items[0].clip_id);
  assert.equal('clip_id' in items[2], false);
  assert.equal('volume' in items[0], false);
});

test('初始化恢复音量、原声开关、素材引用和轨道设置', async () => {
  store.setState({ ...store.getInitialState(), album: [{ id: 'asset', type: 'video', duration: 10 }] });
  await store.getState().init({ projectId: 'p', compId: 'c', compositions: [{
    id: 'c', libraryAssetIds: ['asset', 'unavailable'], trackSettings: { V2: { hidden: true, volume: 0, isMain: true }, A2: { isMain: true }, S3: { isMain: true } },
    timeline: [
      { type: 'video', clip_id: 'asset', track: 'V2', duration: 2, has_audio: false },
      { type: 'audio', clip_id: 'asset', track: 'A2', duration: 2, volume: 2 },
    ],
  }] });
  assert.equal(store.getState().segments[0].hasAudio, false);
  assert.equal(store.getState().hasDetachedAudio(store.getState().segments[0].id), true);
  assert.equal(store.getState().segments[1].volume, 2);
  assert.equal(store.getState().trackSettings.V2.hidden, true);
  assert.deepEqual(store.getState().mainTracks, { V: 'V2', A: 'A2', S: 'S3' });
  assert.deepEqual(store.getState().libraryAssetIds, ['asset', 'unavailable']);
  store.setState({ projectId: null });
});

test('素材新增与移除、轨道静音、片段音量均标记待保存', () => {
  store.setState({ ...store.getInitialState(), loaded: true });
  store.getState().addLibraryAssets([{ id: 'b' }, { id: 'a' }]);
  assert.deepEqual(store.getState().libraryAssetIds, ['b', 'a']);
  assert.equal(store.getState().dirty, true);
  store.getState().removeAsset('a');
  assert.deepEqual(store.getState().libraryAssetIds, ['b']);
  store.setState({ dirty: false });
  store.getState().setTrackSetting('A1', { volume: 0 });
  assert.equal(store.getState().dirty, true);
  store.setState({ dirty: false, segments: [{ id: 'a', type: 'audio', duration: 2 }] });
  const before = store.getState();
  store.getState().previewAudioVolume('a', 1.5);
  store.getState().commitAudioVolume(before);
  assert.equal(store.getState().dirty, true);
});

test('保存实际请求携带新字段，400 保留未保存状态与原时间线', async () => {
  const originalFetch = globalThis.fetch;
  const originalStorage = globalThis.localStorage;
  const originalWindow = globalThis.window;
  globalThis.window = { dispatchEvent: () => {} };
  globalThis.localStorage = storage();
  const requests = [];
  globalThis.fetch = async (url, options) => {
    requests.push({ url, body: JSON.parse(options.body), method: options.method });
    return Response.json({ ...row, ...JSON.parse(options.body), revision: requests.length + 1 });
  };
  try {
    store.setState({ ...store.getInitialState(), projectId, compositionId: compId, compositionRevision: 1, loaded: false,
      dirty: true, libraryAssetIds: [assetId], trackSettings: { A1: { volume: 0, excludeGaps: false } },
      segments: [{ id: 'v', assetId, type: 'video', duration: 2, hasAudio: false }] });
    await store.getState().save();
    assert.equal(requests[0].method, 'PATCH');
    assert.equal(requests[0].url, `/api/v1/drama-compositions/${compId}`);
    assert.equal(requests[0].body.baseRevision, 1);
    assert.deepEqual(requests[0].body.libraryAssetIds, [assetId]);
    assert.equal(requests[0].body.trackSettings[0].volume, 0);
    assert.equal(requests[0].body.trackSettings[0].excludeGaps, false);
    assert.equal(requests[0].body.timeline[0].hasAudio, false);
    assert.equal(store.getState().dirty, false);
    assert.equal(store.getState().saveError, null);
    assert.equal(store.getState().saveSequence, 1);
    store.getState().setMainTrack('V1');
    assert.equal(store.getState().dirty, true);
    await store.getState().save();
    assert.equal(requests.at(-1).body.trackSettings.find(track => track.kind === 'video').isMain, true);
    const saved = requests.at(-1).body;
    await store.getState().init({ projectId, compId, compositions: [normalizeComposition({ ...row, ...saved, revision: 3 })] });
    assert.equal(store.getState().mainTracks.V, 'V1');
    assert.equal(store.getState().trackSettings.A1.excludeGaps, false);
    store.getState().setMainTrack('V1');
    await store.getState().save();
    assert.equal(requests.at(-1).body.trackSettings.find(track => track.kind === 'video').isMain, false);
    await store.getState().init({ projectId, compId, compositions: [normalizeComposition({ ...row, ...requests.at(-1).body, revision: 4 })] });
    assert.deepEqual(store.getState().mainTracks, { V: null, A: null, S: null });
    globalThis.fetch = async () => Response.json({ error: { code: 'BODY_INVALID', message: '保存内容不合法' } }, { status: 400 });
    store.setState({ segments: [], dirty: true });
    await assert.rejects(store.getState().save(), /保存内容不合法/);
    assert.equal(store.getState().dirty, true);
    assert.deepEqual(store.getState().segments, []);
    assert.match(store.getState().saveError, /保存内容不合法/);
    assert.equal(store.getState().saving, false);
    const sequenceBeforeRetry = store.getState().saveSequence;
    globalThis.fetch = async () => Response.json({ ...row, revision: 5 });
    const retry = store.getState().save();
    await Promise.resolve(); await Promise.resolve();
    assert.equal(store.getState().saving, true);
    assert.equal(store.getState().saveError, null);
    await retry;
    assert.equal(store.getState().saveSequence, sequenceBeforeRetry + 1);
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.localStorage = originalStorage;
    globalThis.window = originalWindow;
    store.setState({ projectId: null });
  }
});


test('并发保存按顺序提交，后一次保存包含最新构图', async () => {
  const originalFetch = globalThis.fetch;
  const originalStorage = globalThis.localStorage;
  const originalWindow = globalThis.window;
  globalThis.localStorage = storage();
  globalThis.window = { dispatchEvent: () => {} };
  const writes = [];
  let release;
  globalThis.fetch = async (_url, options) => {
    writes.push(JSON.parse(options.body));
    if (writes.length === 1) await new Promise(resolve => { release = resolve; });
    return Response.json({ ...row, revision: writes.length + 1 });
  };
  try {
    store.setState({ ...store.getInitialState(), projectId, compositionId: compId, compositionRevision: 1, loaded: true, dirty: true,
      segments: [{ id: 'v', assetId, type: 'video', duration: 3, track: 'V1', visualTransform: { version: 1, mode: 'cover' } }] });
    const first = store.getState().save();
    await new Promise(resolve => setTimeout(resolve, 0));
    store.getState().updateSegment('v', { visualTransform: { version: 1, mode: 'manual', center_x: 0.5, center_y: 0.5, width: 2, height: 1 } });
    const second = store.getState().save();
    assert.equal(writes.length, 1);
    release();
    await Promise.all([first, second]);
    assert.equal(writes.length, 2);
    assert.equal(writes[0].timeline[0].visualTransform.fit, 'cover');
    assert.equal(writes[1].timeline[0].visualTransform.fit, 'manual');
    assert.deepEqual(writes.map(write => write.baseRevision), [1, 2]);
    assert.equal(store.getState().dirty, false);
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.localStorage = originalStorage;
    globalThis.window = originalWindow;
    store.setState({ projectId: null, dirty: false });
  }
});

test('导出窗口可收起重开，当前工程任务完成自动弹出，其他工程不受影响', async () => {
  const original = { fetch: globalThis.fetch, localStorage: globalThis.localStorage, sessionStorage: globalThis.sessionStorage, window: globalThis.window };
  const previousExports = renders.getState();
  let update;
  globalThis.localStorage = storage();
  globalThis.sessionStorage = storage();
  globalThis.window = new EventTarget();
  setAuthSession({ userId: 'owner', sessionId: 'test-editor' });
  globalThis.fetch = async () => assert.fail('导出窗口交互不发请求');
  renders.setState({ tasks: [], watch: async (_record, _signal, callback) => { update = callback; } });
  store.setState({ ...store.getInitialState(), projectId, compositionId: compId, compositionRevision: 2, episodeId, dirty: false,
    segments: [{ id: 'v', type: 'video', assetId, duration: 3 }] });
  try {
    await store.getState().startExport();
    update({ projectId, compositionId: compId, taskId: 'export-test', status: 'exporting' });
    store.getState().closeExport();
    update({ projectId, compositionId: compId, taskId: 'export-test', status: 'exporting', progress: 50 });
    assert.equal(store.getState().exportModalOpen, false);
    store.getState().openExport();
    assert.equal(store.getState().exportModalOpen, true);
    store.getState().closeExport();
    update({ projectId, compositionId: compId, taskId: 'export-test', status: 'completed', assetId: 'result' });
    assert.equal(store.getState().exportModalOpen, true);
    assert.equal(store.getState().exportState.assetId, 'result');
    store.getState().closeExport();
    update({ projectId, compositionId: compId, taskId: 'export-test', status: 'completed', assetId: 'result' });
    assert.equal(store.getState().exportModalOpen, false);
    store.setState({ compositionId: 'other' });
    update({ projectId, compositionId: compId, taskId: 'export-test', status: 'completed' });
    assert.equal(store.getState().exportModalOpen, false);
  } finally {
    Object.assign(globalThis, original);
    renders.setState(previousExports, true);
    store.setState({ ...store.getInitialState() });
  }
});

test('成片渲染提交回包或读回丢失后，按原请求和原任务继续，跨账号不可恢复', async () => {
  const original = { fetch: globalThis.fetch, localStorage: globalThis.localStorage, window: globalThis.window };
  globalThis.localStorage = storage();
  globalThis.window = new EventTarget();
  renders.setState({ tasks: [] });
  const draft = { ownerId: 'owner', projectId, episodeId, compositionId: compId, baseRevision: 4, name: '成片 A' };
  const renderId = crypto.randomUUID();
  const calls = [];
  globalThis.fetch = async (url, options) => {
    const body = options.body ? JSON.parse(options.body) : null;
    calls.push({ url, body, method: options.method });
    const receipt = { id: renderId, projectId, episodeId, compositionId: compId, baseRevision: 4, requestId: calls[0].body.requestId };
    if (calls.length === 1) throw new TypeError('lost submit acknowledgment');
    if (calls.length === 2) return Response.json({ ...receipt, state: 'unknown' }, { status: 202 });
    return Response.json({ ...receipt, state: 'succeeded', assetId });
  };
  try {
    const signal = getAuthRequestSignal();
    await renders.getState().watch(draft, signal);
    const originalTask = readPendingCompositionRender(draft);
    assert.equal(renders.getState().tasks.at(-1).status, 'unknown');
    assert.equal(readPendingCompositionRender({ ...draft, ownerId: 'different' }), undefined);
    renders.setState({ tasks: [] });
    await renders.getState().watch({ ...draft, baseRevision: 6 }, signal);
    assert.deepEqual(calls[0].body, calls[1].body);
    assert.equal(readPendingCompositionRender(draft).renderId, renderId);
    await renders.getState().watch(draft, signal);
    assert.equal(calls[2].url, `/api/v1/drama-compositions/${compId}/renders/${renderId}`);
    assert.equal(readPendingCompositionRender(draft), undefined);
    assert.deepEqual(renders.getState().tasks.map(({ taskId, status, assetId: id }) => ({ taskId, status, id })),
      [{ taskId: originalTask.taskId, status: 'completed', id: assetId }]);
  } finally {
    Object.assign(globalThis, original);
    renders.setState({ tasks: [] });
  }
});

test('旧草稿原声已关闭且独立音频已删除时恢复后仍不能分离', async () => {
  store.setState({ ...store.getInitialState(), album: [{ id: 'asset', type: 'video', duration: 10 }] });
  await store.getState().init({ projectId: 'p', compId: 'c', compositions: [{
    id: 'c', timeline: [{ type: 'video', clip_id: 'asset', duration: 2, has_audio: false }],
  }] });
  const video = store.getState().segments[0];
  assert.equal(store.getState().hasDetachedAudio(video.id), true);
  const before = store.getState().segments;
  store.getState().detachAudio(video.id);
  assert.equal(store.getState().segments, before);
  assert.equal(store.getState().buildTimeline()[0].has_audio, false);
  store.setState({ projectId: null });
});
