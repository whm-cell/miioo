import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, test } from 'node:test';
import { createTestViteServer } from './lib/create-test-vite-server.mjs';
import { copyCanvasNodes, pasteCanvasNodes } from '../src/components/canvas/CanvasNodeActions.js';
import { commitCanvasNodeOutput } from '../src/components/canvas/CanvasResultMutations.js';
import { createCanvasHistory } from '../src/components/canvas/CanvasHistory.js';
import { createCanvasSaveSession } from '../src/components/canvas/CanvasSaveSession.js';
import { serializeCanvasDocument, getCanvasUnavailableAssetIds } from '../src/components/canvas/CanvasDocument.js';
import { clipReplacementState } from '../src/components/canvas/ClipProject.js';
import { createCanvasAutosave, hasIncompleteCanvasAsset, awaitingCanvasSubmission } from '../src/components/canvas/CanvasAutosave.js';
import { syncCanvasTextEdits } from '../src/components/canvas/CanvasTextEdits.js';
import { pendingMediaResults, syncMediaResults } from '../src/components/canvas/CanvasUploadHistory.js';
import { resolveCanvasDocumentAssets } from '../src/components/canvas/CanvasAssetResolver.js';
import { mergeCanvasResolvedAssetViews } from '../src/components/canvas/CanvasOperationGuards.js';

const vite = await createTestViteServer({ server: { middlewareMode: true, hmr: false, ws: false, watch: null }, appType: 'custom' });
globalThis.window = Object.assign(new EventTarget(), { location: new URL('http://localhost') });
after(async () => {
  await vite.close();
  delete globalThis.window;
});
const api = await vite.ssrLoadModule('/src/api/canvas.js');
const { getAuthSessionGeneration } = await vite.ssrLoadModule('/src/api/request.js');
const { projectRemoteOutputs } = await vite.ssrLoadModule('/src/components/canvas/CanvasOutputRecovery.js');
const page = await readFile(new URL('../src/pages/CanvasPage.jsx', import.meta.url), 'utf8');
function section(scope, start, end, result = '') {
  const from = page.indexOf(start);
  const to = page.indexOf(end, from);
  assert.ok(from > 0 && to > from);
  return new Function(...Object.keys(scope), page.slice(from, to) + result)(...Object.values(scope));
}

function paste(type) {
  let node = { id: 'source', type, selected: true, position: { x: 0, y: 0 },
    data: { label: '素材', prompt: '再见', modelRef: 'model' } };
  for (const i of [1, 2]) {
    const assetId = crypto.randomUUID();
    node = commitCanvasNodeOutput(node, {
      id: 'batch-' + i, source: 'generation', requestedCount: 1, submittedAt: i, completedAt: i,
      results: [{ id: 'result-' + i, index: 0, type, assetId, ...(type === 'audio' && { transcript: '来源台词' }) }],
    }, { [assetId]: { asset_id: assetId, asset_type: type, source: 'ai-generated', url: '/signed/A' } });
  }
  const [copy] = pasteCanvasNodes([], copyCanvasNodes([node]), { x: 5, y: 10 });
  const assetId = node.data.asset.asset_id;
  assert.equal(copy.data.pendingMediaCopy, true);
  assert.deepEqual(copy.data.asset, { asset_id: assetId, asset_type: type, source: 'ai-generated' });
  assert.equal(copy.data.nodeResults, undefined);
  assert.equal(copy.data.transcript, undefined);
  assert.equal(copy.data.modelRef, 'model');
  assert.equal(copy.data.prompt, '再见');
  assert.deepEqual(pendingMediaResults(copy), [{ assetId }]);
  assert.equal(node.data.nodeResults.batches.length, 2);
  return copy;
}

// 运行页面的预览 effect 和保存回调，使用真实历史、串行保存、结果投影和请求适配，只替换 HTTP 传输。
function fixture(t, type, failure) {
  const copy = paste(type);
  const assetId = copy.data.asset.asset_id;
  const calls = [];
  const history = createCanvasHistory([]);
  history.setNodes([copy]);
  t.after(() => history.dispose());
  const getCurrentNodes = () => history.getSnapshot().nodes;
  const editor = { token: crypto.randomUUID(), current: () => scope.editor === editor };
  const session = createCanvasSaveSession((id, body, active) => api.apiUpdateCanvasDocument(id, { ...body, editor: active }),
    undefined, { editor: () => scope.editor });
  const feedback = { fail: t.mock.fn(), acknowledge: t.mock.fn() };
  const scope = { ...api, editor, canvasId: 'B', loadedCanvasId: 'B', canvasRevision: 0, error: '',
    saveSessionRef: { current: { canvasId: 'B', session } }, acknowledgeSaveRef: { current: feedback },
    history: { ...history, getCurrentNodes }, getCurrentNodes, setNodes: history.setNodes, useCallback: fn => fn,
    referenceGraph: { edges: [] }, viewport: undefined, getAuthSessionGeneration, serializeCanvasDocument,
    syncCanvasTextEdits, canvasTextApi: {}, clipReplacementState, hasIncompleteCanvasAsset, awaitingCanvasSubmission,
    pendingMediaResults, syncMediaResults, projectRemoteOutputs, getCanvasUnavailableAssetIds,
    restorePreviewRef: { current: new Map() }, resolveCanvasDocumentAssets, mergeCanvasResolvedAssetViews,
    normalizeImageUrl: url => url, showGlobalToast: assert.fail, setCanvasRevision: () => {} };
  let version = 0;
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    const path = new URL(url, 'http://localhost').pathname;
    const body = opts.body && JSON.parse(opts.body);
    calls.push(opts.method + ' ' + path);
    if (path === '/api/v1/canvases/B') {
      assert.equal(opts.method, 'PATCH');
      if (body.document.records.length === 0 && failure?.startsWith('undo-')) {
        assert.equal(body.baseRevision, 1);
        return Response.json({ id: 'B', projectId: 'project', revision: 2 });
      }
      const [{ props }] = body.document.records;
      assert.equal(props.assetId, assetId);
      assert.equal(props.prompt, '再见');
      for (const field of ['pendingMediaCopy', 'nodeResults', 'transcript']) assert.ok(!(field in props));
      if (failure === 'undo-patch') history.undo();
      if (failure === 'offline' && calls.length === 1) throw new TypeError('Disconnected');
      if (failure === 'patch') return Response.json({ error: { code: 'ASSET_NOT_FOUND' } }, { status: 404 });
      if (failure === 'changed') history.setNodes(([node]) => [{ ...node, data: { ...node.data, asset: { asset_id: crypto.randomUUID() } } }]);
      if (failure === 'late') history.setNodes(nodes => [...nodes, paste(type)]);
      return Response.json({ id: 'B', projectId: 'project', revision: body.baseRevision + 1 });
    }
    if (path === '/api/v1/assets/resolve') {
      assert.deepEqual(body, { canvasId: 'B', assetIds: [assetId] });
      return Response.json({ assets: [{ available: true, assetId, mediaType: type, originalUrl: '/signed/B' }] });
    }
    assert.equal(path, '/api/v1/canvases/B/nodes/' + copy.id + '/results');
    if (failure === 'undo-read' && opts.method === 'GET' && !version) history.undo();
    if (opts.method === 'POST') {
      if (failure === 'undo-append') history.undo();
      assert.deepEqual(body, { requestId: body.requestId, assetId, expectedOutputVersion: 0 });
      if (failure === 'append') return Response.json({ error: { code: 'ASSET_NOT_FOUND' } }, { status: 404 });
      version++;
      return Response.json({ nodeId: copy.id, outputVersion: version }, { status: 201 });
    }
    return Response.json({ nodeId: copy.id, outputVersion: version, currentResultId: version ? 'remote' : null,
      batches: version ? [{ batchId: 'batch', createdAt: new Date().toISOString(),
        outputs: [{ resultId: 'remote', index: 0, assetId, ...(type === 'audio' && { transcript: '你好' }) }] }] : [] });
  });
  scope.resolvePreviewAssets = section(scope, 'const resolvePreviewAssets = useCallback(', '  useEffect(() => {', 'return resolvePreviewAssets;');
  const preview = () => section({ ...scope, nodes: getCurrentNodes(), useEffect: fn => fn() },
    'useEffect(() => {\n    if (loadedCanvasId !== canvasId) return;\n    const present =', '  const [resultMediaRevisions');
  const save = () => section(scope, 'const persistCanvas = useCallback(', '  useLayoutEffect(() => {\n    const activeOwner', 'return persistCanvas;')();
  return { preview, save, calls, copy, feedback, getCurrentNodes, scope };
}

test('粘贴后 PATCH 断网，重获租约不能只确认文档，未继续编辑也会补齐结果与预览', async t => {
  const f = fixture(t, 'audio', 'offline');
  const states = [];
  let scheduled;
  const autosave = createCanvasAutosave({ onState: s => states.push(s),
    schedule: fn => { scheduled = fn; return 1; }, cancel: () => { scheduled = undefined; } });
  t.after(() => autosave.dispose());
  f.scope.acknowledgeSaveRef.current = autosave;
  const key = () => JSON.stringify(serializeCanvasDocument(f.getCurrentNodes(), [], undefined));
  autosave.update(JSON.stringify(serializeCanvasDocument([], [], undefined)), true, f.save);
  autosave.update(key(), true, f.save);
  await assert.rejects(autosave.flush(), /Disconnected/);
  assert.equal(autosave.dirty(), true);
  assert.equal(f.getCurrentNodes()[0].data.pendingMediaCopy, true);
  autosave.update(key(), false, f.save);
  f.scope.editor = { token: crypto.randomUUID(), current: () => true };
  const reconcile = section({ ...f.scope, setReconciledEditor() {} },
    'const owner = saveSessionRef.current;\n    let cancelled = false;\n    const current = () => !cancelled && editor.current()',
    '    void reconcile().catch', 'return reconcile;');
  await reconcile();
  autosave.update(key(), true, f.save);
  assert.equal(autosave.dirty(), true);
  assert.ok(!states.includes('success'));
  assert.equal(typeof scheduled, 'function');
  scheduled();
  await new Promise(resolve => setImmediate(resolve));
  const [{ data }] = f.getCurrentNodes();
  assert.equal(f.calls.filter(path => path.startsWith('POST') && path.endsWith('/results')).length, 1);
  assert.equal(data.nodeResults.batches[0].results[0].transcript, '你好');
  assert.equal(data.pendingMediaCopy, undefined);
  assert.equal(data.asset.url, '/signed/B');
  assert.equal(autosave.dirty(), false);
});

for (const step of ['patch', 'read', 'append']) test(step + ' 在途撤销粘贴后继续保存空画布，不复活节点', async t => {
  const f = fixture(t, 'audio', 'undo-' + step);
  const saver = createCanvasAutosave({});
  t.after(() => saver.dispose());
  f.scope.acknowledgeSaveRef.current = saver;
  const update = () => saver.update(JSON.stringify(serializeCanvasDocument(f.getCurrentNodes(), [])), true, f.save);
  saver.update(JSON.stringify(serializeCanvasDocument([], [])), true, f.save);
  update();
  t.after(f.scope.history.subscribe(update));
  assert.equal(await saver.flush(), true);
  assert.deepEqual(f.getCurrentNodes(), []);
  assert.equal(saver.dirty(), true);
  update();
  assert.equal(await saver.flush(), true);
  assert.equal(saver.dirty(), false);
  assert.equal(f.calls.filter(path => path.startsWith('PATCH')).length, 2);
  assert.equal(f.calls.filter(path => path.startsWith('POST') && path.endsWith('/results')).length, step === 'append' ? 1 : 0);
  assert.equal(f.calls.some(path => path.endsWith('/resolve')), false);
});

for (const type of ['image', 'video', 'audio']) test(type + ' 副本先持有再登记一次，确认后按 B 签发预览', async t => {
  const f = fixture(t, type);
  f.preview();
  assert.deepEqual(f.calls, []);
  assert.equal(await f.save(), true);
  await new Promise(resolve => setImmediate(resolve));
  f.preview();
  const result = '/api/v1/canvases/B/nodes/' + f.copy.id + '/results';
  assert.deepEqual(f.calls, ['PATCH /api/v1/canvases/B', 'GET ' + result, 'POST ' + result, 'GET ' + result, 'POST /api/v1/assets/resolve']);
  const [{ data }] = f.getCurrentNodes();
  assert.equal(data.pendingMediaCopy, undefined);
  assert.equal(data.asset.url, '/signed/B');
  assert.equal(data.nodeResults.batches.length, 1);
  assert.equal(data.nodeResults.batches[0].results[0].transcript, type === 'audio' ? '你好' : undefined);
  assert.equal(data.prompt, '再见');
  assert.equal(f.feedback.acknowledge.mock.callCount(), 1);
});

for (const failure of ['patch', 'append', 'changed']) test(failure + ' 失败保留当前素材，不解析也不确认保存', async t => {
  const f = fixture(t, 'audio', failure);
  await assert.rejects(f.save(), failure === 'changed' ? /节点内容已变化/ : { code: 'ASSET_NOT_FOUND' });
  const [{ data }] = f.getCurrentNodes();
  assert.equal(data.pendingMediaCopy, true);
  if (failure === 'changed') assert.notEqual(data.asset.asset_id, f.copy.data.asset.asset_id);
  else assert.equal(data.asset.asset_id, f.copy.data.asset.asset_id);
  assert.equal(f.feedback.fail.mock.callCount(), 1);
  assert.equal(f.feedback.acknowledge.mock.callCount(), 0);
  assert.equal(f.calls.some(path => path.includes('resolve')), false);
});

test('PATCH 在途才粘贴的节点留给下一次保存', async t => {
  const f = fixture(t, 'video', 'late');
  assert.equal(await f.save(), true);
  assert.equal(f.getCurrentNodes()[1].data.pendingMediaCopy, true);
  assert.equal(f.calls.filter(call => call.startsWith('POST') && call.endsWith('/results')).length, 1);
});

test('解析视图只透传非空台词', async t => {
  const ids = [crypto.randomUUID(), crypto.randomUUID()];
  t.mock.method(globalThis, 'fetch', async () => Response.json({ assets: ids.map((assetId, i) =>
    ({ assetId, available: true, originalUrl: '/a', mediaType: 'audio', transcript: i ? '  ' : ' 你好 ' })) }));
  const { items } = await api.apiResolveCanvasAssetViews('B', ids);
  assert.equal(items[0].transcript, '你好');
  assert.ok(!('transcript' in items[1]));
});

test('登记响应丢失后重读已选结果，不重复追加', async () => {
  const node = paste('audio');
  let stored = { outputVersion: 0, batches: [] };
  let posts = 0;
  const save = () => syncMediaResults(node, async () => stored, async assetId => {
    posts++;
    stored = { outputVersion: 1, currentResultId: 'new', batches: [{ outputs: [{ resultId: 'new', assetId, transcript: '你好' }] }] };
    throw new Error('网络断开');
  }, () => true);
  await assert.rejects(save(), /网络断开/);
  assert.equal((await save()).batches[0].outputs[0].transcript, '你好');
  assert.equal(posts, 1);
});
