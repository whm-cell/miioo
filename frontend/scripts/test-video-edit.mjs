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

test('剪辑使用 camelCase 秒数，去字幕和缺少档位的超清提前提示', async () => {
  const calls = mockFetch([{ jobId: uuid(10), status: 'queued' }]);
  const source = { assetId: uuid(1) };
  await submitVideoEdit(source, { mode: 'trim', start_time: 0, end_time: 0.1, duration: 1 });
  const { requestId, ...payload } = JSON.parse(calls[0].options.body);
  assert.ok(requestId);
  assert.deepEqual(payload, { operation: 'video.trim', inputs: [{ assetId: uuid(1) }], parameters: { startSeconds: 0, endSeconds: 0.1 } });
  for (const resolution of [undefined, 1080, '720P', 'constructor']) {
    await assert.rejects(submitVideoEdit(source, { mode: 'upscale', resolution }), /请选择可用的超清档位/);
  }
  await assert.rejects(submitVideoEdit(source, { mode: 'subtitle_remove' }), /去字幕尚未开放/);
  assert.equal(calls.length, 1);
});

for (const [resolution, sceneKey] of [['1080P', 'video.smart_upscale_1080p'], ['4k', 'video.smart_upscale_4k']]) {
  test(`视频超清 ${resolution} 只提交场景和源资产，恢复后按原任务查询已登记视频`, async () => {
    const id = uuid(8);
    const accepted = { id, state: 'accepted', outputs: [] };
    const output = { status: 'registered', assetId: uuid(9), mediaType: 'video' };
    const calls = mockFetch([
      accepted,
      { id, state: 'completed', outputs: [output] },
      { assetId: output.assetId, status: 'ready', playbackUrl: '/signed/video.mp4' },
    ]);
    const job = await submitVideoEdit({ creationAssetId: uuid(1), originalUrl: '/private.mp4' }, {
      mode: 'upscale', resolution, duration: 4, modelRef: 'old', expectedCapabilitiesVersion: 'old',
    });
    assert.deepEqual(job, accepted);
    const { requestId, ...payload } = JSON.parse(calls[0].options.body);
    assert.match(requestId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    assert.deepEqual(payload, { sceneKey, parameters: { sourceAssetId: uuid(1) } });
    const result = await resolveVideoEdit({ id: job.id }, 'upscale');
    assert.deepEqual(calls.map(({ url, options }) => [options.method ?? 'GET', url]), [
      ['POST', '/api/v1/compute/videos'], ['GET', `/api/v1/compute/videos/${id}`], ['GET', `/api/v1/assets/${output.assetId}`],
    ]);
    assert.ok(calls.every(({ options }) => options.credentials === 'include'));
    assert.equal(result.asset_id, output.assetId);
    assert.equal(result.video_url, '/signed/video.mp4');
    assert.equal(result.original_url, undefined);
  });
}

test('超清受理错误按场景映射，已清洗的服务商说明优先返回', async () => {
  const code = 'SCENE_MODEL_CAPABILITY_MISMATCH';
  const id = uuid(2);
  const calls = mockFetch([
    () => Response.json({ error: { code, message: code, requestId: uuid(3) } }, { status: 409 }),
    () => Response.json({ error: { code, message: '绑定模型没有可用的视频输入', requestId: uuid(4) } }, { status: 409 }),
    { id, state: 'rejected', error: { code: 'VIDEO_REJECTED', message: '参考视频未通过审核' } },
    { id, state: 'rejected', error: { code: 'VIDEO_UPSCALE_ALREADY_AT_TARGET', message: null } },
  ]);
  await assert.rejects(submitVideoEdit({ assetId: uuid(1) }, { mode: 'upscale', resolution: '1080p' }), {
    code, requestId: uuid(3), rejected: true, message: /视频智能超清 1080P 场景绑定的模型不支持该清晰度或视频超清能力/,
  });
  await assert.rejects(submitVideoEdit({ assetId: uuid(1) }, { mode: 'upscale', resolution: '4k' }), {
    code, requestId: uuid(4), rejected: true, message: '绑定模型没有可用的视频输入',
  });
  await assert.rejects(resolveVideoEdit({ id }, 'upscale'), {
    code: 'VIDEO_REJECTED', message: '参考视频未通过审核', terminal: true,
  });
  await assert.rejects(resolveVideoEdit({ id }, 'upscale'), {
    code: 'VIDEO_UPSCALE_ALREADY_AT_TARGET', message: /原视频已达到目标清晰度/, terminal: true,
  });
  assert.equal(calls.length, 4);
});

test('超清提交超时未确认受理，不能当作确定拒绝或重发', async () => {
  const calls = mockFetch([
    () => Response.json({ error: { code: 'VIDEO_ADMISSION_UNKNOWN', requestId: uuid(3) } }, { status: 408 }),
  ]);
  await assert.rejects(submitVideoEdit({ assetId: uuid(1) }, { mode: 'upscale', resolution: '4K' }), error => {
    assert.equal(error.status, 408);
    assert.notEqual(error.rejected, true);
    return true;
  });
  assert.equal(calls.length, 1);
});

test('超清结果未知只查原任务，不自动恢复', async () => {
  const id = uuid(3);
  const calls = mockFetch([{ id, state: 'unknown', error: { code: 'VIDEO_SUBMISSION_UNKNOWN', message: null } }]);
  await assert.rejects(resolveVideoEdit({ id }, 'upscale'), {
    code: 'VIDEO_SUBMISSION_UNKNOWN', terminal: false, recoverable: false,
  });
  assert.deepEqual(calls.map(({ url, options }) => [options.method ?? 'GET', url]), [
    ['GET', `/api/v1/compute/videos/${id}`],
  ]);
});

test('视频结果保存失败，用户确认恢复后仅向原任务发送空恢复请求', async () => {
  const id = uuid(4);
  const assetId = uuid(5);
  const calls = mockFetch([
    { id, state: 'materialization_failed', recovery: { available: true }, error: { code: 'VIDEO_MATERIALIZATION_FAILED' } },
    { id, state: 'completed', outputs: [{ status: 'registered', assetId }] },
    { assetId, status: 'ready', downloadUrl: '/result.mp4' },
  ]);
  await assert.rejects(resolveVideoEdit({ id }, 'upscale'), {
    code: 'VIDEO_MATERIALIZATION_FAILED', terminal: false, recoverable: true,
  });
  const result = await resolveVideoEdit({ id }, 'upscale', { recover: true });
  assert.equal(result.video_url, '/result.mp4');
  const path = `/api/v1/compute/videos/${id}`;
  assert.deepEqual(calls.map(({ url, options }) => [options.method ?? 'GET', url]), [
    ['GET', path], ['POST', `${path}/recover`], ['GET', `/api/v1/assets/${assetId}`],
  ]);
  assert.deepEqual(JSON.parse(calls[1].options.body), {});
});
