import assert from 'node:assert/strict';
import test from 'node:test';
import { mockFetch, request } from './lib/mio-contract-harness.mjs';

const { submitVideoEdit, resolveVideoEdit } = await import('../src/api/VideoEdit.js');
const uuid = n => 'a0000000-0000-4000-8000-' + String(n).padStart(12, '0');
test.before(() => request.setAuthSession({ userId: 'editor', sessionId: 'active' }));

test('选帧从 0 秒请求 frames.extract，沿输出 ID 读取签名', async () => {
  const calls = mockFetch([{ jobId: uuid(10), status: 'succeeded', outputs: [{ assetId: uuid(2), role: 'frame', name: 'frame-0.jpg' }] },
    { assetId: uuid(2), status: 'ready', downloadUrl: 'https://cos.test/frame' }]);
  const job = await submitVideoEdit({ assetId: uuid(1) }, { mode: 'frame_extract', timestamp: 0 });
  const { requestId, ...payload } = JSON.parse(calls[0].options.body);
  assert.match(requestId, /^[0-9a-f-]{36}$/);
  assert.equal(calls[0].url, '/api/v1/compute/media');
  assert.deepEqual(payload, { operation: 'frames.extract', inputs: [{ assetId: uuid(1) }],
    parameters: { mode: 'timestamps', timestamps: [0], maxFrames: 1 } });
  const result = await resolveVideoEdit(job, 'frame_extract');
  assert.equal(result.asset_id, uuid(2));
  assert.equal(result.original_url, 'https://cos.test/frame');
});

test('剪辑使用 camelCase 秒数，去字幕和超清提前提示', async () => {
  const calls = mockFetch([{ jobId: uuid(10), status: 'queued' }]);
  const source = { assetId: uuid(1) };
  await submitVideoEdit(source, { mode: 'trim', start_time: 0, end_time: 0.1, duration: 1 });
  const { requestId, ...payload } = JSON.parse(calls[0].options.body);
  assert.ok(requestId);
  assert.deepEqual(payload, { operation: 'video.trim', inputs: [{ assetId: uuid(1) }], parameters: { startSeconds: 0, endSeconds: 0.1 } });
  await assert.rejects(submitVideoEdit(source, { mode: 'upscale' }), /超清尚未开放/);
  await assert.rejects(submitVideoEdit(source, { mode: 'subtitle_remove' }), /去字幕尚未开放/);
  assert.equal(calls.length, 1);
});
