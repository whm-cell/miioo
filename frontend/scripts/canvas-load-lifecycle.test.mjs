import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createCanvasHistory } from '../src/components/canvas/CanvasHistory.js';
import { mergeResolvedCanvasNodes, resolveCanvasDocumentAssets } from '../src/components/canvas/CanvasAssetResolver.js';
import { createCanvasAutosave } from '../src/components/canvas/CanvasAutosave.js';
import { createCanvasSaveSession } from '../src/components/canvas/CanvasSaveSession.js';
import { readCanvasDocument, serializeCanvasDocument } from '../src/components/canvas/CanvasDocument.js';

const source = readFileSync(new URL('../src/pages/CanvasPage.jsx', import.meta.url), 'utf8');
const match = source.match(/useEffect\(\(\) => \{\n    let cancelled = false;([\s\S]*?)\n  \}, \[([^\]]+)\]\);/);
assert.ok(match, '画布初始化副作用应存在');
const dependencies = match[2].split(',').map((value) => value.trim());
const names = ['canvasId', 'apiGetCanvasDocument', 'apiGetCurrentUser', 'setError', 'setCanvas',
  'readCanvasDocument', 'setNodes', 'setViewport', 'setViewportZoom', 'setCurrentUser',
  'setLoadedCanvasId', 'resolveAssets', 'resolveCanvasDocumentAssets', 'mergeResolvedCanvasNodes'];
const runEffect = new Function(...names, `
  const saveSessionRef = { current: null };
  const acknowledgeSaveRef = { current: null };
  const createCanvasSaveSession = () => ({ initialize() {} });
  const apiUpdateCanvasDocument = () => {};
  const getAuthSessionGeneration = () => 1;
  const restoreCanvasNodeStates = (nodes) => nodes;
  const fitCanvasGroups = (nodes) => nodes;
  const serializeCanvasDocument = () => ({});
  const apiGetCanvasProject = async (id) => ({ id, name: '正式项目' });
  const showGlobalToast = () => {};
  const setProject = () => {};
  let cancelled = false;${match[1]}`);
const flush = () => new Promise((resolve) => setImmediate(resolve));
const noOp = () => {};
const graph = (nodes = []) => ({ nodes, viewport: { x: 0, y: 0, zoom: 1 } });

function load({ getDocument, nodes, setNodes = noOp, write = noOp, loaded = write, resolve }) {
  return runEffect('canvas-a', getDocument, async () => ({}), write, write, () => graph(nodes), setNodes,
    write, write, write, loaded, resolve, resolveCanvasDocumentAssets, mergeResolvedCanvasNodes);
}

test('初始化依赖稳定方法，节点更新及普通重渲染不会重复读取文档', async () => {
  assert.deepEqual(dependencies, ['canvasId', 'setNodes']);
  const history = createCanvasHistory();
  let requests = 0;
  let previous;
  let cleanup;
  const render = () => {
    const scope = { canvasId: 'canvas-a', ...history.getSnapshot(), ...history };
    const next = dependencies.map((name) => scope[name]);
    if (previous && next.every((value, index) => Object.is(value, previous[index]))) return;
    cleanup?.();
    previous = next;
    cleanup = load({ getDocument: async () => { requests++; return {}; }, setNodes: history.setNodes });
  };
  const unsubscribe = history.subscribe(render);
  render();
  await flush();
  for (let index = 0; index < 10; index++) {
    history.setNodes([{ id: 'node', data: { content: String(index) } }]);
    render();
  }
  await flush();
  assert.equal(requests, 1);
  assert.equal(history.getSnapshot().nodes[0].data.content, '9');
  cleanup();
  unsubscribe();
  history.dispose();
});

test('卸载后到达的文档响应不回写页面或节点', async () => {
  let resolve;
  let writes = 0;
  const write = () => { writes++; };
  const cleanup = load({ getDocument: () => new Promise((done) => { resolve = done; }), setNodes: write, write });
  cleanup();
  resolve({});
  await flush();
  assert.equal(writes, 0);
});

test('初始签名迟到时按身份回填预览，保留期间的拖动、结果草稿、新增和删除', async () => {
  const assetId = '00000000-0000-4000-8000-000000000001';
  const data = { label: '图片', documentMedia: { assetId }, asset: { asset_id: assetId } };
  const original = { id: 'image', type: 'image', position: { x: 0, y: 0 }, data };
  const removed = { ...original, id: 'removed' };
  let done;
  let current;
  let ready = false;
  const writes = [];
  const session = createCanvasSaveSession(async (_, request) => { writes.push(request); return { revision: 1 }; });
  session.initialize(0, serializeCanvasDocument([original, removed]));
  const autosave = createCanvasAutosave({ schedule: () => 0, cancel: () => {} });
  const updateSave = () => {
    if (!ready) return;
    const document = serializeCanvasDocument(current);
    const key = JSON.stringify([document, current.flatMap((node) => node.data.canvasPendingResult?.map((intent) => intent.requestId) ?? [])]);
    autosave.update(key, true, async () => { await session.save('canvas-a', 0, document); autosave.acknowledge(key); });
  };
  const cleanup = load({ getDocument: async () => ({ revision: 0 }), nodes: [original, removed],
    setNodes: (update) => { current = typeof update === 'function' ? update(current) : update; updateSave(); },
    loaded: () => { ready = true; updateSave(); },
    resolve: () => new Promise((resolve) => { done = resolve; }) });
  await flush();
  assert.equal(ready, true, '媒体返回前以服务端初始布局启用保存');
  const pending = [{ requestId: 'local', text: '刚编辑的文本' }];
  const added = { id: 'added', type: 'text', position: { x: 10, y: 10 }, data: { label: '新节点' } };
  current = [{ ...current[0], position: { x: 320, y: 80 }, data: { ...current[0].data, canvasPendingResult: pending } }, added];
  updateSave();
  assert.equal(autosave.dirty(), true);
  done({ assets: [{ assetId, available: true, originalUrl: 'https://signed.example/image' }], materials: [] });
  await flush();
  assert.deepEqual(current.map((node) => node.id), ['image', 'added']);
  assert.deepEqual(current[0].position, { x: 320, y: 80 });
  assert.equal(current[0].data.canvasPendingResult, pending);
  assert.equal(current[0].data.resultAssetViews[assetId].url, 'https://signed.example/image');
  assert.equal(current[1], added);
  assert.equal(autosave.dirty(), true);
  await autosave.flush();
  assert.equal(writes.length, 1);
  assert.equal(writes[0].baseRevision, 0);
  assert.equal(autosave.dirty(), false);
  assert.doesNotMatch(JSON.stringify(writes[0]), /signed\.example|canvasPendingResult/);
  const reopened = readCanvasDocument(writes[0].document).nodes;
  assert.deepEqual(reopened.map(({ id, position }) => [id, position]), [['image', { x: 320, y: 80 }], ['added', { x: 10, y: 10 }]]);
  cleanup();
  autosave.dispose();
});
