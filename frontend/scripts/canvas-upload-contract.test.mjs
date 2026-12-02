import assert from 'node:assert/strict';
import test from 'node:test';
import { mockFetch } from './lib/mio-contract-harness.mjs';

const { uploadCanvasAsset } = await import('../src/api/canvasAssets.js');
const id = '74000000-0000-4000-8000-000000000001';

for (const [mediaType, name, contentType] of [
  ['image', '裁剪结果.png', 'image/png'], ['video', '样片.mov', 'video/quicktime'], ['audio', '配音.mp3', 'audio/mpeg'],
]) {
  test(`${mediaType} 复用私有 COS 直传，确认后只返回已登记资产`, async () => {
    const calls = mockFetch([
      { assetId: id, uploadUrl: 'https://cos.example/put', uploadHeaders: { 'x-cos-acl': 'private', 'x-cos-forbid-overwrite': 'true' } },
      () => new Response('', { status: 200 }),
      { assetId: id, size: 1 },
    ]);
    const signal = new AbortController().signal;
    const uploaded = await uploadCanvasAsset(new File([new Uint8Array([0])], name), mediaType, { signal, previewUrl: 'blob:preview' });
    assert.equal(calls[0].url, '/api/v1/assets/uploads');
    assert.deepEqual(JSON.parse(calls[0].options.body), { filename: name, contentType, size: 1 });
    assert.equal(calls[1].options.credentials, 'omit');
    assert.equal(calls[1].options.headers['x-cos-acl'], 'private');
    assert.equal(calls[1].options.headers['x-cos-forbid-overwrite'], 'true');
    assert.equal(calls[2].url, `/api/v1/assets/${id}/complete`);
    assert.deepEqual(JSON.parse(calls[2].options.body), {});
    assert.deepEqual([uploaded.assetId, uploaded.asset_type, uploaded.url], [id, mediaType, 'blob:preview']);
  });
}

test('对象 PUT 失败不确认资产', async () => {
  const calls = mockFetch([
    { assetId: id, uploadUrl: 'https://cos.example/put' },
    () => new Response('', { status: 403 }),
  ]);
  await assert.rejects(uploadCanvasAsset(new File(['local'], 'file.png', { type: 'image/png' }), 'image'), { status: 403 });
  assert.equal(calls.length, 2);
});
