import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, test } from 'node:test';
import { act, createElement, useCallback } from 'react';
import { createRoot } from 'react-dom/client';
import { createTestViteServer } from './lib/create-test-vite-server.mjs';
import { awaitingCanvasSubmission } from '../src/components/canvas/CanvasAutosave.js';
import * as clipProject from '../src/components/canvas/ClipProject.js';
import { syncCanvasTextEdits } from '../src/components/canvas/CanvasTextEdits.js';
import { pendingMediaResults } from '../src/components/canvas/CanvasUploadHistory.js';
import { createCanvasSaveSession } from '../src/components/canvas/CanvasSaveSession.js';
import { createCanvasNode } from '../src/components/canvas/canvasNodeUtils.js';
import { getCanvasUnavailableAssetIds, readCanvasDocument, serializeCanvasDocument } from '../src/components/canvas/CanvasDocument.js';
import { resolveCanvasDocumentAssets } from '../src/components/canvas/CanvasAssetResolver.js';
import { followCanvasExecutions, syncRecoveredMedia } from '../src/components/canvas/CanvasExecutionRecovery.js';

const server = await createTestViteServer({ server: { middlewareMode: true, hmr: false, ws: false, watch: null }, appType: 'custom' });
after(() => server.close());
const canvas = await server.ssrLoadModule('/src/api/canvas.js');
const { getAuthSessionGeneration } = await server.ssrLoadModule('/src/api/request.js');
const canvasTextApi = await server.ssrLoadModule('/src/api/CanvasTextSubmissions.js');
const { restoreCanvasOutputs } = await server.ssrLoadModule('/src/components/canvas/CanvasOutputRecovery.js');
const { useCanvasHistory } = await server.ssrLoadModule('/src/components/canvas/UseCanvasHistory.js');
const { useCanvasAutosave } = await server.ssrLoadModule('/src/components/canvas/UseCanvasAutosave.js');
const { normalizeImageUrl } = await server.ssrLoadModule('/src/utils/imageUrl.js');
const { showGlobalToast, useToastStore } = await server.ssrLoadModule('/src/stores/toastStore.js');

// 运行页面原有的任务恢复、文档合并回调。挂载真实的历史和自动保存 Hook，不需要浏览器或媒体设备。
const page = await readFile(new URL('../src/pages/CanvasPage.jsx', import.meta.url), 'utf8');
function section(start, end, suffix = '') {
  const from = page.indexOf(start);
  const to = page.indexOf(end, from);
  assert.ok(from > 0 && to > from);
  return scope => new Function(...Object.keys(scope), page.slice(from, to) + suffix)(...Object.values(scope));
}
const installSync = section('const owner = saveSessionRef.current;\n    const local =', '  },[canvasId,history,referenceGraph.edges');
const startRecovery = section('const recoveryBase =', '        } catch (loadError)');
const installSave = section('const persistCanvas = useCallback(', '  useLayoutEffect(() => {\n    const activeOwner', 'return persistCanvas;');

const canvasId = 'c';
const job = { canvasId, executionId: 'export', operation: 'clip.render', status: 'running', nodeId: 'removed', targetNodeId: 'video' };
const home = '/api/v1/canvases/c';
const assetId = crypto.randomUUID();
const output = { nodeId: 'video', currentResultId: 'r', outputVersion: 1 };
const documentBefore = serializeCanvasDocument([]);
const finished = {
  id: canvasId, projectId: 'p', revision: 9, nodeStates: [output],
  document: { ...documentBefore, records: [{ id: 'video', type: 'free-canvas-node', x: 400, y: 10, props: { nodeType: 'video' } }] },
};

async function fixture(t, { paused, readOnly, completed, draft, saveRace, onSaveError } = {}) {
  const document = new EventTarget();
  globalThis.window = Object.assign(new EventTarget(), { document, location: new URL('https://app.test'), HTMLIFrameElement: class {} });
  globalThis.document = document;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const controller = new AbortController();
  const root = createRoot(Object.assign(new EventTarget(), { nodeType: 1, tagName: 'DIV', ownerDocument: document }));
  t.after(async () => {
    controller.abort();
    await act(async () => root.unmount());
    useToastStore.getState().hideToast();
    delete globalThis.IS_REACT_ACT_ENVIRONMENT;
    delete globalThis.document;
    delete globalThis.window;
  });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, { method, headers, body }) => {
    const path = new URL(url, window.location).pathname;
    calls.push({ method, path, editor: headers.get('X-Canvas-Editor'), body: body && JSON.parse(body) });
    if (path === home + '/executions') return Response.json({ items: completed ? [] : [{ ...job, canRecover: paused }] });
    if (path === home + '/executions/export/recover') return Response.json(job, { status: 202 });
    if (path === home + '/executions/export') {
      completed = true;
      return Response.json({ ...job, status: 'succeeded' });
    }
    if (path === home && method === 'PATCH') {
      const { baseRevision } = JSON.parse(body);
      if (typeof saveRace === 'function') {
        const response = saveRace(scope);
        if (response) return response;
      }
      if (baseRevision === 8) return Response.json({ error: { code: 'REVISION_CONFLICT' } }, { status: 409 });
      if (baseRevision === 9 && saveRace === 'editing') {
        scope.setNodes(nodes => [...nodes, createCanvasNode('text', undefined, 'late')]);
      }
      return Response.json({ id: canvasId, projectId: 'p', revision: baseRevision + 1 });
    }
    if (path === home && method === 'GET') return Response.json(completed ? finished : {
      id: canvasId, projectId: 'p', revision: 8, document: documentBefore, nodeStates: [],
    });
    if (path === home + '/nodes/video/results') return Response.json({ ...output, batches: [{
      batchId: 'batch', createdAt: '2026-12-24T01:00:00Z', outputs: [{ resultId: 'r', index: 0, assetId }],
    }] });
    if (path === '/api/v1/assets/resolve') return Response.json({ assets: [{
      assetId, available: true, originalUrl: 'https://cdn.test/out.mp4', contentType: 'video/mp4',
    }] });
    assert.fail(method + ' ' + path);
  });
  const isCurrent = () => !controller.signal.aborted;
  const editor = readOnly ? undefined : { token: crypto.randomUUID(), current: isCurrent };
  const owner = { canvasId, savedRevision: 8 };
  const syncRef = {}, acknowledgeSaveRef = {};
  const scope = {
    ...canvas, canvasId, editor, saveSessionRef: { current: owner }, syncRef, acknowledgeSaveRef,
    viewport: documentBefore.viewport, referenceGraph: { edges: [] }, serializeCanvasDocument, readCanvasDocument,
    restoreCanvasOutputs, resolveCanvasDocumentAssets, normalizeImageUrl, showGlobalToast, followCanvasExecutions,
    syncRecoveredMedia, signal: controller.signal, isCurrent, states: [], restoredNodes: [], initialPending: undefined,
    useCallback, canvasTextApi, getAuthSessionGeneration, syncCanvasTextEdits, ...clipProject,
    awaitingCanvasSubmission, pendingMediaResults, getCanvasUnavailableAssetIds,
    loadedCanvasId: canvasId, error: '', canvasRevision: 8, setCanvasRevision: revision => { scope.canvasRevision = revision; },
  };
  const writes = [];
  function Probe() {
    const history = useCanvasHistory(() => {}, false);
    scope.history = history;
    scope.setNodes = history.setNodes;
    scope.persist = installSave(scope);
    scope.autosave = useCanvasAutosave({ enabled: !readOnly, canvasId, nodes: history.nodes, viewport: scope.viewport,
      edges: scope.referenceGraph.edges, acknowledgeRef: acknowledgeSaveRef, onSaveError,
      persist: async () => { writes.push(syncRef.current.local()); return scope.persist(); } });
    return null;
  }
  await act(async () => root.render(createElement(Probe)));
  installSync(scope);
  owner.session = createCanvasSaveSession((id, body) => canvas.apiUpdateCanvasDocument(id, { ...body, editor }), undefined, {
    current: isCurrent, read: syncRef.current.read, project: canvas.canvasDocumentForSave,
    reconcile: syncRef.current.reconcile, local: syncRef.current.local,
  });
  owner.session.remember(canvasId, documentBefore);
  if (draft) await act(async () => scope.setNodes([createCanvasNode('text', undefined, 'draft')]));
  if (!saveRace) await act(async () => startRecovery(scope));
  const advance = ms => act(async () => { t.mock.timers.tick(ms); });
  return { calls, scope, writes, advance, controller, toast: () => useToastStore.getState().toast };
}

test('空画布仍跟进已删剪辑，服务端新卡按结果复原，自动保存不二次写入', async t => {
  const { calls, scope, writes, advance } = await fixture(t);
  assert.deepEqual(scope.history.nodes, []);
  await advance(2000);
  await advance(1000);
  assert.equal(scope.canvasRevision, 9);
  assert.deepEqual(scope.history.nodes.map(n => [n.id, n.type, n.position, n.data.asset.url, n.data.nodeResults.currentResultId]),
    [['video', 'video', { x: 400, y: 10 }, 'https://cdn.test/out.mp4', 'r']]);
  assert.equal(scope.history.canUndo, false);
  assert.deepEqual(writes, []);
  assert.deepEqual(calls.map(c => [c.method, c.path]), [
    ['GET', home + '/executions'], ['GET', home], ['GET', home + '/executions/export'], ['GET', home],
    ['GET', home + '/nodes/video/results'], ['POST', '/api/v1/assets/resolve'],
  ]);
});

test('首读后恰好完成，合并新卡保留本地草稿并只保存该次真实修改', async t => {
  const { scope, writes, advance } = await fixture(t, { completed: true, draft: true });
  assert.deepEqual(scope.history.nodes.map(n => n.id), ['video', 'draft']);
  await advance(1000);
  assert.deepEqual(writes.map(d => d.records.map(r => r.id)), [['video', 'draft']]);
  assert.deepEqual(writes[0].businessBindings, []);
});

test('需人工恢复时停止查询，编辑者确认一次后仅恢复并跟进原任务', async t => {
  const { calls, scope, advance, toast } = await fixture(t, { paused: true });
  await advance(2000);
  const { action } = toast();
  assert.equal(action.label, '恢复导出');
  assert.equal(calls.length, 2);
  await act(async () => Promise.all([action.onClick(), action.onClick()]));
  assert.equal(calls.length, 3);
  const receipt = calls[2];
  assert.equal(receipt.method, 'POST');
  assert.equal(receipt.path, home + '/executions/export/recover');
  assert.equal(receipt.editor, scope.editor.token);
  assert.deepEqual(Object.keys(receipt.body), ['requestId']);
  assert.match(receipt.body.requestId, /^[\da-f-]{36}$/);
  await advance(2000);
  assert.equal(calls[3].path, home + '/executions/export');
  assert.equal(scope.history.nodes[0].id, 'video');
});

for (const readOnly of [true, false]) test(readOnly ? '只读会话仅提示暂停' : '离开画布后迟到的恢复动作无效', async t => {
  const { calls, advance, controller, toast } = await fixture(t, { paused: true, readOnly });
  await advance(2000);
  const { action } = toast();
  if (readOnly) assert.equal(action, undefined);
  else { controller.abort(); await action.onClick(); }
  await advance(30000);
  assert.equal(calls.length, 2);
});

for (const saveRace of ['conflict', 'editing']) test(
  saveRace === 'editing' ? '409 合并重试期间继续编辑，旧回执不会确认新草稿' : '成片先落库触发 409，保存合并后不会再自动 PATCH',
  async t => {
    const { scope, calls, advance, writes } = await fixture(t, { saveRace, completed: true });
    await act(async () => { assert.equal(await scope.persist(), true); });
    const patches = () => calls.filter(call => call.method === 'PATCH').map(call => call.body);
    assert.deepEqual(patches().map(p => p.baseRevision), [8, 9]);
    assert.deepEqual(patches()[1].document.records.map(r => r.id), ['video']);
    assert.equal(scope.history.nodes[0].data.nodeResults.currentResultId, 'r');
    await advance(1000);
    assert.equal(scope.acknowledgeSaveRef.current.dirty(), false);
    if (saveRace === 'editing') {
      assert.deepEqual(writes.map(d => d.records.map(r => r.id)), [['video', 'late']]);
      assert.deepEqual(patches().map(p => p.baseRevision), [8, 9, 10]);
    } else {
      assert.deepEqual(writes, []);
      assert.equal(patches().length, 2);
    }
  },
);

test('保存排在刷新之后，确认队列实际重取的本地快照', async t => {
  const { scope, calls, advance, writes } = await fixture(t, { saveRace: 'queued', completed: true });
  const session = scope.saveSessionRef.current.session;
  const feedback = scope.acknowledgeSaveRef.current;
  const { local } = scope.syncRef.current;
  await act(async () => {
    feedback.start();
    const refresh = session.refresh(canvasId, local, finished);
    const saving = session.save(canvasId, 8, local());
    await refresh;
    const result = await saving;
    feedback.acknowledge(result.savedKey);
  });
  await advance(1000);
  const patches = calls.filter(call => call.method === 'PATCH');
  assert.deepEqual(patches.map(call => call.body.baseRevision), [9]);
  assert.deepEqual(patches[0].body.document.records.map(r => r.id), ['video']);
  assert.equal(feedback.dirty(), false);
  assert.deepEqual(writes, []);
});

const installUpload = section('const uploadFiles = useCallback(', '  useEffect(() => { uploadFilesRef', 'return uploadFiles;');
const installImport = section('const importAssets = useCallback(', '  useEffect(() => { importAssetsRef', 'return importAssets;');
const installOpen = section('const ensureClipAssets = async', '  const privateList =', 'return openClip;');

function linked(type) {
  const source = createCanvasNode(type, undefined, 'source');
  source.data.asset = { asset_id: crypto.randomUUID(), asset_type: type, url: '/old', duration_ms: 5000, width: 640, height: 480 };
  return clipProject.linkClip([source, createCanvasNode('clip', undefined, 'cut')], { source: 'source', target: 'cut' });
}

async function uploadFixture(t, type, duration, replace = true) {
  const { scope, toast } = await fixture(t, { saveRace: true });
  await act(async () => scope.setNodes(replace ? linked(type) : [createCanvasNode(type, undefined, 'source')]));
  const before = scope.history.getSnapshot();
  const probes = [], uploads = [], saves = [], errors = [];
  const file = new File(['media'], type === 'audio' ? 'audio.wav' : 'video.webm', { type: type === 'audio' ? 'audio/wav' : 'video/webm' });
  document.createElement = kind => ({
    duration, videoWidth: 320, videoHeight: 240, removeAttribute() {}, load() {},
    set src(url) { probes.push([kind, url]); queueMicrotask(() => this.onloadedmetadata()); },
  });
  const { uploadCanvasAsset } = await server.ssrLoadModule('/src/api/canvasAssets.js');
  const id = crypto.randomUUID();
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    uploads.push([options.method, url]);
    if (url === '/api/v1/assets/uploads') return Response.json({ assetId: id, uploadUrl: '/put', uploadHeaders: {} });
    if (url === '/put' && options.body === file) return new Response();
    assert.equal(url, '/api/v1/assets/' + id + '/complete');
    return Response.json({ assetId: id, status: 'ready', contentType: file.type, originalUrl: '/new' });
  });
  const env = {
    ...scope, ...await import('../src/components/canvas/CanvasAssets.js'),
    ...await import('../src/components/canvas/CanvasAssetReplace.js'),
    ...await import('../src/components/canvas/CanvasMediaSize.js'),
    ...await import('../src/components/canvas/CanvasLocalMedia.js'),
    uploadCanvasAsset, useCallback: fn => fn, example: false, edit: assert.fail, addNode: assert.fail,
    cancelPendingClicks() {}, flowInstance: null, canvas: {}, canvasContainerRef: { current: { getBoundingClientRect: () => ({}) } },
    reportSaveError: e => errors.push(e.message),
    persistCanvas: async () => {
      const nodes = scope.history.getCurrentNodes();
      if (clipProject.hasPendingClipReplacement(nodes)) throw new Error('仍在探测');
      saves.push(serializeCanvasDocument(nodes));
    },
  };
  env.importAssets = installImport(env);
  env.importAssetsRef = { current: env.importAssets };
  const upload = installUpload(env);
  const run = () => act(async () => {
    await upload([file], { nodeId: 'source', nodeType: type, ...(replace && { purpose: 'replace' }) });
  });
  return { run, uploads, probes, saves, errors, before, id, toast, scope };
}

for (const type of ['video', 'audio']) {
  test(type + ' 剪辑换版在暂存与上传前拒绝无总时长文件，保留完整历史并释放预览', async t => {
    const { run, uploads, probes, before, scope, toast, saves } = await uploadFixture(t, type, Infinity);
    const revoked = t.mock.method(URL, 'revokeObjectURL');
    await run();
    assert.deepEqual(uploads, []);
    assert.equal(scope.history.getSnapshot(), before);
    assert.deepEqual(saves, []);
    assert.equal(probes.length, 1);
    assert.ok(revoked.mock.calls.some(c => c.arguments[0] === probes[0][1]));
    assert.match(toast().message, /缺少有效总时长/);
  });

  for (const replace of [false, true]) {
    test(type + (replace ? ' 换版' : ' 首传') + ' 在上传边界一次读取本地元数据，首份保存窗口已就绪', async t => {
      const { run, uploads, probes, scope, saves, errors, id } = await uploadFixture(t, type, 2.375, replace);
      await run();
      assert.deepEqual(uploads.map(([method]) => method), ['POST', 'PUT', 'POST']);
      assert.deepEqual(probes.map(([kind, url]) => [kind, url.startsWith('blob:')]), [[type, true]]);
      const [source, cut] = scope.history.nodes;
      assert.equal(source.data.asset.duration_ms, 2375);
      if (type === 'video') assert.deepEqual([source.data.asset.width, source.data.asset.height], [320, 240]);
      assert.deepEqual(clipProject.missingClipMetadata(scope.history.nodes), []);
      assert.deepEqual(errors, []);
      assert.equal(saves.length, 1);
      if (replace) {
        assert.equal(cut.data.clip.sources[0].key, id);
        assert.equal(saves[0].records[1].props.clip.segments[0].duration, 2.375);
      }
    });
  }
}

test('资产库视频换版等待探测再自动保存，已经失败的版本不能覆盖原剪辑', async t => {
  const errors = [];
  const { scope, calls, writes, advance, toast } = await fixture(t, { saveRace: true, onSaveError: e => errors.push(e.message) });
  scope.canvasRevision = 9;
  await act(async () => scope.setNodes(linked('video')));
  const update = asset => act(async () => scope.setNodes(nodes => nodes.map(n => n.type === 'video'
    ? { ...n, data: { ...n.data, asset } } : n), { record: false, origin: 'system' }));
  const asset = { asset_id: crypto.randomUUID(), asset_type: 'video', url: '/library' };
  await update(asset);
  await advance(2000);
  assert.deepEqual(writes, []);
  assert.deepEqual(errors, []);
  assert.deepEqual(calls, []);
  await update({ ...asset, clipMetadataError: { key: asset.asset_id, url: asset.url } });
  await assert.rejects(scope.persist(), /缺少有效总时长/);
  const open = installOpen({ ...scope, example: false, nodes: scope.history.nodes, setClipSession: assert.fail });
  await open('cut');
  assert.match(toast().message, /缺少有效总时长/);
  await advance(1100);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /缺少有效总时长/);
  assert.deepEqual(calls, []);
  await update({ ...asset, url: '/renewed', duration_ms: 1250, width: 640, height: 480 });
  await advance(1100);
  assert.equal(errors.length, 1);
  assert.equal(writes.length, 1);
  const patches = calls.filter(c => c.method === 'PATCH');
  assert.equal(patches.length, 1);
  const { sources, segments } = patches[0].body.document.records[1].props.clip;
  assert.equal(sources[0].key, asset.asset_id);
  assert.equal(segments[0].duration, 1.25);
});

test('保存等待恢复时发生换版，不向后端发送新资产与旧片段混合的文档', async t => {
  const { scope, calls } = await fixture(t, { saveRace: true });
  await act(async () => scope.setNodes(linked('audio')));
  await act(async () => {
    const saving = scope.persist();
    scope.setNodes(([source, cut]) => [{ ...source, data: { ...source.data,
      asset: { asset_id: crypto.randomUUID(), asset_type: 'audio', url: '/new' } } }, cut]);
    assert.equal(await saving, false);
  });
  assert.deepEqual(calls, []);
});

test('两次保存排队后重取草稿时也检查换版，探测完成才允许下一次 PATCH', async t => {
  const next = { asset_id: crypto.randomUUID(), asset_type: 'audio', url: '/new' };
  const errors = [];
  let first = true;
  const { scope, calls, advance } = await fixture(t, {
    saveRace({ setNodes }) {
      if (!first) return;
      first = false;
      setNodes(([source, cut]) => [{ ...source, data: { ...source.data, asset: next } }, cut]);
    },
    onSaveError: e => errors.push(e.message),
  });
  scope.canvasRevision = 9;
  await act(async () => scope.setNodes(linked('audio')));
  const patches = () => calls.filter(c => c.method === 'PATCH').map(c => c.body.document.records);
  await act(async () => {
    const results = await Promise.all([scope.persist(), scope.persist()]);
    assert.deepEqual(results, [true, false]);
  });
  await advance(2000);
  assert.equal(patches().length, 1);
  assert.equal(scope.acknowledgeSaveRef.current.dirty(), true);
  assert.equal(scope.autosave.status, 'pending');
  await act(async () => scope.setNodes(([source, cut]) => [
    { ...source, data: { ...source.data, asset: { ...next, duration_ms: 2300 } } }, cut,
  ], { record: false, origin: 'system' }));
  await advance(1100);
  assert.deepEqual(errors, []);
  assert.equal(patches().length, 2);
  for (const [source, cut] of patches()) assert.equal(source.props.assetId, cut.props.clip.sources[0].key);
  assert.equal(patches()[1][0].props.assetId, next.asset_id);
  assert.equal(scope.acknowledgeSaveRef.current.dirty(), false);
});

test('PATCH 返回真实 409 时即使上游开始换版，也要把冲突交给自动保存错误入口', async t => {
  const errors = [];
  const { scope, calls, advance } = await fixture(t, {
    completed: true,
    saveRace({ setNodes }) {
      setNodes(([source, cut]) => [{ ...source, data: { ...source.data,
        asset: { asset_id: crypto.randomUUID(), asset_type: 'audio', url: '/later' } } }, cut]);
    },
    onSaveError: error => errors.push(error.status),
  });
  await act(async () => scope.setNodes(linked('audio')));
  await advance(1100);
  assert.deepEqual(errors, [409]);
  assert.equal(calls.filter(c => c.method === 'PATCH').length, 1);
});

for (const status of [403, undefined]) test((status ? '鉴权失败' : '断网') + '时保留剪辑草稿并报告真实保存错误', async t => {
  const errors = [];
  const { scope, calls, advance } = await fixture(t, {
    saveRace() {
      if (status) return Response.json({ error: { code: 'FORBIDDEN', message: '无权保存' } }, { status });
      throw new TypeError('网络中断');
    },
    onSaveError: error => errors.push(error),
  });
  await act(async () => scope.setNodes(linked('audio')));
  await advance(1100);
  assert.equal(calls.filter(c => c.method === 'PATCH').length, 1);
  assert.equal(errors.length, 1);
  assert.equal(errors[0].status, status);
  assert.equal(scope.autosave.status, 'error');
  assert.equal(scope.acknowledgeSaveRef.current.dirty(), true);
});
