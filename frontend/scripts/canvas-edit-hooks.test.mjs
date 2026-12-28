import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { createTestViteServer } from './lib/create-test-vite-server.mjs';
import { editParameters } from '../src/api/CreationMediaEdit.js';
import * as assets from '../src/components/canvas/CanvasAssets.js';
import * as edits from '../src/components/canvas/CanvasImageEdits.js';
import * as remoteEdits from '../src/components/canvas/CanvasRemoteImageEdit.js';
import * as scopes from '../src/utils/CreationEditScope.js';
import { getCanvasOperationLocks, guardCanvasSystemUpdate, guardCanvasNodeUpdate } from '../src/components/canvas/CanvasOperationGuards.js';

const oldId = '10000000-0000-0000-0000-000000000001';
const newId = '20000000-0000-0000-0000-000000000001';
const node = (type = 'image') => ({ id: 'source', type, data: { asset: { asset_id: oldId, asset_type: type, url: '/old' } } });

test('图片提交准备阶段即启动节点动画，关闭弹窗及轮询期间保持，完成后清理', async () => {
  let resolve;
  const hook = mount('UseCanvasImageEdits', [node()], {
    savePendingImage: () => new Promise((done) => { resolve = done; }),
  });
  hook.result.open('source', '局部重绘');
  const editor = hook.editor;
  const finish = editor.onSave.beginSubmission();
  const operation = hook.nodes[0].data.canvasEditOperation;
  assert.ok(operation);
  hook.result.close();
  assert.equal(hook.nodes[0].data.canvasEditOperation, operation);
  const saving = editor.onSave.pending({});
  assert.equal(hook.nodes[0].data.canvasEditOperation, operation);
  resolve({ id: newId, asset_id: newId, originalUrl: '/new' });
  await saving;
  finish();
  assert.equal(hook.nodes[0].data.canvasEditOperation, undefined);
  assert.equal(hook.nodes[0].data.asset.asset_id, newId);
});

test('图片提交准备失败可清理节点动画，未提交时关闭不启动动画', () => {
  const hook = mount('UseCanvasImageEdits', [node()]);
  hook.result.open('source', '局部重绘');
  const finish = hook.editor.onSave.beginSubmission();
  assert.equal(hook.nodes[0].data.editing, true);
  finish();
  assert.equal(hook.nodes[0].data.editing, undefined);
});

test('画布图片保存使用账号范围，业务目标保留源资产，裁剪翻转均可回写', async () => {
  for (const mode of ['裁剪', '翻转']) {
    const calls = [];
    const hook = mount('UseCanvasImageEdits', [node()], {
      savePendingImage: async (...args) => {
        calls.push(args);
        return { id: newId, asset_id: newId, originalUrl: '/new' };
      },
    });
    hook.result.open('source', mode);
    assert.equal(hook.editor.onSave.scope, `creation:owner:account-a:${oldId}`);
    assert.equal(hook.editor.onSave.destinationScope, 'canvas:canvas');
    assert.equal(hook.editor.onSave.canvasId, 'canvas');
    const pending = { image: { asset_id: newId } };
    await hook.editor.onSave.pending(pending);
    assert.equal(calls[0][0], hook.editor.onSave.scope);
    assert.equal(calls[0][1], pending);
    assert.equal(hook.nodes[0].data.asset.asset_id, newId);
    assert.deepEqual(hook.assetsChanged, ['canvas']);
  }
});

test('账号未就绪时提前阻止打开编辑器', () => {
  const hook = mount('UseCanvasImageEdits', [node()], {
    useCreationStore: Object.assign((select) => select({ ownerId: null }), { getState: () => ({ ownerId: null }) }),
  });
  hook.result.open('source', '裁剪');
  assert.equal(hook.editor, undefined);
  assert.match(hook.toasts[0][0], /账号信息尚未就绪/);
});

test('账号或会话变化后阻止保存和异步结果回写，包括图片尺寸读取期间', async () => {
  for (const phase of ['before', 'save', 'prepare']) {
    for (const change of ['owner', 'session']) {
      let ownerId = 'account-a', session = 1, resolve, calls = 0;
      const deferred = () => new Promise((done) => { resolve = done; });
      const image = { id: newId, asset_id: newId, originalUrl: '/new' };
      const hook = mount('UseCanvasImageEdits', [node()], {
        useCreationStore: Object.assign((select) => select({ ownerId }), { getState: () => ({ ownerId }) }),
        getAuthSessionGeneration: () => session,
        savePendingImage: () => { calls++; return phase === 'save' ? deferred() : Promise.resolve(image); },
        prepareCanvasMediaAsset: phase === 'prepare' ? deferred : async (value) => value,
      });
      hook.result.open('source', '裁剪');
      const switchAccount = () => { if (change === 'owner') ownerId = 'account-b'; else session++; };
      if (phase === 'before') switchAccount();
      const saving = hook.editor.onSave.pending({});
      if (phase !== 'before') {
        await new Promise((done) => setImmediate(done));
        switchAccount();
        resolve(image);
      }
      await assert.rejects(saving, { name: 'AbortError' });
      assert.equal(hook.nodes[0].data.asset.asset_id, oldId);
      assert.deepEqual(hook.assetsChanged, []);
      if (phase === 'before') assert.equal(calls, 0);
    }
  }
});

test('画布四种远程图片编辑通过节点任务提交，蒙版仅作为资产编号传递', async () => {
  const mask = new Blob(['mask'], { type: 'image/png' });
  const geometry = { left: 20, right: 20, top: 0, bottom: 0 };
  for (const [label, options, operation, expected] of [
    ['消除笔', { mode: 'erase', mask }, 'image.erase', { maskAssetId: 'mask' }],
    ['消除笔', { mode: 'erase', mask, prompt: '不得发送' }, 'image.erase', { maskAssetId: 'mask' }],
    ['局部重绘', { mode: 'inpaint', mask, prompt: ' 换色 ' }, 'image.edit', { maskAssetId: 'mask', prompt: '换色' }],
    ['智能超清', { mode: 'upscale', target_resolution: '2K' }, 'image.smart_upscale', { size: '2K' }],
    ['扩图', { mode: 'outpaint', geometry, prompt: '天空' }, 'image.outpaint', { geometry, prompt: '天空' }],
  ]) {
    let saved, uploads = 0;
    const hook = mount('UseCanvasImageEdits', [node()], {
      bridgeRef: { current: {
        getNodes: () => hook.nodes, revision: () => 7, persist: async () => true, enqueueSubmission: fn => fn(),
        acceptMediaResult: async (id, asset, ctx) => {
          assert.equal(id, 'source');
          assert.equal(ctx.operation, hook.nodes[0].data.canvasEditOperation);
          saved = asset.asset_id;
        },
      } },
      uploadCanvasAsset: async file => { assert.equal(file, mask); uploads++; return { asset_id: 'mask' }; },
      apiSubmitCanvasExecution: async (canvasId, input) => {
        assert.equal(canvasId, 'canvas');
        assert.equal(input.operation, operation);
        assert.equal(input.baseRevision, 7);
        if (options.mask) {
          assert.deepEqual(input.parameters, { imageAssetId: oldId, ...expected });
          assert.equal(Object.hasOwn(input, 'modelRef'), false);
        } else {
          assert.equal(input.parameters.imageAssetId, oldId);
          assert.ok(input.parameters.prompt);
          assert.equal(input.parameters.mask, undefined);
          for (const [key, value] of Object.entries(expected)) assert.deepEqual(input.parameters[key], value);
        }
        return { executionId: 'task', status: 'queued' };
      },
      waitForCanvasImageEdit: (...args) => remoteEdits.waitForCanvasImageEdit(...args, async () => {}),
      apiGetCanvasRun: async (_, id) => {
        assert.equal(id, 'task');
        return { status: 'succeeded', outputs: [{ assetId: newId, resultId: 'result' }] };
      },
      apiResolveCanvasAssetViews: async () => ({ items: [{ asset_id: newId, availability: 'ready', original_url: '/new' }] }),
    });
    hook.result.open('source', label);
    assert.equal(hook.editor.onSave.workbench, true);
    const result = await hook.editor.onSave.submitEdit({ options });
    assert.equal(result.originalUrl, '/new');
    assert.equal(uploads, options.mask ? 1 : 0);
    assert.equal(saved, newId);
    assert.equal(hook.nodes[0].data.canvasEditOperation, undefined);
  }
});

test('画布消除笔拒绝旧版蒙版编码并释放节点锁', async () => {
  const hook = mount('UseCanvasImageEdits', [node()], { bridgeRef: { current: {} } });
  hook.result.open('source', '消除笔');
  await assert.rejects(hook.editor.onSave.submitEdit({ options: { mode: 'erase', mask: 'data:image/png;base64,AA' } }), /重新涂抹/);
  assert.equal(hook.nodes[0].data.canvasEditOperation, undefined);
});

test('画布在上传前拒绝空蒙版和空白重绘提示词', async () => {
  const mask = new Blob(['mask'], { type: 'image/png' });
  const empty = new Blob([], { type: 'image/png' });
  for (const mode of ['erase', 'inpaint']) {
    await assert.rejects(remoteEdits.canvasImageEditInput({ mode, mask: empty, prompt: '换色' }, oldId, assert.fail), /重新涂抹/);
  }
  await assert.rejects(remoteEdits.canvasImageEditInput({ mode: 'inpaint', mask, prompt: '  ' }, oldId, assert.fail), /请输入重绘提示词/);
});

test('消除笔仅显示涂抹提示，局部重绘保留提示词输入框', async t => {
  t.mock.method(createRequire(import.meta.url)('react-dom'), 'createPortal', tree => tree);
  const server = await createTestViteServer({
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] }, appType: 'custom',
  });
  t.after(() => server.close());
  const { default: InpaintModal } = await server.ssrLoadModule('/src/components/image-edit/InpaintModal.jsx');
  globalThis.window = { innerWidth: 1400, innerHeight: 900 };
  globalThis.document = { body: {} };
  t.after(() => { delete globalThis.window; delete globalThis.document; });
  const render = mode => renderToStaticMarkup(createElement(InpaintModal, { mode, card: { imageUrl: '/source.png' } }));
  const eraser = render('eraser');
  const inpaint = render('inpaint');
  const hint = /请完整涂抹要消除的物体及其边缘和投影/;
  assert.match(eraser, hint);
  assert.doesNotMatch(eraser, /<textarea/);
  assert.doesNotMatch(inpaint, hint);
  assert.match(inpaint, /<textarea[^>]*aria-label="重绘提示词"/);
});

function moduleSource(path) {
  return readFileSync(new URL(`../src/${path}.js`, import.meta.url), 'utf8')
    .replace(/^import .*;$/mg, '').replace(/export /g, '');
}

function mount(file, initial, overrides = {}) {
  let nodes = initial, editor;
  const writes = [], toasts = [], assetsChanged = [];
  const effects = [];
  const refs = [];
  const source = moduleSource(`components/canvas/${file}`);
  const name = file === 'UseCanvasImageEdits' ? 'useCanvasImageEdits' : 'useCanvasVideoEdits';
  const api = runInNewContext(source + ';' + name, {
    ...assets, ...edits, ...remoteEdits, ...scopes, crypto, DOMException, getCanvasOperationLocks, useCallback: (fn) => fn, useEffect: (fn) => effects.push(fn),
    useCreationStore: Object.assign((select) => select({ ownerId: 'account-a' }), { getState: () => ({ ownerId: 'account-a' }) }),
    useRef: (current) => { const ref = { current }; refs.push(ref); return ref; }, useState: () => [null, (value) => { editor = value; }],
    prepareCanvasMediaAsset: async (asset) => asset, getAuthSessionGeneration: () => 1,
    showGlobalToast: (...args) => toasts.push(args),
    dispatchCanvasAssetsChanged: (...args) => assetsChanged.push(...args), ...overrides,
  });
  const result = api({ nodes, bridgeRef: overrides.bridgeRef, canvasId: 'canvas', cancelPendingClicks: () => {},
    setNodes: (update, options = {}) => {
      writes.push(options);
      const next = typeof update === 'function' ? update(nodes) : update;
      const guarded = options.origin === 'system' ? guardCanvasSystemUpdate(nodes, next)
        : guardCanvasNodeUpdate(nodes, next, { origin: options.origin });
      const accepted = guarded !== nodes;
      refs.filter((ref) => ref.current === nodes).forEach((ref) => { ref.current = guarded; });
      nodes = guarded;
      return accepted;
    } });
  effects.forEach((effect) => effect());
  return {
    result,
    writes,
    toasts,
    assetsChanged,
    get editor() { return editor; },
    get nodes() { return nodes; },
    replace: (next) => { nodes = next; },
  };
}

test('首传成功后独立批量导入每个节点补交一次上传批次', () => {
  const initial = ['image', 'video'].map((type) => {
    const item = node(type);
    item.id = type;
    item.data.asset = { ...item.data.asset, source: 'local-upload', uploadStatus: 'ready' };
    return item;
  });
  const hook = mount('UseCanvasImageEdits', initial);
  for (const item of hook.nodes) {
    assert.equal(item.data.nodeResults.batches.length, 1);
    assert.equal(item.data.nodeResults.batches[0].source, 'upload');
  }
});

test('图片保存晚到时拒绝覆盖新资产', async () => {
  let resolve;
  const hook = mount('UseCanvasImageEdits', [node()], {
    savePendingImage: () => new Promise((done) => { resolve = done; }),
  });
  hook.result.open('source', '裁剪');
  const saving = hook.editor.onSave.pending({});
  hook.replace([{ ...node(), data: { asset: { ...node().data.asset, asset_id: newId } } }]);
  resolve({ id: 'pending-edit:local', creationAssetId: newId, originalUrl: '/new' });
  await assert.rejects(saving, /未写回/);
  assert.equal(hook.nodes[0].data.nodeResults, undefined);
  assert.equal(hook.nodes[0].data.asset.asset_id, newId);
  assert.deepEqual(hook.assetsChanged, []);
});

const trim = { mode: 'trim', start_time: 1, end_time: 4, duration: 5 };
const videoExecution = ['api/CanvasMediaExecution', 'api/CanvasVideoEdit',
  'components/canvas/CanvasNodeResults', 'components/canvas/CanvasOutputRecovery'].map(moduleSource).join('\n');

// 运行画布视频编辑、上游核对和历史投影，仅替换服务端回执与轮询时钟。
function mountEdit(file, overrides = {}, assetId = newId) {
  if (file === 'UseCanvasImageEdits') return mount(file, [node()], overrides);
  const editor = { token: crypto.randomUUID() };
  const calls = [];
  const bridge = {
    editor, canvasId: 'canvas', ready: true, current: () => true, getNodes: () => hook.nodes,
    enqueueSubmission: fn => fn(), persist: async () => { calls.push('保存'); return true; }, revision: () => 7,
  };
  const output = { index: 0, resultId: 'result', assetId };
  let submitted;
  const execution = runInNewContext(videoExecution + '\n;({ executeCanvasVideoEdit, projectRemoteOutputs })', {
    crypto, editParameters, getAuthSessionGeneration: () => 1, setTimeout: queueMicrotask,
    apiCanvasNodeResults: async (canvasId, nodeId) => {
      assert.equal(canvasId, 'canvas');
      calls.push(nodeId);
      if (nodeId === 'source') return { outputVersion: 3, currentResultId: 'old',
        batches: [{ outputs: [{ resultId: 'old', assetId: oldId }] }] };
      assert.equal(nodeId, submitted.parameters.targetNodeId);
      return { nodeId, outputVersion: 1, currentResultId: output.resultId,
        batches: [{ batchId: 'batch', createdAt: '2026-12-24T00:00:00Z', outputs: [output] }] };
    },
    apiSubmitCanvasExecution: async (canvasId, input, options) => {
      assert.equal(canvasId, 'canvas');
      assert.equal(options.editor, editor);
      assert.equal(input.requestId, hook.nodes[0].data.canvasEditOperation);
      submitted = structuredClone(input);
      calls.push('提交');
      return { status: 'queued', executionId: 'task' };
    },
    apiGetCanvasRun: async (canvasId, id, options) => {
      assert.equal(canvasId, 'canvas');
      assert.equal(id, 'task');
      assert.equal(options.nodeId, 'source');
      calls.push('轮询');
      return { status: 'succeeded', operation: submitted.operation, targetNodeId: submitted.parameters.targetNodeId, outputs: [output] };
    },
    apiResolveCanvasAssetViews: async (canvasId, ids) => {
      assert.equal(canvasId, 'canvas');
      assert.deepEqual([...ids], [assetId]);
      calls.push('解析');
      return { items: [{ asset_id: assetId, original_url: '/new', availability: 'ready' }] };
    },
    ...overrides,
  });
  const hook = mount(file, [{ ...node('video'), position: { x: 0, y: 0 } }], { bridgeRef: { current: bridge }, ...execution, ...overrides });
  return Object.assign(hook, { calls, submission: () => submitted });
}

test('视频截取与选帧按执行目标独立建卡，保留源视频及历史，删除后不复活', async () => {
  for (const [options, operation, type, fields] of [
    [trim, 'video.trim', 'video', { startSeconds: 1, endSeconds: 4 }],
    [{ mode: 'frame_extract', timestamp: 2, duration: 5 }, 'video.extract_frame', 'image', { timestampSeconds: 2 }],
  ]) {
    const hook = mountEdit('UseCanvasVideoEdits');
    hook.result.open('source', options.mode);
    assert.equal(hook.editor.sourceAsset.canvas_id, 'canvas');
    assert.equal(hook.editor.sourceAsset.canvasEditScope, 'canvas:source');
    await hook.editor.submit(hook.editor.sourceAsset, options);
    const { requestId, parameters: { targetNodeId } } = hook.submission();
    assert.ok(targetNodeId && targetNodeId !== 'source' && targetNodeId !== requestId);
    assert.deepEqual(hook.submission(), { requestId, operation, nodeId: 'source', baseRevision: 7,
      expectedOutputVersion: 3, parameters: { targetNodeId, ...fields } });
    assert.deepEqual(hook.calls, ['保存', 'source', '提交', '轮询', targetNodeId, '解析']);
    assert.equal(hook.nodes.length, 2);
    assert.equal(hook.nodes[0].data.asset.asset_id, oldId);
    assert.equal(hook.nodes[0].data.nodeResults, undefined);
    const target = hook.nodes[1];
    assert.equal(target.id, targetNodeId);
    assert.equal(target.type, type);
    assert.equal(target.data.asset.asset_id, newId);
    assert.equal(target.data.asset.url, '/new');
    assert.equal(target.data.nodeResults.currentResultId, 'result');
    assert.equal(target.data.nodeResults.batches[0].id, 'batch');
    assert.equal(target.data.outputVersion, 1);
    assert.equal(hook.toasts.some((toast) => toast[1] === 'success'), true);
    assert.deepEqual(hook.assetsChanged, ['canvas']);
  }
  const hook = mountEdit('UseCanvasVideoEdits', {
    prepareCanvasMediaAsset: async asset => { hook.replace([]); return asset; },
  });
  hook.result.open('source', 'trim');
  assert.equal(await hook.editor.submit(hook.editor.sourceAsset, trim), undefined);
  assert.equal(hook.nodes.length, 0);
  assert.equal(hook.toasts.some((toast) => toast[1] === 'success'), false);
  assert.deepEqual(hook.assetsChanged, []);
});

const region = { x: 0.1, y: 0.6, width: 0.8, height: 0.4 };
const subtitle = { mode: 'subtitle_remove', duration: 120, region };
const upscale = { mode: 'upscale', duration: 3, resolution: '1080P' };

// 挂载真实编辑 Hook，保留执行 API、请求序列化和错误处理，只在 HTTP 边界返回回执。
async function sceneEditor(t, respond, source = node('video')) {
  const server = await createTestViteServer({ server: { middlewareMode: true, hmr: false, ws: false, watch: null }, appType: 'custom' });
  t.after(() => server.close());
  const { useCanvasVideoEdits } = await server.ssrLoadModule('/src/components/canvas/UseCanvasVideoEdits.js');
  const document = new EventTarget();
  globalThis.document = document;
  globalThis.window = Object.assign(new EventTarget(), { document, location: new URL('https://app.test'), HTMLIFrameElement: class {} });
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const root = createRoot(Object.assign(new EventTarget(), { nodeType: 1, tagName: 'DIV', ownerDocument: document }));
  t.after(async () => {
    await act(async () => root.unmount());
    delete globalThis.IS_REACT_ACT_ENVIRONMENT;
    delete globalThis.document;
    delete globalThis.window;
  });
  const calls = [];
  const editor = { token: crypto.randomUUID(), current: () => true };
  let edits, nodes = [source];
  const bridge = {
    editor, canvasId: 'canvas', ready: true, current: editor.current, getNodes: () => nodes,
    enqueueSubmission: fn => fn(), persist: async () => { calls.push('保存'); return true; }, revision: () => 7,
  };
  t.mock.method(globalThis, 'fetch', async (url, { method, headers, body }) => {
    const path = new URL(url, window.location).pathname;
    calls.push(method + ' ' + path);
    if (path === '/api/v1/canvases/canvas/nodes/source/results') return Response.json({
      nodeId: 'source', outputVersion: 3, currentResultId: 'old', batches: [{ outputs: [{ resultId: 'old', assetId: oldId }] }],
    });
    assert.equal(headers.get('X-Canvas-Editor'), editor.token);
    const input = JSON.parse(body);
    assert.equal(input.requestId, nodes[0].data.canvasEditOperation);
    return respond(input);
  });
  function Probe() {
    edits = useCanvasVideoEdits({
      nodes, canvasId: 'canvas', bridgeRef: { current: bridge }, cancelPendingClicks: () => {},
      setNodes: update => { nodes = guardCanvasSystemUpdate(nodes, update(nodes)); },
      onExecutionAccepted: accepted => {
        assert.equal(nodes[0].data.canvasEditOperation, undefined);
        calls.push(accepted);
      },
    });
    return null;
  }
  await act(async () => root.render(createElement(Probe)));
  return {
    calls, get nodes() { return nodes; }, get editor() { return edits.editor; },
    async submit(options) {
      await act(async () => edits.open('source', options.mode === 'upscale' ? '智能超清' : '去字幕'));
      let receipt;
      await act(async () => {
        receipt = await edits.editor.submit(edits.editor.sourceAsset, options, () => { calls.push('关窗'); edits.close(); });
      });
      return receipt;
    },
  };
}

const sceneCalls = ['保存', 'GET /api/v1/canvases/canvas/nodes/source/results', 'POST /api/v1/canvases/canvas/executions'];

test('长视频去字幕与两档超清仅提交一次，受理后关窗、释放编辑锁并交接原回执，不轮询或预建卡片', async t => {
  let input;
  const hook = await sceneEditor(t, body => {
    input = body;
    return Response.json({ canvasId: 'canvas', nodeId: 'source', executionId: 'task', status: 'queued',
      operation: body.operation, targetNodeId: body.parameters.targetNodeId }, { status: 202 });
  });
  for (const [options, fields] of [
    [subtitle, { region }], [{ ...subtitle, duration: 3 }, { region }],
    [upscale, { resolution: '1080p' }], [{ ...upscale, resolution: '4K', duration: 2 }, { resolution: '4k' }],
  ]) {
    const receipt = await hook.submit(options);
    const { requestId, parameters: { targetNodeId } } = input;
    assert.ok(targetNodeId && targetNodeId !== requestId && targetNodeId !== 'source');
    assert.deepEqual(input, { requestId, nodeId: 'source', operation: 'video.' + options.mode,
      expectedOutputVersion: 3, baseRevision: 7, parameters: { targetNodeId, ...fields } });
    assert.equal(receipt.executionId, 'task');
    assert.deepEqual(hook.calls.splice(0), [...sceneCalls, '关窗', receipt]);
    assert.equal(hook.editor, null);
    assert.deepEqual(hook.nodes, [node('video')]);
  }
});

test('去字幕和超清校验时长、区域及源版本，拒绝时保持弹窗并释放编辑锁', async t => {
  const source = node('video');
  source.data.outputVersion = 2;
  const hook = await sceneEditor(t, assert.fail, source);
  for (const duration of [NaN, Infinity, 0, -1, 2.99]) await assert.rejects(hook.submit({ ...subtitle, duration }), /时长/);
  await assert.rejects(hook.submit({ ...upscale, duration: 2.99 }), /至少 3 秒/);
  await assert.rejects(hook.submit({ ...upscale, resolution: '4K', duration: 1.99 }), /至少 2 秒/);
  for (const invalid of [{ x: -0.1 }, { y: NaN }, { width: 0 }, { height: 0 }, { width: 1 }, { height: 0.5 }]) {
    await assert.rejects(hook.submit({ ...subtitle, region: { ...region, ...invalid } }), /字幕区域/);
  }
  assert.deepEqual(hook.calls, []);
  await assert.rejects(hook.submit(subtitle), /源视频版本已变化/);
  assert.deepEqual(hook.calls, sceneCalls.slice(0, 2));
  assert.ok(hook.editor);
  assert.equal(hook.nodes[0].data.canvasEditOperation, undefined);
});

test('明确拒绝显示中文，5xx、断网或目标不匹配提示刷新核对，均不关窗、不移交、不重发', async t => {
  const unknown = /视频编辑受理结果未知，请刷新画布核对，避免重复提交/;
  let reply;
  const hook = await sceneEditor(t, input => reply(input));
  for (const [respond, expected] of [
    [() => Response.json({ error: { code: 'VIDEO_UPSCALE_ALREADY_AT_TARGET' } }, { status: 400 }),
      { status: 400, message: '原视频已达到目标清晰度，无需重复超清' }],
    [() => Response.json({}, { status: 503 }), unknown],
    [() => { throw new TypeError('offline'); }, unknown],
    [input => Response.json({ ...input, canvasId: 'canvas', executionId: 'task', targetNodeId: 'wrong' }), unknown],
  ]) {
    reply = respond;
    await assert.rejects(hook.submit(upscale), expected);
    assert.deepEqual(hook.calls.splice(0), sceneCalls);
    assert.ok(hook.editor);
    assert.deepEqual(hook.nodes, [node('video')]);
  }
});

test('替换上传接管暂存文件，沿用画布项目归属，成功后提交', async () => {
  const original = node();
  const pending = assets.applyCanvasAsset([original], original.id, {
    asset_type: 'image', source: 'local-upload', url: 'blob:replace',
    file: new File(['图片'], '替换.png'), uploadStatus: 'uploading',
  });
  const calls = [];
  const hook = mount('UseCanvasImageEdits', pending, {
    apiGetCanvasDocument: async () => ({ project_id: 'project' }),
    uploadCanvasAsset: async (...args) => { calls.push(args); return { asset_id: newId, asset_type: 'image', url: '/new', name: '替换.png' }; },
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls.length, 1);
  assert.equal(calls[0][2].projectId, 'project');
  assert.equal(hook.nodes[0].data.nodeResults.batches.length, 2);
  assert.equal(hook.nodes[0].data.asset.asset_id, newId);
  assert.equal(hook.nodes[0].data.label, '替换');
});

function mountPendingEdit(file) {
  const started = Promise.withResolvers();
  const pending = Promise.withResolvers();
  const hold = async asset => {
    started.resolve();
    await pending.promise;
    return asset;
  };
  const hook = mountEdit(file, file === 'UseCanvasImageEdits'
    ? { savePendingImage: () => hold({ id: newId, asset_id: newId, originalUrl: '/new' }) }
    : { prepareCanvasMediaAsset: hold });
  return { hook, started: started.promise, pending };
}

test('仅打开关闭编辑器不设置任务状态，保存期间设置并在成功或失败后清理', async () => {
  for (const file of ['UseCanvasImageEdits', 'UseCanvasVideoEdits']) {
    for (const fail of [false, true]) {
      const { hook, started, pending } = mountPendingEdit(file);
      hook.result.open('source', 'trim');
      assert.equal(hook.nodes[0].data.editing, undefined);
      const editor = hook.editor;
      hook.result.close();
      assert.equal(hook.nodes[0].data.editing, undefined);
      const saving = file === 'UseCanvasImageEdits' ? editor.onSave.pending({})
        : editor.submit(editor.sourceAsset, trim);
      assert.equal(hook.nodes[0].data.editing, true);
      await started;
      hook.result.close();
      assert.equal(hook.nodes[0].data.editing, true);
      if (fail) {
        pending.reject(new Error('失败'));
        await assert.rejects(saving, /失败/);
      } else {
        pending.resolve();
        await saving;
      }
      assert.equal(hook.nodes[0].data.editing, undefined);
      assert.equal(hook.nodes[0].data.canvasEditOperation, undefined);
      if (!fail && file === 'UseCanvasVideoEdits') {
        assert.deepEqual(hook.writes.map(options => options.origin), ['system', 'user-add', 'system']);
      } else assert.ok(hook.writes.every((options) => options.origin === 'system'));
      if (fail) assert.deepEqual(hook.assetsChanged, []);
    }
  }
});

test('运行期间新增下游执行锁，图片视频回写都拒绝且视频不提示成功', async () => {
  for (const file of ['UseCanvasImageEdits', 'UseCanvasVideoEdits']) {
    const { hook, started, pending } = mountPendingEdit(file);
    hook.result.open('source', 'trim');
    const saving = file === 'UseCanvasImageEdits' ? hook.editor.onSave.pending({})
      : hook.editor.submit(hook.editor.sourceAsset, trim);
    await started;
    hook.replace([...hook.nodes, { id: 'downstream', data: { submissionLocked: true, executionSourceIds: ['source'] } }]);
    pending.resolve();
    if (file === 'UseCanvasImageEdits') await assert.rejects(saving, /未写回/);
    else assert.equal(await saving, undefined);
    assert.deepEqual(hook.nodes.map(item => item.id), ['source', 'downstream']);
    assert.equal(hook.nodes[0].data.asset.asset_id, oldId);
    assert.equal(hook.nodes[0].data.editing, undefined);
    assert.equal(hook.toasts.some((toast) => toast[1] === 'success'), false);
    assert.deepEqual(hook.assetsChanged, []);
  }
});

test('视频结果缺少永久编号或源已删除时不提示成功', async () => {
  for (const remove of [false, true]) {
    const hook = mountEdit('UseCanvasVideoEdits', remove ? {
      apiGetCanvasRun: async () => { hook.replace([]); return { status: 'succeeded' }; },
    } : {}, 'temporary-result');
    hook.result.open('source', 'trim');
    const saving = hook.editor.submit(hook.editor.sourceAsset, trim);
    if (remove) await assert.rejects(saving, /源节点已变化/);
    else assert.equal(await saving, undefined);
    assert.equal(hook.nodes.length, remove ? 0 : 1);
    assert.equal(hook.toasts.some((toast) => toast[1] === 'success'), false);
    assert.deepEqual(hook.assetsChanged, []);
  }
});

test('打开编辑后新出现上游锁，提交前拒绝任务且不留下编辑状态', async () => {
  for (const file of ['UseCanvasImageEdits', 'UseCanvasVideoEdits']) {
    let calls = 0;
    const work = async () => { calls++; };
    const hook = mountEdit(file, { savePendingImage: work, apiSubmitCanvasExecution: work });
    hook.result.open('source', 'trim');
    hook.replace([...hook.nodes, { id: 'downstream', data: { submissionLocked: true, executionSourceIds: ['source'] } }]);
    const saving = file === 'UseCanvasImageEdits' ? hook.editor.onSave.pending({})
      : hook.editor.submit(hook.editor.sourceAsset, trim);
    await assert.rejects(saving, /任务保护/);
    assert.equal(calls, 0);
    assert.equal(hook.nodes[0].data.editing, undefined);
  }
});

test('替换上传完成时重算上游锁，不提交受保护节点的输出', async () => {
  let resolve;
  const original = node();
  const pending = assets.applyCanvasAsset([original], original.id, {
    asset_type: 'image', source: 'local-upload', url: 'blob:replace',
    file: new File(['图片'], '替换.png'), uploadStatus: 'uploading',
  });
  const hook = mount('UseCanvasImageEdits', pending, {
    apiGetCanvasDocument: async () => ({ project_id: 'project' }),
    uploadCanvasAsset: () => new Promise((done) => { resolve = done; }),
  });
  await new Promise((done) => setImmediate(done));
  hook.replace([...hook.nodes, { id: 'downstream', data: { submissionLocked: true, executionSourceIds: ['source'] } }]);
  resolve({ asset_id: newId, asset_type: 'image', url: '/new' });
  await new Promise((done) => setImmediate(done));
  assert.equal(hook.nodes[0].data.asset.asset_id, oldId);
  assert.equal(hook.nodes[0].data.nodeResults, undefined);
  assert.ok(hook.writes.every((options) => options.origin === 'system'));
});
