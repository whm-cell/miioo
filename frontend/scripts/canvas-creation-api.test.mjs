import assert from 'node:assert/strict';
import test from 'node:test';
import { mockFetch, request } from './lib/mio-contract-harness.mjs';
import { planCanvasVideoGeneration } from '../src/components/canvas/CanvasVideoGeneration.js';

const { apiGenerateCreation } = await import('../src/api/creation.js');
const id = n => `a0000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
test.before(() => request.setAuthSession({ userId: 'canvas-owner', sessionId: 'canvas-session' }));

test('画布保留生成导出，但带原业务标识的请求在网络与上传之前停止', async () => {
  const capabilities = { supported_generation_modes: ['full'], generation_reference_mode_map: { full: 'full' },
    max_reference_images: 9, max_reference_videos: 3, max_reference_audios: 3 };
  const nodes = [
    { id: 'image', type: 'image', data: { asset: { asset_id: id(1), asset_type: 'image', url: '/media/image' } } },
    { id: 'audio', type: 'audio', data: { asset: { asset_id: id(2), asset_type: 'audio', url: '/media/audio' } } },
    { id: 'target', type: 'video', data: { videoSourceIds: ['image', 'audio'] } },
  ];
  const plan = planCanvasVideoGeneration(nodes, 'target', '生成视频', 'doubao-seedance-2-0-fast', { capabilities, generationMode: 'full' });
  const calls = mockFetch([]);
  for (const genType of ['image', 'video', 'dubbing']) {
    await assert.rejects(apiGenerateCreation({
      genType, model: plan.model, prompt: plan.prompt, files: plan.sources.map(source => source.asset),
      project_id: id(3), session_id: id(4),
    }, { onTaskCreated: () => assert.fail('不能返回工作台任务') }), { code: 'BUSINESS_GENERATION_UNAVAILABLE' });
  }
  assert.equal(calls.length, 0);
});

test('已取消的旧入口不读取目录、不上传或提交生成', async () => {
  const calls = mockFetch([]);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(apiGenerateCreation({ genType: 'image', model: 'test' }, { signal: controller.signal }), { name: 'AbortError' });
  assert.equal(calls.length, 0);
});

function imageSpecs(maxN = 3) {
  return { items: [{ modelId: 'model', modelRef: 'independent-model', image: {
    runnable: true, parameters: { allowedAspectRatios: [], allowedSizes: null, defaultSize: null, maxN, maxReferenceImages: 2 },
    adaptation: { metadata: { image: { modes: ['generate', 'edit'], async: { operations: ['generate'], maxQueries: 30, maxAgeSeconds: 900 } } } },
  } }] };
}
test('无旧业务身份的独立编辑保留多图原始索引、永久资产和回调签名', async () => {
  const calls = mockFetch([
    imageSpecs(), { jobId: id(10), status: 'partial', outputs: [{ index: 0, assetId: id(1) }, { index: 2, assetId: id(3) }] },
    { assets: [{ assetId: id(1), originalUrl: 'https://cos.test/a', available: true },
      { assetId: id(3), originalUrl: 'https://cos.test/c', available: true }], materials: [] },
  ]);
  const notifications = [];
  const result = await apiGenerateCreation({ genType: 'image', model: 'model', prompt: '参考图', count: 3,
    files: [{ assetId: id(4) }, { assetId: id(5) }] }, { onTaskCreated: task => notifications.push(task.taskIds) });
  assert.deepEqual(notifications, [[id(10)]]);
  assert.equal(result.imageAssetIds[0], id(1));
  assert.equal(result.imageAssetIds[1], undefined);
  assert.equal(result.imageAssetIds[2], id(3));
  assert.equal(result.imageOriginalUrls[2], 'https://cos.test/c');
  assert.equal(calls[1].url, '/api/v1/compute/images');
  const payload = JSON.parse(calls[1].options.body);
  assert.deepEqual(payload, { requestId: payload.requestId, modelRef: 'independent-model',
    parameters: { prompt: '参考图', n: 3, imageAssetIds: [id(4), id(5)] } });
});

test('独立入口按 maxN 校验张数，接受单张并在请求中省略 n', async () => {
  const base = { genType: 'image', model: 'model', prompt: '参考图' };
  const tooMany = mockFetch([imageSpecs(1)]);
  await assert.rejects(apiGenerateCreation({ ...base, count: 2 }), /参数 n/);
  assert.equal(tooMany.length, 1);

  const calls = mockFetch([imageSpecs(1), { jobId: id(1), status: 'completed', outputs: [{ index: 0, assetId: id(2) }] },
    { assets: [{ assetId: id(2), originalUrl: 'https://cos.test/a', available: true }], materials: [] }]);
  await apiGenerateCreation({ ...base, count: 1 });
  assert.deepEqual(JSON.parse(calls[1].options.body).parameters, { prompt: '参考图' });
});

test('失败、无产物以及重签鉴权失败继续交给调用方处理', async () => {
  const input = { genType: 'image', model: 'model', prompt: '参考图' };
  mockFetch([imageSpecs(), { jobId: id(1), status: 'failed', errorCode: 'IMAGE_UPSTREAM_FAILED', outputs: [] }]);
  await assert.rejects(apiGenerateCreation(input), /IMAGE_UPSTREAM_FAILED/);
  mockFetch([imageSpecs(), { jobId: id(1), status: 'completed', outputs: [] }]);
  await assert.rejects(apiGenerateCreation(input), /未返回/);
  mockFetch([imageSpecs(), { jobId: id(1), status: 'completed', outputs: [{ index: 0, assetId: id(2) }] },
    () => Response.json({ error: { code: 'UNAUTHORIZED', message: 'session ended' } }, { status: 401 })]);
  await assert.rejects(apiGenerateCreation(input), { code: 'UNAUTHORIZED' });
});
