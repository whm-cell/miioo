import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { createTestViteServer } from './lib/create-test-vite-server.mjs';

const server = await createTestViteServer({ server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom' });
after(() => server.close());
const { compositionMediaSource } = await server.ssrLoadModule('/src/utils/CompositionMediaSource.js');
const { finalizedMediaToAsset, getFinalizedStoryboardMedia, resolveFinalizedStoryboardAssets, selectFinalizedStoryboardAssets, getMissingCompositionAssets } = await server.ssrLoadModule('/src/utils/FinalizedStoryboardAssets.js');
const { prepareCompositionAsset } = await server.ssrLoadModule('/src/api/CompositionAssetImport.js');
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
    return Response.json({ assets: [{ assetId, available: true, contentType: 'video/mp4', originalUrl: original, downloadUrl: attachment }], materials: [] });
  };
  try {
    const [finalized] = await getFinalizedStoryboardMedia(projectId, episodeId);
    assert.equal(finalized.media.originalUrl, original);
    const imported = await prepareCompositionAsset({ id: assetId }, projectId, 'video');
    for (const asset of [finalizedMediaToAsset(finalized), imported]) {
      assert.equal(asset.originalUrl, original);
      assert.equal(asset.download_url, attachment);
      assert.equal(compositionMediaSource(asset), original);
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
