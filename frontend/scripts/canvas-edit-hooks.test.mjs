import assert from 'node:assert/strict';
import test from 'node:test';
import { hookFixture } from './lib/workbench-hook-harness.mjs';
import { mockFetch, request } from './lib/mio-contract-harness.mjs';
import { getCanvasPermanentAssetId, isCanvasOutputProtected } from '../src/components/canvas/CanvasAssets.js';
import { canvasImageEditCard } from '../src/components/canvas/CanvasImageEdits.js';
import { buildCanvasVideoEdit } from '../src/components/canvas/CanvasExecutionParams.js';
import { getCanvasOperationLocks } from '../src/components/canvas/CanvasOperationGuards.js';
import { checkSmartUpscaleSize, closestImageAspectRatio, EDIT_MODE_LABELS, OUTPAINT_DEFAULT_PROMPT,
  OUTPAINT_SCENE, outpaintGeometry, SMART_UPSCALE_SCENE } from '../src/utils/MediaEditPolicy.js';
import { IMAGE_EDIT_SCENES, isUnsupportedScene } from '../src/utils/ProviderModelMessages.js';
import { OPEN_ONELINK_CONFIG_EVENT, showUnsupportedScene } from '../src/components/image-edit/ImageSceneActions.js';
import { useToastStore } from '../src/stores/toastStore.js';
const { apiCreateCanvasExecution } = await import('../src/api/canvas.js');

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
    IMAGE_EDIT_SCENES, isUnsupportedScene, showUnsupportedScene,
    EDIT_MODE_LABELS, checkSmartUpscaleSize, closestImageAspectRatio, SMART_UPSCALE_SCENE,
    OUTPAINT_DEFAULT_PROMPT, OUTPAINT_SCENE, outpaintGeometry,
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

test('目录拒绝重绘、消除笔、扩图与超清时打开配置提示，不开启编辑、上传或执行', async (t) => {
  const unsupported = { available: false, reason: 'SCENE_CUSTOM_PROVIDER_UNSUPPORTED' };
  const configEvents = [];
  const onConfig = (event) => configEvents.push(event.type);
  request.setAuthSession({ userId: 'image-editor' });
  window.addEventListener(OPEN_ONELINK_CONFIG_EVENT, onConfig);
  t.after(() => {
    request.clearAuthSession();
    window.removeEventListener(OPEN_ONELINK_CONFIG_EVENT, onConfig);
    useToastStore.getState().hideToast();
  });
  const { hook } = await fixture('image', {
    uploadCanvasAsset: () => assert.fail('目录拒绝后不能上传'),
  });
  t.after(hook.unmount);
  const props = {
    nodes: [view('image')], canvasId: 'canvas',
    cancelPendingClicks: () => assert.fail('目录拒绝后不能开启编辑器'),
    start: () => assert.fail('目录拒绝后不能提交执行'),
  };
  for (const [mode, sceneKey] of Object.entries(IMAGE_EDIT_SCENES)) {
    hook.render(props).open('source', EDIT_MODE_LABELS[mode], { [sceneKey]: unsupported });
    assert.equal(hook.render(props).editor, null);
    const { toast } = useToastStore.getState();
    assert.equal(toast.message, '当前服务商模型不支持此功能，请切换 OneLinkAI 试试');
    toast.action.onClick();
    useToastStore.getState().hideToast();

    hook.render(props).open('source', EDIT_MODE_LABELS[mode], { [sceneKey]: { available: false, reason: 'SCENE_NOT_ENABLED' } });
    assert.equal(hook.render(props).editor, null);
    assert.equal(useToastStore.getState().toast, null);
  }
  assert.deepEqual(configEvents, Array(4).fill(OPEN_ONELINK_CONFIG_EVENT));
});

test('画布扩图按场景提交像素边距，保留零并允许面积三倍的满拉边界', async () => {
  const { hook } = await fixture('image');
  const requests = mockFetch([{ executionId: 'expand-one' }, { executionId: 'expand-two' }]);
  const starts = [];
  const versions = { requestId: expectedResultId, baseRevision: 1, expectedOutputVersion: 0 };
  const props = { nodes: [view('image')], canvasId: 'canvas', cancelPendingClicks: () => {},
    start: async (nodeId, payload, options) => {
      starts.push([nodeId, payload, options.expectedResultId, options.wait]);
      const signal = new AbortController().signal;
      const prepared = await options.prepare(signal);
      await apiCreateCanvasExecution('canvas', { ...prepared, nodeId, ...versions, signal });
      return { outputs: [{ assetId: resultAssetId }], target: { data: { resultAssetViews: { [resultAssetId]: { url: '/new' } } } } };
    },
  };
  props.nodes[0].data.model = 'canvas-outpaint-model';
  for (const scenes of [undefined, { [OUTPAINT_SCENE]: { available: false } }]) {
    hook.render(props).open('source', '扩图', scenes);
    assert.equal(hook.render(props).editor, null);
  }
  const imageEditScenes = { [OUTPAINT_SCENE]: { available: true, resolvedSource: {
    providerKind: 'custom', providerName: '自定义', modelName: '扩图',
  } } };
  const zeros = { left_expansion_ratio: 0, right_expansion_ratio: 0, up_expansion_ratio: 0, down_expansion_ratio: 0 };
  const sourceSize = { width: 400, height: 200 };
  for (const [selected, prompt] of [[undefined, '   '], ['generate-only', '延伸天空']]) {
    props.nodes[0].data.model = selected;
    hook.render(props).open('source', '扩图', imageEditScenes);
    const { onSave: { submitCanvas }, imageEditScenes: editorScenes } = hook.render(props).editor;
    assert.strictEqual(editorScenes, imageEditScenes);
    const started = starts.length;
    await assert.rejects(submitCanvas({ mode: 'outpaint', sourceSize, expandOptions: zeros }), /扩大画布/);
    assert.equal(starts.length, started);
    await submitCanvas({ mode: 'outpaint', prompt, sourceSize, expandOptions: { ...zeros, right_expansion_ratio: 2 } });
    hook.render(props).close();
  }
  assert.deepEqual(starts, Array(2).fill(['source', null, expectedResultId, true]));
  assert.deepEqual(requests.map(call => [call.url, call.options.method, JSON.parse(call.options.body)]),
    [OUTPAINT_DEFAULT_PROMPT, '延伸天空'].map(prompt => ['/api/v1/canvases/canvas/executions', 'POST', {
      ...versions, nodeId: 'source', operation: 'image.outpaint', parameters: {
        imageAssetId: sourceAssetId, prompt, geometry: { left: 0, right: 800, top: 0, bottom: 0 },
      },
    }]));
});

test('画布重绘和消除笔上传 PNG 并提交平台场景，请求独立于节点模型', async () => {
  const maskAssetId = '53000000-0000-4000-8000-000000000004';
  const mask = 'data:image/png;base64,eA==';
  const signal = new AbortController().signal;
  const uploads = [];
  const { hook } = await fixture('image', {
    fetch: async (url, options) => {
      assert.equal(url, mask);
      assert.equal(options.signal, signal);
      return new Response('x', { headers: { 'Content-Type': 'image/png' } });
    },
    uploadCanvasAsset: async (file, type, options) => {
      assert.equal(file.type, 'image/png');
      assert.equal(type, 'image');
      assert.equal(options.signal, signal);
      uploads.push(file);
      return { assetId: maskAssetId };
    },
  });
  const canvasId = '53000000-0000-4000-8000-000000000005';
  const requestId = '53000000-0000-4000-8000-000000000006';
  const props = { nodes: [view('image')], canvasId, cancelPendingClicks: () => {},
    start: async (nodeId, payload, options) => {
      assert.equal(payload, null);
      assert.equal(options.expectedResultId, expectedResultId);
      assert.equal(options.wait, true);
      const prepared = await options.prepare(signal);
      const result = await apiCreateCanvasExecution(canvasId, { ...prepared, nodeId, requestId, baseRevision: 0, expectedOutputVersion: 0, signal });
      return { ...result, target: { data: { resultAssetViews: { [resultAssetId]: { url: '/new' } } } } };
    },
  };
  for (const [action, mode, prompt, model] of [
    ['局部重绘', 'inpaint', '改成深蓝', 'async-edit'],
    ['局部重绘', 'inpaint', '改成深蓝', 'generate-only'],
    ['消除笔', 'erase', '移除蒙版选区内的对象并自然填补背景，保留其他区域', undefined],
  ]) {
    props.nodes[0].data.model = model;
    const calls = mockFetch([{ outputs: [{ assetId: resultAssetId }] }]);
    hook.render(props).open('source', action, { 'image.inpaint': { available: false } });
    assert.equal(hook.render(props).editor, null);
    hook.render(props).open('source', action, { 'image.inpaint': { available: true } });
    const { submitCanvas } = hook.render(props).editor.onSave;
    await assert.rejects(() => submitCanvas({ mode, prompt }), /PNG 编辑蒙版/);
    assert.deepEqual(await submitCanvas({ mode, prompt, mask, target_resolution: '4K' }),
      { id: resultAssetId, imageUrl: '/new', originalUrl: '/new' });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, `/api/v1/canvases/${canvasId}/executions`);
    assert.equal(calls[0].options.method, 'POST');
    assert.deepEqual(JSON.parse(calls[0].options.body), { requestId, nodeId: 'source', baseRevision: 0, expectedOutputVersion: 0, operation: 'image.edit',
      parameters: { imageAssetId: sourceAssetId, prompt, maskAssetId } });
    hook.render(props).close();
  }
  assert.equal(uploads.length, 3);
});

test('画布超清仅按场景档位提交，节点异步模型只支持 2K 时仍可提交 4K', async () => {
  const uploads = [];
  const starts = [];
  const commands = [];
  const requests = mockFetch([{ executionId: 'upscale-one' }, { executionId: 'upscale-two' }]);
  const { hook } = await fixture('image', {
    uploadCanvasAsset: async (...args) => { uploads.push(args); return { assetId: resultAssetId }; },
    fetch: () => assert.fail('拒绝的尺寸不能读取蒙版'),
  });
  const props = { nodes: [view('image')], canvasId: 'canvas', cancelPendingClicks: () => {},
    start: async (nodeId, _payload, options) => {
      starts.push([nodeId, options.expectedResultId]);
      const command = await options.prepare(new AbortController().signal);
      commands.push(command);
      await apiCreateCanvasExecution('canvas', { ...command, nodeId, requestId: expectedResultId, baseRevision: 1, expectedOutputVersion: 0 });
      return { outputs: [{ assetId: resultAssetId }], target: { data: { resultAssetViews: { [resultAssetId]: { url: '/upscaled' } } } } };
    },
  };
  props.nodes[0].data.model = 'generate-only';
  hook.render(props).open('source', '智能超清', { [SMART_UPSCALE_SCENE]: { available: false } });
  assert.equal(hook.render(props).editor, null);
  for (const selected of ['generate-only', undefined]) {
    props.nodes[0].data.model = selected;
    hook.render(props).open('source', '智能超清', { [SMART_UPSCALE_SCENE]: { available: true, supportedSizes: ['4K'] } });
    const { editor } = hook.render(props);
    assert.deepEqual(editor.imageEditScenes[SMART_UPSCALE_SCENE].supportedSizes, ['4K']);
    const posted = requests.length;
    await assert.rejects(editor.onSave.submitCanvas({ mode: 'upscale', target_resolution: '2K' }), /智能超清场景不支持 2K/);
    assert.equal(requests.length, posted);
    await editor.onSave.submitCanvas({ mode: 'upscale', target_resolution: '4K', sourceSize: { width: 1600, height: 900 } });
    hook.render(props).close();
  }
  const expected = { operation: 'image.smart_upscale', parameters: {
    imageAssetId: sourceAssetId, size: '4K', aspectRatio: '16:9', prompt: '在不改变画面内容的情况下提高画面清晰度和细节',
  } };
  assert.deepEqual(starts, Array(2).fill(['source', expectedResultId]));
  assert.deepEqual(commands, Array(2).fill(expected));
  assert.deepEqual(requests.map(call => JSON.parse(call.options.body)),
    Array(2).fill({ ...expected, nodeId: 'source', requestId: expectedResultId, baseRevision: 1, expectedOutputVersion: 0 }));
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
