import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, test } from 'node:test';
import { act, createElement, useCallback } from 'react';
import { createRoot } from 'react-dom/client';
import { createTestViteServer } from './lib/create-test-vite-server.mjs';
import { awaitingCanvasSubmission } from '../src/components/canvas/CanvasAutosave.js';
import { hasPendingClipReplacement } from '../src/components/canvas/ClipProject.js';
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

async function fixture(t, { paused, readOnly, completed, draft, saveRace } = {}) {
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
    useCallback, canvasTextApi, getAuthSessionGeneration, syncCanvasTextEdits, hasPendingClipReplacement,
    awaitingCanvasSubmission, pendingMediaResults, getCanvasUnavailableAssetIds,
    loadedCanvasId: canvasId, error: '', canvasRevision: 8, setCanvasRevision: revision => { scope.canvasRevision = revision; },
  };
  const writes = [];
  function Probe() {
    const history = useCanvasHistory(() => {}, false);
    scope.history = history;
    scope.setNodes = history.setNodes;
    scope.persist = installSave(scope);
    useCanvasAutosave({ enabled: !readOnly, canvasId, nodes: history.nodes, viewport: scope.viewport,
      edges: scope.referenceGraph.edges, acknowledgeRef: acknowledgeSaveRef,
      persist: async () => { writes.push(syncRef.current.local()); return scope.persist(); } });
    return null;
  }
  await act(async () => root.render(createElement(Probe)));
  installSync(scope);
  owner.session = createCanvasSaveSession((id, body) => canvas.apiUpdateCanvasDocument(id, { ...body, editor }), undefined, {
    current: isCurrent, read: canvas.apiGetCanvasDocument, project: canvas.canvasDocumentForSave,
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
