import assert from 'node:assert/strict';
import test from 'node:test';
import { mockFetch, request } from './lib/mio-contract-harness.mjs';

const { apiPrepareEditSource, apiSubmitImageEdit, prepareImageEditCommand, resolveImageEditSelection } = await import('../src/api/ImageEdit.js');
const uuid = n => 'a0000000-0000-4000-8000-' + String(n).padStart(12, '0');
const parameters = {
  allowedAspectRatios: [], allowedSizes: ['4K'], defaultSize: null, maxN: 1, maxReferenceImages: 3,
};
const model = (modelRef, metadata) => ({
  modelRef, image: { runnable: true, parameters, adaptation: { metadata: { image: metadata } } },
});
const nativeEdit = model('one-image', { modes: ['generate', 'edit'], mask: { format: 'png' },
  references: { maxImages: 3 }, async: { operations: ['edit'], maxQueries: 6, maxAgeSeconds: 60 } });
const directory = { items: [nativeEdit], defaults: [{ usage: 'image', modelRef: nativeEdit.modelRef, effective: true }],
  scenes: { 'image.inpaint': { available: true } } };
const ready = { assetId: uuid(1), status: 'ready', size: 1024 };
const mask = new Blob([Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZlSAAAAAASUVORK5CYII=', 'base64')],
  { type: 'image/png' });
test.before(() => request.setAuthSession({ userId: 'editor', sessionId: 'active' }));

test('工作台超清和多机位只发送允许的尺寸、提示词与参考图数组', async () => {
  const referenceGenerate = model('reference-generate', { modes: ['generate'], references: { maxImages: 3 },
    async: { operations: ['generate'], maxQueries: 6, maxAgeSeconds: 60 } });
  for (const [route, options, expected] of [
    [referenceGenerate, { mode: 'upscale', target_resolution: '4K' }, { prompt: '提高清晰度并保留原图细节', size: '4K' }],
    [nativeEdit, { edit_mode: 'multi_angle', internal_prompt: '左侧视角' }, { prompt: '左侧视角' }],
  ]) {
    const source = await apiPrepareEditSource({ assetId: uuid(1), modelRef: route.modelRef, originalUrl: 'https://cos.test/source' });
    const calls = mockFetch([{ items: [route] }, ready, { jobId: uuid(3), status: 'accepted' }]);
    const result = await apiSubmitImageEdit(source, { ...options, idempotency_key: uuid(4) });
    assert.equal(result.jobId, uuid(3));
    assert.deepEqual(calls.map(call => [call.options.method ?? 'GET', call.url]), [
      ['GET', '/api/v1/providers/onelink/models?category=image'], ['GET', '/api/v1/assets/' + source.id],
      ['POST', '/api/v1/compute/images'],
    ]);
    assert.deepEqual(JSON.parse(calls[2].options.body), { requestId: uuid(4), modelRef: route.modelRef,
      parameters: { ...expected, imageAssetIds: [source.id] } });
  }
});

test('重绘保留原件和 PNG 蒙版的资产编号，平台目标省略默认模型的异步与尺寸参数', async () => {
  const source = await apiPrepareEditSource({ assetId: uuid(1), modelRef: nativeEdit.modelRef, originalUrl: 'https://cos.test/source' });
  const calls = mockFetch([directory, ready,
    { assetId: uuid(2), uploadUrl: 'https://cos.test/upload', uploadHeaders: { 'x-cos-forbid-overwrite': 'true' } },
    () => new Response(''), { assetId: uuid(2), status: 'ready' }]);
  const result = await prepareImageEditCommand(source, { mode: 'inpaint', prompt: '改成深蓝', mask, target_resolution: '4K' });
  assert.deepEqual(result, { routeMode: 'scene', sceneKey: 'image.inpaint', parameters: {
    prompt: '改成深蓝', operation: 'edit', imageAssetId: source.id, maskAssetId: uuid(2),
  } });
  assert.deepEqual(calls.map(call => call.options.method ?? 'GET'), ['GET', 'GET', 'POST', 'PUT', 'POST']);
  assert.deepEqual(JSON.parse(calls[2].options.body), { filename: 'image-mask.png', contentType: 'image/png', size: mask.size });
  assert.equal(calls[3].options.headers['x-cos-forbid-overwrite'], 'true');
  assert.equal(calls[4].url, '/api/v1/assets/' + uuid(2) + '/complete');
});

test('蒙版编辑保留源身份、PNG、参考图预算和取消边界', async () => {
  const source = { id: uuid(1) };
  const options = { mode: 'erase', mask };
  const noRequests = mockFetch([]);
  await assert.rejects(prepareImageEditCommand({ id: 'local-image' }, options), {
    message: '当前图片缺少真实源资产编号', terminal: true, rejected: true,
  });
  assert.equal(noRequests.length, 0);

  const invalidMask = mockFetch([directory]);
  await assert.rejects(prepareImageEditCommand(source, { ...options, mask: new Blob(['jpg'], { type: 'image/jpeg' }) }), {
    message: '缺少有效的 PNG 编辑蒙版', terminal: true, rejected: true,
  });
  assert.equal(invalidMask.length, 1);

  const overBudget = mockFetch([directory, { ...ready, size: 16 * 1024 * 1024 + 1 }]);
  await assert.rejects(prepareImageEditCommand(source, options), {
    message: '每张参考图片须不超过 16 MiB', terminal: true, rejected: true,
  });
  assert.deepEqual(overBudget.map(call => call.url), ['/api/v1/providers/onelink/models?category=image', '/api/v1/assets/' + source.id]);

  const controller = new AbortController();
  const cancelled = mockFetch([() => {
    controller.abort();
    return Response.json(directory);
  }]);
  await assert.rejects(prepareImageEditCommand(source, { ...options, signal: controller.signal }), {
    name: 'AbortError', terminal: true, rejected: true,
  });
  assert.equal(cancelled.length, 1);
});

test('工作台重绘、消除和扩图直接拒绝，业务云编辑走对应的保存入口', async () => {
  const calls = mockFetch([]);
  const source = { id: uuid(1), modelRef: nativeEdit.modelRef };
  for (const mode of ['inpaint', 'erase', 'outpaint']) {
    await assert.rejects(apiSubmitImageEdit(source, { mode, prompt: '绘制', mask }), {
      rejected: true, terminal: true, message: '工作台暂不支持此编辑模式，请在画布或分镜中使用',
    });
  }
  await assert.rejects(apiSubmitImageEdit(source, { mode: 'upscale', business_context: { kind: 'storyboard' } }),
    { rejected: true, message: /尚未接入/ });
  assert.equal(calls.length, 0);
});

test('分镜扩图根据能力选模型，按原图尺寸换算四边像素，不提交工作台任务', async () => {
  const supported = model('geometry-model', { modes: ['generate', 'outpaint'], references: { maxImages: 3 },
    geometry: { unit: 'pixels', edges: ['left', 'top', 'right', 'bottom'] },
    async: { operations: ['outpaint'], maxQueries: 6, maxAgeSeconds: 60 },
  });
  const calls = mockFetch([{ items: [nativeEdit, supported], defaults: [{ usage: 'image', modelRef: supported.modelRef, effective: true }] }, ready]);
  const planned = await prepareImageEditCommand({ id: uuid(1) }, {
    mode: 'outpaint', sourceSize: { width: 800, height: 400 },
    expandOptions: { left_expansion_ratio: 0.5, right_expansion_ratio: 0, up_expansion_ratio: 0.25, down_expansion_ratio: 0 },
  });
  assert.deepEqual(planned, { modelRef: supported.modelRef, parameters: {
    prompt: '自然延展图像并保留原有内容', operation: 'outpaint', imageAssetId: uuid(1),
    geometry: { left: 400, right: 0, top: 100, bottom: 0 }, async: true,
  } });
  assert.equal(calls.length, 2);
  assert.ok(calls.every(call => call.options.method == null || call.options.method === 'GET'));
});

test('分镜未声明扩图几何时停止在目录查询', async () => {
  const unsupported = model('without-geometry', { modes: ['generate', 'edit', 'outpaint'], references: { maxImages: 3 } });
  const calls = mockFetch([{ items: [unsupported] }]);
  await assert.rejects(resolveImageEditSelection({ id: uuid(1), modelRef: unsupported.modelRef }, {
    mode: 'outpaint', geometry: { left: 0, right: 1, top: 0, bottom: 0 },
  }), { rejected: true, message: /不支持扩图/ });
  assert.deepEqual(calls.map(call => [call.options.method ?? 'GET', call.url]), [['GET', '/api/v1/providers/onelink/models?category=image']]);
});
