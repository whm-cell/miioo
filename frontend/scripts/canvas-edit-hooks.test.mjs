import assert from 'node:assert/strict';
import test from 'node:test';
import { hookFixture } from './lib/workbench-hook-harness.mjs';
import { getCanvasPermanentAssetId, isCanvasOutputProtected } from '../src/components/canvas/CanvasAssets.js';
import { canvasImageEditCard } from '../src/components/canvas/CanvasImageEdits.js';
import { buildCanvasVideoEdit } from '../src/components/canvas/CanvasExecutionParams.js';
import { getCanvasOperationLocks } from '../src/components/canvas/CanvasOperationGuards.js';

const sourceAssetId = '53000000-0000-4000-8000-000000000001';
const resultAssetId = '53000000-0000-4000-8000-000000000002';
const expectedResultId = '53000000-0000-4000-8000-000000000003';
const view = (type) => ({ id: 'source', type, data: {
  asset: { asset_id: sourceAssetId, asset_type: type, url: '/preview', originalUrl: '/original', width: 100, height: 100 },
  canvasNodeState: { currentResultId: expectedResultId },
} });

async function fixture(type, overrides = {}) {
  let generation = 0;
  const symbol = type === 'image' ? 'CanvasImageEdits' : 'CanvasVideoEdits';
  const hook = await hookFixture('../../src/components/canvas/Use' + symbol + '.js', 'use' + symbol, {
    getAuthSessionGeneration: () => generation,
    getCanvasPermanentAssetId, isCanvasOutputProtected, getCanvasOperationLocks, canvasImageEditCard, buildCanvasVideoEdit,
    ...overrides,
  });
  return { hook, changeSession: () => { generation += 1; } };
}

test('裁剪和翻转从旧资产取原图、上传本地 PNG，并以原结果版本发 image.transform', async () => {
  const file = new File(['encoded'], 'canvas.png', { type: 'image/png' });
  const signal = new AbortController().signal;
  const uploads = [], executions = [];
  const { hook } = await fixture('image', { uploadCanvasAsset: async (...request) => { uploads.push(request); return { assetId: resultAssetId }; } });
  const props = { nodes: [view('image')], canvasId: 'canvas', cancelPendingClicks: () => {},
    start: async (nodeId, payload, options) => {
      executions.push([nodeId, payload, options]);
      const prepared = await options.prepare(signal);
      assert.deepEqual(prepared, { operation: 'image.transform', parameters: { sourceAssetId, assetId: resultAssetId } });
      return { outputs: [{ assetId: resultAssetId }], target: { data: { resultAssetViews: { [resultAssetId]: { url: '/new' } } } } };
    },
  };
  for (const mode of ['裁剪', '翻转']) {
    hook.render(props).open('source', mode);
    const { editor } = hook.render(props);
    assert.equal(editor.mode, mode);
    assert.equal(editor.card.imageUrl, '/original');
    assert.deepEqual(await editor.onSave.submitCanvas({ file }), { id: resultAssetId, imageUrl: '/new', originalUrl: '/new' });
  }
  assert.deepEqual(uploads, [[file, 'image', { signal }], [file, 'image', { signal }]]);
  assert.deepEqual(executions.map(([id, payload, options]) => [id, payload, options.expectedResultId, options.wait]),
    [['source', null, expectedResultId, true], ['source', null, expectedResultId, true]]);
  await assert.rejects(() => hook.render(props).editor.onSave.submitCanvas({ file: new File(['x'], 'x.jpg', { type: 'image/jpeg' }) }), /PNG/);
  assert.equal(uploads.length, 2);
});

test('模型编辑按开放能力发严格参数，图片扩图的像素边界保留零', async () => {
  const { hook } = await fixture('image');
  let request;
  const props = { nodes: [view('image')], canvasId: 'canvas', cancelPendingClicks: () => {}, start: async (_, payload, options) => {
    request = await options.prepare(new AbortController().signal);
    return { outputs: [{ assetId: resultAssetId }], target: { data: { resultAssetViews: { [resultAssetId]: { url: '/new' } } } } };
  } };
  const model = { modelRef: 'image-model', spec: { operations: ['edit'], requiresAsync: true } };
  hook.render(props).open('source', '扩图', model);
  assert.equal(hook.render(props).editor, null);
  hook.render(props).open('source', '扩图', { ...model, spec: { ...model.spec, operations: ['outpaint'] } });
  await hook.render(props).editor.onSave.submitCanvas({ mode: 'outpaint', expandOptions: {
    left_expansion_ratio: 0, right_expansion_ratio: 0.25, up_expansion_ratio: 0, down_expansion_ratio: 0.5,
  } });
  assert.deepEqual(request, { operation: 'image.outpaint', modelRef: 'image-model',
    parameters: { imageAssetId: sourceAssetId, async: true, geometry: { left: 0, right: 25, top: 0, bottom: 50 } } });
});

test('画布超清按当前图片模型声明查尺寸，未支持的 4K 在上传和新建执行前阻止', async () => {
  const uploads = [];
  const starts = [];
  const commands = [];
  const { hook } = await fixture('image', {
    uploadCanvasAsset: async (...args) => { uploads.push(args); return { assetId: resultAssetId }; },
    fetch: () => assert.fail('拒绝的尺寸不能读取蒙版'),
  });
  const props = { nodes: [view('image')], canvasId: 'canvas', cancelPendingClicks: () => {},
    start: async (nodeId, _payload, options) => {
      starts.push([nodeId, options.expectedResultId]);
      commands.push(await options.prepare(new AbortController().signal));
      return { outputs: [{ assetId: resultAssetId }], target: { data: { resultAssetViews: { [resultAssetId]: { url: '/upscaled' } } } } };
    },
  };
  hook.render(props).open('source', '智能超清', { modelRef: 'platform-image', spec: { operations: ['edit'], allowedSizes: ['2K'] } });
  const submit = hook.render(props).editor.onSave.submitCanvas;
  await assert.rejects(() => submit({ mode: 'upscale', target_resolution: '4K', mask: 'data:image/png;base64,eA==' }),
    /当前图片模型不支持所选分辨率，请更换模型或分辨率/);
  assert.deepEqual([starts.length, commands.length, uploads.length], [0, 0, 0]);

  await submit({ mode: 'upscale', target_resolution: '2K' });
  assert.deepEqual(starts, [['source', expectedResultId]]);
  assert.deepEqual(commands, [{ operation: 'image.edit', modelRef: 'platform-image', parameters: {
    imageAssetId: sourceAssetId, size: '2K', prompt: '在不改变画面内容的情况下提高画面清晰度和细节',
  } }]);
  assert.equal(uploads.length, 0);
});

test('选帧和剪辑携带新目标身份及原始版本，使用后端结果而不预先新增节点', async () => {
  const { hook, changeSession } = await fixture('video');
  const requests = [];
  const props = { nodes: [view('video')], canvasId: 'canvas', cancelPendingClicks: () => {},
    start: async (...args) => { requests.push(args); args[2].onAccepted?.(); },
  };
  let accepted = 0;
  hook.render(props).open('source', '选帧');
  const frame = hook.render(props).editor;
  assert.equal(frame.originalVideoUrl, '/original');
  await frame.submit(null, { mode: 'frame_extract', timestamp: 0 }, () => { accepted += 1; });
  hook.render(props).open('source', '剪辑');
  await hook.render(props).editor.submit(null, { mode: 'trim', start_time: 0, end_time: 8 });
  const [[source, first, opts], [, second]] = requests;
  assert.equal(source, 'source');
  assert.equal(opts.expectedResultId, expectedResultId);
  assert.equal(first.operation, 'video.extract_frame');
  assert.equal(first.parameters.timestampSeconds, 0);
  assert.equal(second.operation, 'video.trim');
  assert.equal(second.parameters.startSeconds, 0);
  assert.notEqual(first.parameters.targetNodeId, second.parameters.targetNodeId);
  assert.equal(accepted, 1);
  assert.deepEqual(props.nodes, [view('video')]);
  changeSession();
  assert.equal(hook.render(props).editor, null);
});

test('运行锁、非固定资产及不支持能力不打开既有编辑器', async () => {
  for (const type of ['image', 'video']) {
    const { hook } = await fixture(type);
    for (const change of [{ generating: true }, { upstreamProtected: true }, { canvasNodeState: null },
      { asset: { url: 'blob:temporary' } }]) {
      const source = view(type);
      Object.assign(source.data, change);
      const props = { nodes: [source], canvasId: 'canvas', cancelPendingClicks: () => assert.fail('不应打开') };
      hook.render(props).open('source', type === 'image' ? '翻转' : '剪辑');
      assert.equal(hook.render(props).editor, null);
    }
  }
});
