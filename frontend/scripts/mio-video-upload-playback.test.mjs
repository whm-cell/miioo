import assert from 'node:assert/strict';
import test from 'node:test';
import { mockFetch } from './lib/mio-contract-harness.mjs';

const { apiUploadCreationAudio, apiUploadCreationImage, apiUploadCreationVideo } = await import('../src/api/creation.js');
const { compositionMediaSource } = await import('../src/utils/CompositionMediaSource.js');
const { apiCompositionPreview } = await import('../src/api/CompositionPreview.js');
const { uploadCanvasAsset } = await import('../src/api/canvasAssets.js');
const { refreshDraftReference } = await import('../src/api/WorkbenchReferences.js');

const assetId = crypto.randomUUID();
const uploadUrl = 'https://cos.test/put';
const playbackUrl = 'https://cos.test/raw.mp4?response-content-disposition=inline&signature=play';
const downloadUrl = 'https://cos.test/raw.mp4?response-content-disposition=attachment&signature=save';
const video = { assetId, status: 'ready', contentType: 'video/mp4', downloadUrl };
const file = new File(['video'], 'shot.mp4', { type: video.contentType });

function mockUpload(receipt) {
  return mockFetch([
    { assetId, uploadUrl, uploadHeaders: { 'x-cos-acl': 'private', 'x-cos-forbid-overwrite': 'true' } },
    () => new Response(null, { status: 200 }),
    receipt,
  ]);
}

test('分镜和剪辑台直传视频直接使用播放签名，保留独立下载地址', async () => {
  const calls = mockUpload({ ...video, playbackUrl });
  const asset = await apiUploadCreationVideo({ file });
  assert.deepEqual(calls.map(call => call.url), ['/api/v1/assets/uploads', uploadUrl, `/api/v1/assets/${assetId}/complete`]);
  assert.equal(asset.asset_id, assetId);
  assert.equal(asset.downloadUrl, downloadUrl);
  for (const key of ['originalUrl', 'url', 'fileUrl', 'uploadedUrl']) assert.equal(asset[key], playbackUrl);
  assert.equal(compositionMediaSource(asset), playbackUrl);
});

test('缺少视频播放签名时仍可用下载地址，不能把它标为原件播放地址', async () => {
  mockUpload(video);
  const asset = await apiUploadCreationVideo({ file });
  assert.equal(asset.originalUrl, undefined);
  assert.equal(asset.fileUrl, downloadUrl);
  assert.equal(compositionMediaSource(asset), downloadUrl);
});

test('草稿未保存且选材不可用时，中央预览读取本人直传原件的播放签名', async () => {
  const projectId = crypto.randomUUID();
  const unavailable = { assets: [{ assetId, available: false }], materials: [] };
  const calls = mockFetch([unavailable, unavailable, { ...video, playbackUrl }]);
  const preview = await apiCompositionPreview(projectId, assetId);
  assert.equal(preview.url, playbackUrl);
  assert.equal(JSON.parse(calls[0].options.body).dramaProjectId, projectId);
  assert.equal(JSON.parse(calls[1].options.body).dramaProjectId, undefined);
  assert.deepEqual(calls.map(({ url, options }) => [options.method ?? 'GET', url]), [
    ['POST', '/api/v1/assets/resolve'],
    ['POST', '/api/v1/assets/resolve'],
    ['GET', `/api/v1/assets/${assetId}`],
  ]);
});

test('画布上传和工作台参考视频读取使用同一播放字段', async () => {
  mockUpload({ ...video, playbackUrl });
  assert.equal((await uploadCanvasAsset(file, 'video')).url, playbackUrl);
  mockFetch([{ ...video, playbackUrl }]);
  assert.equal((await refreshDraftReference({ assetId })).originalUrl, playbackUrl);
});

test('图片保留下载地址，音频保持独立播放和下载映射', async () => {
  const image = new File(['image'], 'cover.png', { type: 'image/png' });
  const audio = new File(['audio'], 'voice.mp3', { type: 'audio/mpeg' });
  mockUpload({ assetId, status: 'ready', contentType: image.type, downloadUrl: 'https://cos.test/cover.png' });
  const cover = await apiUploadCreationImage({ file: image });
  assert.equal(cover.originalUrl, 'https://cos.test/cover.png');
  mockUpload({ assetId, status: 'ready', contentType: audio.type, playbackUrl: 'https://cos.test/play.mp3', downloadUrl: 'https://cos.test/save.mp3' });
  const voice = await apiUploadCreationAudio({ file: audio });
  assert.equal(voice.originalUrl, 'https://cos.test/save.mp3');
  assert.equal(voice.fileUrl, 'https://cos.test/play.mp3');
});
