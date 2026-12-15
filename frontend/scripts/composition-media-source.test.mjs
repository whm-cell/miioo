import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { after, test } from 'node:test';
import { createTestViteServer } from './lib/create-test-vite-server.mjs';

const server = await createTestViteServer({ server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom' });
after(() => server.close());
const { compositionMediaSource } = await server.ssrLoadModule('/src/utils/CompositionMediaSource.js');
const { finalizedMediaToAsset, getFinalizedStoryboardMedia, resolveFinalizedStoryboardAssets, selectFinalizedStoryboardAssets, getMissingCompositionAssets } = await server.ssrLoadModule('/src/utils/FinalizedStoryboardAssets.js');
const { prepareCompositionAsset } = await server.ssrLoadModule('/src/api/CompositionAssetImport.js');
const { apiCompositionPreview, createCompositionVideoSources } = await server.ssrLoadModule('/src/api/CompositionPreview.js');
const { setAuthSession, clearAuthSession } = await server.ssrLoadModule('/src/api/request.js');
const { useCompositionEditorStore: store, serializeTimeline } = await server.ssrLoadModule('/src/stores/compositionEditorStore.js');
const original = 'https://example.test/original-1280x720.mp4?signature=preserved';
const attachment = 'https://example.test/original-1280x720.mp4?signature=download';
const preview = 'https://example.test/preview-864x496.mp4';
const shot = { id: 'shot', episode_id: 'episode', shot_number: 1 };

test('视频优先使用原件签名，缺少原件时按下载地址回退', () => {
  const asset = { asset_type: 'video', file_url: preview, downloadUrl: attachment };
  assert.equal(compositionMediaSource({ ...asset, originalUrl: original }), original);
  assert.equal(compositionMediaSource({ ...asset, original_url: original, download_url: attachment }), original);
  assert.equal(compositionMediaSource({ ...asset, download_url: '/download.mp4' }), '/download.mp4');
});

test('视频使用原文件并保留签名，图片仍用文件地址', () => {
  for (const download of [{ download_url: original }, { downloadUrl: original }]) {
    assert.equal(compositionMediaSource({ asset_type: 'video', file_url: preview, ...download }), original);
    const asset = finalizedMediaToAsset({ shot, media: { asset_id: 'asset', media_type: 'video', url: preview, ...download } });
    assert.equal(asset.file_url, original);
    assert.equal(asset.metadata_json.storyboard_media_url, preview);
  }
  assert.equal(compositionMediaSource({ asset_type: 'image', file_url: '/image.png', download_url: '/attachment' }), '/image.png');
  assert.equal(compositionMediaSource({ asset_type: 'video', file_url: '/uploaded.mp4' }), '/uploaded.mp4');
});

test('正式定稿按资产 ID 筛选，刷新从当前项目解析草稿原件', async () => {
  const previous = { fetch: globalThis.fetch, localStorage: globalThis.localStorage };
  globalThis.localStorage = { getItem: () => null };
  const projectId = crypto.randomUUID();
  const assetId = crypto.randomUUID();
  const calls = [];
  globalThis.fetch = async (url, options) => {
    calls.push({ url, body: JSON.parse(options.body) });
    return Response.json({ assets: [{ assetId, available: true, contentType: 'video/mp4', originalUrl: original, downloadUrl: attachment }], materials: [] });
  };
  try {
    const media = { mediaType: 'video', url: original, assetId, preview_video_url: preview };
    const result = resolveFinalizedStoryboardAssets([{ shot, media }, { shot, media: { ...media, url: null } }]);
    assert.equal(result.unavailable, 1);
    assert.deepEqual(result.assets.map((a) => a.file_url), [original]);
    assert.equal(calls.length, 0);
    assert.equal(selectFinalizedStoryboardAssets(result.assets.map((a) => ({ ...a, fileUrl: a.file_url })), [{ shot, media }], 'episode').length, 1);
    const missing = await getMissingCompositionAssets(projectId, [{ clip_id: assetId }], []);
    assert.deepEqual(calls, [{ url: '/api/v1/assets/resolve', body: { assetIds: [assetId], materialIds: [], dramaProjectId: projectId } }]);
    assert.equal(missing[0].originalUrl, original);
    assert.equal(missing[0].download_url, attachment);
    assert.equal(compositionMediaSource(missing[0]), original);
  } finally { Object.assign(globalThis, previous); }
});

test('分镜定稿和素材库导入分别保留原件与下载签名', async () => {
  const previous = { fetch: globalThis.fetch, localStorage: globalThis.localStorage };
  globalThis.localStorage = { getItem: () => null };
  const projectId = crypto.randomUUID();
  const episodeId = crypto.randomUUID();
  const assetId = crypto.randomUUID();
  globalThis.fetch = async url => {
    if (url === `/api/v1/drama-episodes/${episodeId}/storyboard`) return Response.json({ shots: [{
      id: crypto.randomUUID(), episodeId, shotNumber: 1, audioClips: [], subjectIds: [], dialogues: [],
      creationForm: { references: [] }, finalVideoAssetId: assetId, finalVideoCandidateId: crypto.randomUUID(),
    }] });
    assert.equal(url, '/api/v1/assets/resolve');
    return Response.json({ assets: [{ assetId, available: true, contentType: 'video/mp4', originalUrl: original,
      downloadUrl: attachment, previewVideoUrl: preview, width: 1280, height: 720, expiresIn: 300 }], materials: [] });
  };
  try {
    const [finalized] = await getFinalizedStoryboardMedia(projectId, episodeId);
    assert.equal(finalized.media.originalUrl, original);
    const imported = await prepareCompositionAsset({ id: assetId }, projectId, 'video');
    globalThis.fetch = () => assert.fail('有效签名不应重签或额外下载视频');
    for (const asset of [finalizedMediaToAsset(finalized), imported]) {
      assert.equal(asset.originalUrl, original);
      assert.equal(asset.download_url, attachment);
      assert.equal(compositionMediaSource(asset), original);
      const sources = createCompositionVideoSources(projectId, [asset]);
      assert.equal((await sources.read(assetId)).originalUrl, original);
      assert.deepEqual(await apiCompositionPreview(projectId, assetId, { sources }), { url: preview, ratio: { num: 1280, den: 720 } });
      assert.equal((await apiCompositionPreview(projectId, assetId, { sources, quality: 'original' })).url, original);
      sources.dispose();
    }
  } finally { Object.assign(globalThis, previous); }
});

test('新加轨道与旧草稿恢复都读取原文件，保留时间线参数', async () => {
  const asset = { id: 'asset', asset_type: 'video', duration: 10, fileUrl: original, videoUrl: original };
  store.setState({ ...store.getInitialState(), album: [asset] });
  store.getState().addAsset(asset);
  assert.equal(store.getState().segments[0].sourceUrl, original);
  const timeline = [{ clip_id: 'asset', type: 'video', track: 'V1', start: 0, duration: 4, offset: 2, speed: 1 }];
  await store.getState().init({ projectId: 'project', compId: 'draft', episodeId: 'episode', compositions: [{ id: 'draft', episodeId: 'episode', timeline }] });
  const segment = store.getState().segments[0];
  assert.equal(segment.sourceUrl, original);
  assert.equal(segment.offset, 2);
  assert.equal(segment.duration, 4);
  const serialized = serializeTimeline([segment])[0];
  assert.equal(serialized.clip_id, 'asset');
  assert.equal(serialized.offset, 2);
  assert.equal('sourceUrl' in serialized, false);
});

test('受控原文件经登录请求读取，外部直链不附加登录头，错误不退回预览', async () => {
  const { isProtectedCompositionSource, loadCompositionMediaBlob } = await server.ssrLoadModule('/src/api/CompositionMediaPlayback.js');
  const previous = { fetch: globalThis.fetch, localStorage: globalThis.localStorage, window: globalThis.window };
  globalThis.window = { location: { origin: 'https://app.test' } };
  globalThis.localStorage = { getItem: () => null };
  const source = '/api/projects/p/storyboards/s/media-candidates/m/download';
  globalThis.fetch = async (url, options) => {
    assert.equal(url, source);
    assert.equal(options.credentials, 'include');
    assert.equal(options.headers.get('Authorization'), null);
    return new Response('original-video', { headers: { 'Content-Type': 'video/mp4' } });
  };
  try {
    assert.equal(isProtectedCompositionSource(source), true);
    assert.equal(isProtectedCompositionSource('https://outside.test' + source), false);
    assert.equal(isProtectedCompositionSource(original), false);
    assert.equal((await loadCompositionMediaBlob(source)).type, 'video/mp4');
    globalThis.fetch = async () => new Response('failure', { status: 500 });
    await assert.rejects(loadCompositionMediaBlob(source), /500/);
    globalThis.fetch = async () => Response.json({ detail: '不可用' });
    await assert.rejects(loadCompositionMediaBlob(source), /无效/);
  } finally { Object.assign(globalThis, previous); }
});

test('草稿签名从请求起算，预览、封面、时间轴在到期后只共用一笔真实 HTTP 重签', async t => {
  const projectId = crypto.randomUUID();
  const assetId = crypto.randomUUID();
  const calls = [];
  const http = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    calls.push([req.method, req.url, JSON.parse(body)]);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ assets: [{ assetId, available: true, contentType: 'video/mp4',
      originalUrl: original + calls.length, previewVideoUrl: preview + calls.length,
      posterUrl: '/poster-' + calls.length, expiresIn: 300 }], materials: [] }));
  });
  await new Promise(resolve => http.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => http.close(resolve)));
  const send = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', (url, options) => send('http://127.0.0.1:' + http.address().port + url, options));
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const assets = await getMissingCompositionAssets(projectId, [{ clip_id: assetId }], []);
  const sources = createCompositionVideoSources(projectId, assets);
  t.after(() => sources.dispose());
  now += 299999;
  assert.equal((await sources.read(assetId)).originalUrl, original + '1');
  assert.equal(calls.length, 1);
  now++;
  const controller = new AbortController();
  const exiting = apiCompositionPreview(projectId, assetId, { sources, signal: controller.signal });
  const playing = apiCompositionPreview(projectId, assetId, { sources });
  const strip = apiCompositionPreview(projectId, assetId, { sources, quality: 'original' });
  const cover = sources.read(assetId);
  controller.abort();
  await assert.rejects(exiting, { name: 'AbortError' });
  assert.equal((await playing).url, preview + '2');
  assert.equal((await strip).url, original + '2');
  assert.equal((await cover).posterUrl, '/poster-2');
  sources.expire(assetId, original + '1');
  assert.equal((await sources.read(assetId)).originalUrl, original + '2');
  const expected = ['POST', '/api/v1/assets/resolve', { assetIds: [assetId], materialIds: [], dramaProjectId: projectId }];
  assert.deepEqual(calls, [expected, expected]);
  sources.expire(assetId, preview + '2');
  assert.equal((await sources.read(assetId)).originalUrl, original + '3');
  assert.equal(calls.length, 3);
});

test('项目持有失效时拒绝缓存旧签名，恢复后按需重取，不从个人库或直传绕过', async t => {
  const projectId = crypto.randomUUID();
  const assetId = crypto.randomUUID();
  const removed = [];
  const sources = createCompositionVideoSources(projectId, [], id => removed.push(id));
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, '/api/v1/assets/resolve');
    assert.equal(JSON.parse(options.body).dramaProjectId, projectId);
    calls++;
    return Response.json({ assets: [calls === 2 ? { assetId, available: false } : {
      assetId, available: true, originalUrl: original + calls, contentType: 'video/mp4', expiresIn: 300,
    }], materials: [] });
  });
  assert.equal((await sources.read(assetId)).originalUrl, original + '1');
  sources.expire(assetId, original + '1');
  await assert.rejects(sources.read(assetId), /暂不可用/);
  assert.deepEqual(removed, [assetId]);
  assert.equal(calls, 2);
  assert.equal((await sources.read(assetId)).originalUrl, original + '3');
  sources.dispose();
});

test('移除、关闭工程、换账号均拒绝迟到的解析结果，其他工程不能借用地址', async t => {
  const previous = { window: globalThis.window, sessionStorage: globalThis.sessionStorage, localStorage: globalThis.localStorage };
  globalThis.window = new EventTarget();
  globalThis.localStorage = { length: 0, getItem: () => null };
  globalThis.sessionStorage = { length: 0 };
  t.after(() => { clearAuthSession(); Object.assign(globalThis, previous); });
  setAuthSession({ userId: 'one', sessionId: 's1' });
  const projectId = crypto.randomUUID();
  const assetId = crypto.randomUUID();
  let dispatched;
  const fetch = t.mock.method(globalThis, 'fetch', (url, options) => {
    const { promise, resolve } = Promise.withResolvers();
    dispatched.resolve({ signal: options.signal, reply: address => resolve(Response.json({
      assets: [{ assetId, available: true, contentType: 'video/mp4', originalUrl: address, expiresIn: 300 }], materials: [],
    })) });
    return promise;
  });
  async function start(sources) {
    dispatched = Promise.withResolvers();
    const result = sources.read(assetId);
    return { result, ...await dispatched.promise };
  }
  const sources = createCompositionVideoSources(projectId, []);
  const old = await start(sources);
  sources.remove(assetId);
  assert.equal(old.signal.aborted, true);
  const fresh = await start(sources);
  fresh.reply(original);
  await fresh.result;
  old.reply('/stale.mp4');
  await assert.rejects(old.result, { name: 'AbortError' });
  assert.equal((await sources.read(assetId)).originalUrl, original);
  await assert.rejects(apiCompositionPreview(crypto.randomUUID(), assetId, { sources }), { name: 'AbortError' });
  sources.expire(assetId, original);
  const leaving = await start(sources);
  sources.dispose();
  assert.equal(leaving.signal.aborted, true);
  leaving.reply('/previous-project.mp4');
  await assert.rejects(leaving.result, { name: 'AbortError' });
  await assert.rejects(sources.read(assetId), { name: 'AbortError' });

  const next = createCompositionVideoSources(projectId, []);
  const signing = await start(next);
  setAuthSession({ userId: 'two', sessionId: 's2' });
  assert.equal(signing.signal.aborted, true);
  signing.reply('/previous-account.mp4');
  await assert.rejects(signing.result, { name: 'AbortError' });
  await assert.rejects(next.read(assetId), { name: 'AbortError' });
  assert.equal(fetch.mock.callCount(), 4);
  next.dispose();
});

test('未保存直传只合并在途解析，缺少有效期不能复用旧下载地址，保存后优先项目原件', async t => {
  const projectId = crypto.randomUUID();
  const assetId = crypto.randomUUID();
  const sources = createCompositionVideoSources(projectId, []);
  sources.add([{ id: assetId, videoSource: { scope: 'upload' } }]);
  let saved = false;
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push(url);
    if (url === '/api/v1/assets/resolve') {
      assert.equal(JSON.parse(options.body).dramaProjectId, projectId);
      return Response.json({ assets: [saved
        ? { assetId, available: true, contentType: 'video/mp4', originalUrl: original, previewVideoUrl: preview, expiresIn: 300 }
        : { assetId, available: false }], materials: [] });
    }
    assert.equal(url, '/api/v1/assets/' + assetId);
    return Response.json({ assetId, contentType: 'video/mp4', status: 'ready', downloadUrl: attachment });
  });
  const [cover, playing] = await Promise.all([sources.read(assetId), apiCompositionPreview(projectId, assetId, { sources })]);
  assert.equal(cover.originalUrl, undefined);
  assert.equal(playing.url, attachment);
  assert.equal(calls.length, 2);
  saved = true;
  assert.equal((await sources.read(assetId)).originalUrl, original);
  assert.equal((await apiCompositionPreview(projectId, assetId, { sources })).url, preview);
  assert.equal(calls.length, 3);
  sources.dispose();
});
