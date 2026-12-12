import assert from 'node:assert/strict';
import test from 'node:test';
import { buildImageEditRequest, validateSourceAsset } from '../src/utils/MediaEditRequest.js';
import { mockFetch } from './lib/mio-contract-harness.mjs';

const { apiPrepareEditSource, apiSubmitImageEdit } = await import('../src/api/ImageEdit.js');
const { videoEditPayload } = await import('../src/api/VideoEdit.js');

test('图片编辑意图统一携带真实源资产和扩图字段', () => {
  const request = buildImageEditRequest({ asset_id: 'asset-1' }, { mode: 'outpaint', prompt: '向外扩展', model_requirement: 'Kling v3', expandOptions: { up_expansion_ratio: 0, down_expansion_ratio: 0, left_expansion_ratio: 2, right_expansion_ratio: 0 } });
  assert.equal(request.edit_type, 'image_edit');
  assert.equal(request.source_asset_id, 'asset-1');
  assert.equal(request.left_expansion_ratio, 2);
  assert.equal(request.prompt, '向外扩展');
});

test('隐藏提示词模式不会进入请求', () => {
  assert.equal(buildImageEditRequest({ asset_id: 'asset-1' }, { mode: 'erase', mask: 'mask', prompt: '内部预设' }).prompt, undefined);
});

test('拒绝本地伪资产编号', () => assert.throws(() => validateSourceAsset({ asset_id: 'local-1' })));

test('多机位保留内部提示词，提交时沿用源图的自定义模型引用', async () => {
  const modelRef = 'custom:model:80000000-0000-4000-8000-000000000001';
  const asset = { asset_id: '80000000-0000-4000-8000-000000000002', modelRef };
  const request = buildImageEditRequest(asset, {
    mode: 'multi_angle', internal_prompt: '内部角度描述', multi_angle_options: { horizontal: 90, vertical: 0 },
  });
  assert.equal(request.model, null);
  assert.equal(request.internal_prompt, '内部角度描述');
  assert.deepEqual(request.multi_angle_options, { horizontal: 90, vertical: 0 });
  assert.equal(request.prompt, undefined);
  const model = { modelRef, image: { runnable: true, parameters: { maxReferenceImages: 1 } } };
  const calls = mockFetch([{ items: [model], defaults: [] }, { size: 256 }, { status: 'accepted' }]);
  await apiSubmitImageEdit(await apiPrepareEditSource(asset), request);
  const writes = calls.filter(call => call.options.method === 'POST');
  assert.equal(writes.length, 1);
  assert.equal(writes[0].url, '/api/v1/compute/images');
  assert.deepEqual(JSON.parse(writes[0].options.body), {
    requestId: request.idempotency_key, modelRef,
    parameters: { prompt: request.internal_prompt, imageAssetIds: [asset.asset_id] },
  });
});

test('视频剪辑必须提交合法连续时间区间', () => {
  const trim = { mode: 'trim', start_time: 0, duration: 2 };
  assert.throws(() => videoEditPayload({ ...trim, end_time: 0 }), /剪辑区间/);
  assert.deepEqual(videoEditPayload({ ...trim, end_time: 0.1 }), {
    operation: 'video.trim', parameters: { startSeconds: 0, endSeconds: 0.1 },
  });
});

test('画布图片编辑各模式保留 canvas_id，独立创作入口严格省略', () => {
  const asset = { asset_id: 'asset-1', original_url: '/source.png' };
  const options = {
    multi_angle: { internal_prompt: '旋转视角', multi_angle_options: { horizontal: 90, vertical: 0 } },
    inpaint: { prompt: '重绘', mask: 'data:image/png;base64,mask' },
    erase: { mask: 'data:image/png;base64,mask' },
    upscale: { target_resolution: '4K' },
    outpaint: { prompt: '扩图', up_expansion_ratio: 0.5, down_expansion_ratio: 0, left_expansion_ratio: 0, right_expansion_ratio: 0 },
    crop: {},
    flip: {},
  };
  for (const [mode, fields] of Object.entries(options)) {
    const withCanvas = buildImageEditRequest(asset, { mode, canvas_id: 'canvas-1', ...fields });
    const independent = buildImageEditRequest(asset, { mode, ...fields });
    assert.equal(withCanvas.canvas_id, 'canvas-1', `${mode} 应携带画布身份`);
    assert.equal(Object.hasOwn(independent, 'canvas_id'), false, `${mode} 独立入口不应带空画布字段`);
  }
});
