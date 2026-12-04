import assert from 'node:assert/strict';
import test from 'node:test';
import { mockFetch, request } from './lib/mio-contract-harness.mjs';

const { apiPrepareEditSource, apiSubmitImageEdit } = await import('../src/api/ImageEdit.js');
const uuid = n => 'a0000000-0000-4000-8000-' + String(n).padStart(12, '0');
const parameters = {
  supportedOperations: ['generate', 'edit', 'outpaint'], allowOutpaintGeometry: false,
  allowMaskPng: true, requiresAsync: false, maxReferenceImages: 3, allowExplicitN: false, allowedSizes: ['4K'],
};
const directory = { items: [{ modelRef: 'one-image', image: { runnable: true, parameters } }] };
test.before(() => request.setAuthSession({ userId: 'editor', sessionId: 'active' }));

test('独立重绘创建一个图片任务，参考原件和配套 PNG 蒙版只发送资产编号', async () => {
  const source = await apiPrepareEditSource({ assetId: uuid(1), modelRef: 'one-image', originalUrl: 'https://cos.test/source' });
  const calls = mockFetch([directory, { assetId: uuid(1), status: 'ready', size: 1024 },
    { assetId: uuid(2), uploadUrl: 'https://cos.test/upload', uploadHeaders: { 'x-cos-forbid-overwrite': 'true' } },
    () => new Response(''), { assetId: uuid(2), status: 'ready' }, { jobId: uuid(3), status: 'accepted' }]);
  const result = await apiSubmitImageEdit(source, { mode: 'inpaint', prompt: '改成深蓝', mask: new Blob(['png'], { type: 'image/png' }), idempotency_key: uuid(4) });
  assert.equal(result.jobId, uuid(3));
  assert.equal(calls.at(-1).url, '/api/v1/compute/images');
  assert.deepEqual(JSON.parse(calls.at(-1).options.body), { requestId: uuid(4), modelRef: 'one-image',
    parameters: { prompt: '改成深蓝', operation: 'edit', imageAssetId: uuid(1), maskAssetId: uuid(2) } });
  assert.equal(calls[3].options.headers['x-cos-forbid-overwrite'], 'true');
});

test('扩图未开放时只读取一次模型，未经授权归属的云编辑在网络前结束', async () => {
  const calls = mockFetch([directory]);
  await assert.rejects(apiSubmitImageEdit({ id: uuid(1), modelRef: 'one-image' }, { mode: 'outpaint' }), { rejected: true, message: /尚未开放/ });
  await assert.rejects(apiSubmitImageEdit({ id: uuid(1), modelRef: 'one-image' }, { mode: 'inpaint', business_context: { kind: 'storyboard' } }), { rejected: true, message: /尚未接入/ });
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /providers.*category=image/);
});
