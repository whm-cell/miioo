import assert from 'node:assert/strict';
import { resolveObjectURL } from 'node:buffer';
import test from 'node:test';
import { createElement, Fragment } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { hookFixture } from './lib/workbench-hook-harness.mjs';
import { createCanvasNode } from '../src/components/canvas/canvasNodeUtils.js';
import { createCanvasHistory } from '../src/components/canvas/CanvasHistory.js';
import { createCanvasAutosave } from '../src/components/canvas/CanvasAutosave.js';
import { guardCanvasNodeUpdate, guardCanvasSystemUpdate } from '../src/components/canvas/CanvasOperationGuards.js';
import { createCanvasSaveSession } from '../src/components/canvas/CanvasSaveSession.js';
import { hasCanvasLocalUploadDraft } from '../src/components/canvas/CanvasAssets.js';
import { getCanvasFailureReason } from '../src/components/canvas/CanvasFailureFeedback.js';
import { setCanvasSelection } from '../src/components/canvas/CanvasGroups.js';
import { readCanvasDocument, serializeCanvasDocument } from '../src/components/canvas/CanvasDocument.js';
import { applyCanvasNodeState, restoreCanvasNodeStates } from '../src/components/canvas/CanvasServerResults.js';
import { mergeResolvedCanvasNodes, resolveCanvasDocumentAssets } from '../src/components/canvas/CanvasAssetResolver.js';
import { CANVAS_FILE_LIMIT, parseCanvasFile } from '../src/components/canvas/CanvasFile.js';
import * as importOperations from '../src/components/canvas/CanvasFileImport.js';

const uuid = (n) => `81000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const media = (contentType = 'image/png') => ({ contentType, bytesBase64: 'AAEC' });
const node = (type, id, data) => {
  const item = createCanvasNode(type, { x: 8, y: 40 }, id);
  Object.assign(item.data, { label: id }, data);
  return item;
};
const output = (nodeId, value) => ({ nodeId, current: [0, 0], batches: [{ outputs: [{ index: 0, ...value }] }] });
const portable = (nodes) => ({ format: 'miioo-canvas', version: 2, document: serializeCanvasDocument(nodes),
  inputs: [], results: [], media: {} });
function pictures(...keys) {
  const file = portable(keys.map((key) => node('image', key)));
  for (const key of keys) {
    file.media[key] = media();
    file.inputs.push({ nodeId: key, path: [], mediaKey: key });
  }
  return file;
}

const longText = '春天里的第一场雨。\n'.repeat(4800);
function project() {
  const texts = Array.from({ length: 6 }, (_, i) => node('text', 't' + i));
  const images = Array.from({ length: 9 }, (_, i) => node('image', 'i' + i, {
    textSourceIds: ['t' + (i % 6), 't' + ((i + 1) % 6)],
  }));
  const video = node('video', 'movie', { videoSourceIds: ['i0', 'i1', 'i2'], poster: {} });
  const groups = Array.from({ length: 8 }, (_, i) => ({
    id: 'g' + i, type: 'canvasGroup', position: { x: i * 550, y: 0 }, style: { width: 540, height: 360 }, data: { label: '组' + i },
  }));
  const children = [...texts, ...images, video].map((item, i) => ({
    ...item, parentId: groups[Math.floor(i / 2)].id, position: { x: 20 + (i % 2) * 260, y: 50 },
  }));
  const file = portable([...groups, ...children, node('image', 'cover')]);
  file.results = [
    ...texts.map(({ id }, i) => output(id, { text: i ? '第' + i + '幕' : longText })),
    ...images.map(({ id }) => output(id, { mediaKey: id })),
    output('movie', { mediaKey: 'movie' }),
  ];
  file.inputs = [{ nodeId: 'cover', path: [], mediaKey: 'cover' }, { nodeId: 'movie', path: ['poster'], mediaKey: 'i0' }];
  for (const item of images) file.media[item.id] = media();
  file.media.movie = media('video/mp4');
  file.media.cover = media();
  return file;
}

// 真实历史保护、保存队列、结果投影及签名合并，只替换网络边界。
async function canvas(t, { initial = [], upload, post, patch, flowInstance } = {}) {
  const auth = new AbortController();
  const importBlockingRef = { current: false };
  const feedback = [], uploads = [], writes = [], posts = [], signings = [], updates = [], urls = [];
  const historyHook = await hookFixture('../../src/components/canvas/UseCanvasHistory.js', 'useCanvasHistory', {
    createCanvasHistory: () => createCanvasHistory(initial), guardCanvasNodeUpdate, guardCanvasSystemUpdate,
    useSyncExternalStore: (_, snapshot) => snapshot(), window: new EventTarget(),
  });
  const history = historyHook.render(() => {}, true);
  const getNodes = history.getCurrentNodes;
  const setNodes = (next, options) => {
    updates.push(options);
    return history.setNodes(next, options);
  };
  const showGlobalToast = (...args) => feedback.push(args);
  const getAuthSessionGeneration = () => 0;
  const useLayoutEffect = (effect) => effect();
  const session = createCanvasSaveSession(async (_, body) => {
    writes.push(body);
    await patch?.(body);
    return { revision: body.baseRevision + 1 };
  });
  session.initialize(0, serializeCanvasDocument(initial));
  const ownerRef = { current: { canvasId: 'a', session, signal: auth.signal, generation: 0, resultIntents: new Map() } };
  const states = new Map();
  const serverHook = await hookFixture('../../src/components/canvas/UseCanvasServerState.js', 'useCanvasServerState', {
    useLayoutEffect, getAuthSessionGeneration, serializeCanvasDocument, applyCanvasNodeState, showGlobalToast,
    mergeResolvedCanvasNodes, resolveCanvasDocumentAssets,
    resolveAssets: async ({ assetIds, materialIds }) => {
      signings.push({ assetIds, materialIds });
      return {
        assets: assetIds.map((assetId) => ({ assetId, available: true, originalUrl: '/signed/' + assetId })),
        materials: materialIds.map((materialId) => ({ materialId, available: true, originalUrl: '/public/' + materialId })),
      };
    },
    apiCreateCanvasNodeResult: async (_, nodeId, { requestId, signal, expectedOutputVersion, ...value }) => {
      posts.push({ nodeId, value, requestId, expectedOutputVersion, signal });
      await post?.(posts.at(-1));
      assert.equal(expectedOutputVersion, states.get(nodeId)?.outputVersion ?? 0);
      const currentResult = { ...value, resultId: uuid(100 + posts.length), index: 0 };
      const state = { nodeId, outputVersion: expectedOutputVersion + 1, currentResultId: currentResult.resultId,
        currentResult, batch: { batchId: uuid(300 + posts.length), outputs: [currentResult], createdAt: '2026-01-01T00:00:00Z' } };
      states.set(nodeId, state);
      return state;
    },
  });
  const server = serverHook.render({ canvasId: 'a', ownerRef, importBlockingRef, getNodes, setNodes, ready: true,
    onRevision: () => {}, acknowledgeRef: { current: null } });
  const hook = await hookFixture('../../src/components/canvas/UseCanvasFileActions.js', 'useCanvasFileActions', {
    ...importOperations, CANVAS_FILE_LIMIT, parseCanvasFile, setCanvasSelection, getCanvasFailureReason, showGlobalToast,
    requestAnimationFrame: (frame) => frame(), cancelAnimationFrame: () => {},
    getAuthSessionGeneration, getAuthRequestSignal: (signal) => AbortSignal.any([signal, auth.signal]), useLayoutEffect,
    uploadCanvasAsset: async (input, type, { signal }) => {
      const key = input.name.slice(7, input.name.lastIndexOf('.'));
      const assetId = uuid(uploads.length + 1);
      uploads.push({ key, input, type, assetId, signal });
      await upload?.(uploads.at(-1));
      return { assetId, asset_id: assetId, asset_type: type, uploadStatus: 'ready' };
    },
  });
  const createUrl = URL.createObjectURL.bind(URL);
  t.mock.method(URL, 'createObjectURL', (blob) => {
    const url = createUrl(blob);
    urls.push(url);
    return url;
  });
  const actions = (canvasId = 'a') => hook.render({ canvasId, importBlockingRef, nodes: getNodes(), setNodes, getNodes, flowInstance,
    persistCanvas: server.persist, refreshMedia: server.refreshMedia });
  const start = (file) => actions().importFile({ target: { files: [new File([JSON.stringify(file)], '画布.miioo.json')] } });
  t.after(() => { hook.unmount(); serverHook.unmount(); historyHook.unmount(); });
  return { start, actions, history, getNodes, setNodes, server, auth, feedback, uploads, writes, posts,
    signings, updates, urls, states, unmount: hook.unmount };
}

test('超限的历史正文和合并后过大的 PATCH 都在创建预览、上传、写节点与请求前失败', async (t) => {
  const h = await canvas(t, { initial: [node('image', 'existing', { prompt: '甲'.repeat(400000) })] });
  const file = project();
  file.results[0].batches.push({ outputs: [{ index: 0, text: '文'.repeat(90000) }] });
  await h.start(file);
  assert.match(h.feedback.at(-1)[0], /t0.*263\.\d+ KiB.*256 KiB/);
  const heavy = pictures('large');
  heavy.document.records[0].props.prompt = '乙'.repeat(310000);
  await h.start(heavy);
  assert.match(h.feedback.at(-1)[0], /2 MiB/);
  await h.server.persist();
  assert.deepEqual([h.urls, h.uploads, h.updates, h.writes, h.posts], [[], [], [], [], []]);
  assert.equal(h.actions().importTask, null);
});

test('读文件尚未暂存时就拦截改名，取消后恢复保存，迟到的读取不再写入', async (t) => {
  const reading = Promise.withResolvers();
  const h = await canvas(t);
  const importing = h.actions().importFile({ target: { files: [{ size: 1, text: () => reading.promise }] } });
  assert.equal(h.getNodes().length, 0);
  await assert.rejects(h.server.persist(true, { title: '读取中' }), /撤销本次画布导入/);
  h.actions().cancelImport();
  await h.server.persist(true, { title: '取消后' });
  reading.resolve(JSON.stringify(pictures('one')));
  await importing;
  assert.deepEqual(h.writes.map(({ title }) => title), ['取消后']);
  assert.deepEqual([h.updates, h.uploads, h.urls], [[], [], []]);
});

test('删除暂存节点再撤销仍阻断改名和生成，嵌套媒体失败后恢复暂存归属', async (t) => {
  const started = Promise.withResolvers(), gate = Promise.withResolvers();
  const h = await canvas(t, { upload: () => { started.resolve(); return gate.promise; } });
  const file = portable([node('video', 'v', { poster: {} })]);
  file.media.cover = media();
  file.inputs.push({ nodeId: 'v', path: ['poster'], mediaKey: 'cover' });
  const importing = h.start(file);
  await started.promise;
  h.setNodes([]);
  h.history.undo();
  const [restored] = h.getNodes();
  assert.equal(restored.data.pendingCanvasUpload, undefined);
  await assert.rejects(h.server.persist(true, { title: '改名' }), /撤销本次画布导入/);
  await assert.rejects(h.server.dispatch(restored.id, assert.fail), /撤销本次画布导入/);
  gate.reject(new Error('断开'));
  await importing;
  assert.deepEqual(h.getNodes()[0].data.pendingCanvasUpload, {
    owner: 'canvas-file', asset: { uploadStatus: 'error', uploadError: '断开' },
  });
  await assert.rejects(h.server.persist(true), /撤销本次画布导入/);
  assert.deepEqual([h.writes, h.posts], [[], []]);
});

test('提交开始时调用上传阶段的取消回调，仍完成保存和媒体刷新', async (t) => {
  const started = Promise.withResolvers(), gate = Promise.withResolvers();
  let cancel;
  const h = await canvas(t, {
    upload: () => { started.resolve(); return gate.promise; },
    patch: () => cancel(),
  });
  const importing = h.start(pictures('cover'));
  await started.promise;
  cancel = h.actions().cancelImport;
  gate.resolve();
  await importing;
  assert.equal(h.writes.length, 1);
  assert.equal(h.signings.length, 1);
  assert.equal(h.getNodes()[0].data.asset.url, '/signed/' + uuid(1));
  assert.equal(h.feedback.at(-1)[0], '画布文件已合并导入');
  assert.equal(h.actions().importTask, null);
});

test('仅解码被引用的去重媒体，孤立键不计入进度、不建预览，两种入口均离线解码', async (t) => {
  const h = await canvas(t, { upload: () => { throw new Error('断开'); } });
  const file = pictures('used');
  file.media.used.bytesBase64 = 'AP+A/w==';
  file.results.push(output('used', { mediaKey: 'used' }));
  file.media.orphan = { contentType: 'image/png', bytesBase64: 'AwQF' };
  const decode = t.mock.method(globalThis, 'atob');
  const fetch = t.mock.method(globalThis, 'fetch', () => { throw new Error('禁止网络请求'); });
  await h.start(file);
  assert.deepEqual(h.actions().importTask, { kind: 'failed', completed: 0, total: 1, failedCount: 1, message: '断开' });
  assert.equal(h.urls.length, 1);
  assert.deepEqual(h.uploads.map(({ key }) => key), ['used']);
  assert.deepEqual(new Uint8Array(await h.uploads[0].input.arrayBuffer()), Uint8Array.of(0, 255, 128, 255));
  h.actions().cancelImport();
  const inputs = [];
  await importOperations.prepareCanvasFileImport(parseCanvasFile(JSON.stringify(file)), (input) => {
    inputs.push(input.name);
    return { assetId: uuid(1) };
  });
  assert.deepEqual(inputs, ['canvas-used.png']);
  assert.deepEqual(decode.mock.calls.map((call) => call.arguments[0]), ['AP+A/w==', 'AP+A/w==']);
  assert.equal(fetch.mock.callCount(), 0);
});

test('25 记录、21 连线完整导入，先见本地预览，提交后纯输入和结果一起回显并可整批撤销', async (t) => {
  const gate = Promise.withResolvers(), started = Promise.withResolvers();
  const h = await canvas(t, { upload: () => { started.resolve(); return gate.promise; } });
  const importing = h.start(project());
  await started.promise;
  assert.deepEqual(h.actions().importTask, { kind: 'uploading', completed: 0, total: 11 });
  const staged = h.getNodes();
  const get = (label) => h.getNodes().find((item) => item.data.label === label);
  assert.equal(staged.length, 25);
  assert.equal(serializeCanvasDocument(staged).businessBindings.length, 21);
  assert.equal(get('t0').data.content, longText);
  assert.equal(get('movie').data.asset.asset_type, 'video');
  assert.equal(get('cover').data.asset.uploadStatus, 'uploading');
  assert.equal(resolveObjectURL(get('cover').data.asset.url).size, 3);
  assert.deepEqual(h.updates, [{ origin: 'load', record: false }]);
  assert.equal(h.history.getSnapshot().canUndo, false);
  assert.ok(hasCanvasLocalUploadDraft(staged));
  await assert.rejects(h.server.persist(true, { title: '改名' }), /撤销本次画布导入/);
  assert.deepEqual([h.writes, h.posts], [[], []]);
  gate.resolve();
  await importing;
  assert.equal(h.writes.length, 1);
  const { document } = h.writes[0];
  assert.equal(document.records.length, 25);
  assert.equal(document.businessBindings.length, 21);
  assert.doesNotMatch(JSON.stringify(document), /blob:|uploadStatus|pendingCanvasUpload|00000000-0000-4000-8000-000000000000/);
  assert.deepEqual(h.getNodes().map((n) => n.id), staged.map((n) => n.id));
  assert.equal(h.posts.length, 16);
  assert.equal(h.posts.filter((post) => post.value.text).length, 6);
  assert.equal(h.uploads.length, 11);
  assert.equal(h.uploads.filter(({ key }) => key === 'i0').length, 1);
  assert.equal(get('movie').data.poster.assetId, get('i0').data.asset.asset_id);
  assert.equal(get('cover').data.canvasNodeState.nodeId, get('cover').id);
  assert.equal(get('cover').data.asset.asset_id, get('cover').data.documentMedia.assetId);
  assert.equal(h.signings.length, 1);
  assert.equal(h.signings[0].assetIds.length, 11);
  for (const item of h.getNodes().filter((n) => n.data.asset)) assert.match(item.data.asset.url, /^\/signed\//);
  const restored = restoreCanvasNodeStates(readCanvasDocument(document).nodes, [...h.states.values()]);
  assert.equal(restored.find((n) => n.data.label === 't0').data.content, longText);
  assert.equal(restored.filter((n) => n.type === 'image' && n.data.canvasNodeState.currentResultId).length, 9);
  assert.equal(restored.find((n) => n.data.label === 'cover').data.asset.asset_id, get('cover').data.asset.asset_id);
  assert.ok(h.urls.every((url) => !resolveObjectURL(url)));
  assert.equal(hasCanvasLocalUploadDraft(h.getNodes()), false);
  assert.equal(h.actions().importTask, null);
  assert.equal(h.feedback.at(-1)[0], '画布文件已合并导入');
  h.history.undo();
  assert.deepEqual(h.getNodes(), []);
});

test('三个并发槽位按键上传，候选乱序完成仍选中原结果，排队时已删除的节点不上传', async (t) => {
  const gates = Array.from({ length: 5 }, () => Promise.withResolvers());
  const started = gates.map(() => Promise.withResolvers());
  let inFlight = 0, peak = 0;
  const existing = node('text', '原有节点');
  const h = await canvas(t, { initial: [existing], upload: async ({ key }) => {
    peak = Math.max(peak, ++inFlight);
    started[key].resolve();
    await gates[key].promise;
    inFlight--;
  } });
  const file = portable([node('image', '四图'), node('image', '复用'), node('image', '删除')]);
  for (let i = 0; i < 5; i++) file.media[i] = media();
  file.results = [{ nodeId: '四图', current: [0, 1], batches: [
    { outputs: [{ index: 0, mediaKey: '0' }, { index: 1, mediaKey: '1' }] },
    { outputs: [{ index: 0, mediaKey: '2' }, { index: 1, mediaKey: '3' }] },
  ] }];
  file.inputs = [{ nodeId: '复用', path: [], mediaKey: '1' }, { nodeId: '删除', path: [], mediaKey: '4' }];
  const importing = h.start(file);
  await started[2].promise;
  assert.equal(inFlight, 3);
  const [, first, shared] = h.getNodes();
  assert.equal(first.data.asset.url, shared.data.asset.url);
  h.setNodes((nodes) => nodes.filter((item) => item.data.label !== '删除')
    .map((item) => item.id === existing.id ? { ...item, position: { x: 50, y: 80 } } : item));
  gates[1].resolve();
  await started[3].promise;
  assert.deepEqual(h.actions().importTask, { kind: 'uploading', completed: 1, total: 5 });
  assert.equal(h.writes.length, 0);
  gates[3].resolve();
  gates[2].resolve();
  gates[0].resolve();
  await importing;
  assert.equal(peak, 3);
  assert.deepEqual(h.uploads.map(({ key }) => key), ['0', '1', '2', '3']);
  assert.deepEqual(h.posts.map((post) => post.value.assetId), [uuid(1), uuid(3), uuid(4), uuid(2)]);
  assert.equal(h.getNodes()[1].data.asset.asset_id, uuid(2));
  assert.equal(h.getNodes().length, 3);
  h.history.undo();
  assert.equal(h.getNodes().length, 1);
  assert.deepEqual(h.getNodes()[0].position, { x: 50, y: 80 });
});

test('只重试仍存活的失败键，成功键和同键引用都不重复上传，保存期间无取消操作', async (t) => {
  const saving = Promise.withResolvers(), gate = Promise.withResolvers();
  let attempts = 0;
  const h = await canvas(t, {
    upload: ({ key }) => { if (key === 'b' && !attempts++) throw new Error('网络中断'); },
    patch: () => { saving.resolve(); return gate.promise; },
  });
  const file = pictures('a', 'b', 'c');
  file.results.push(output('a', { mediaKey: 'b' }));
  await h.start(file);
  assert.deepEqual(h.actions().importTask, { kind: 'failed', completed: 2, total: 3, failedCount: 1, message: '网络中断' });
  assert.equal(h.writes.length, 0);
  assert.equal(h.posts.length, 0);
  for (const item of h.getNodes().slice(0, 2)) {
    assert.equal(item.data.asset.uploadStatus, 'error');
    assert.equal(item.data.asset.uploadError, '网络中断');
  }
  assert.equal(h.getNodes()[2].data.asset.uploadStatus, 'uploading');
  assert.ok(hasCanvasLocalUploadDraft(h.getNodes()));
  const failed = h.actions();
  const retry = failed.retryImport();
  failed.retryImport();
  await saving.promise;
  assert.deepEqual(h.actions().importTask, { kind: 'committing', total: 3 });
  assert.deepEqual(h.uploads.map(({ key }) => key), ['a', 'b', 'c', 'b']);
  gate.resolve();
  await retry;
  assert.equal(h.writes.length, 1);
  assert.equal(h.posts.length, 1);
  assert.equal(h.actions().importTask, null);
  assert.equal(h.getNodes()[0].data.asset.asset_id, uuid(4));
  assert.equal(h.getNodes()[1].data.asset.asset_id, uuid(4));
  assert.ok(h.urls.every((url) => !resolveObjectURL(url)));
});

test('删除已失败节点后重试只提交存活节点，全删不会保存空画布', async (t) => {
  const h = await canvas(t, { upload: ({ key }) => { if (key === 'bad') throw new Error('坏图'); } });
  await h.start(pictures('ok', 'bad'));
  h.setNodes((nodes) => nodes.slice(0, 1));
  await h.actions().retryImport();
  assert.deepEqual(h.uploads.map(({ key }) => key), ['ok', 'bad']);
  assert.equal(h.writes[0].document.records.length, 1);
  await h.start(pictures('bad'));
  h.setNodes([]);
  await h.actions().retryImport();
  assert.equal(h.writes.length, 1);
  assert.equal(h.actions().importTask, null);
});

test('撤销本次导入仅移除暂存节点，回收全部预览并保留已有节点的新修改', async (t) => {
  const initial = [node('text', 'existing')];
  const h = await canvas(t, { initial, upload: ({ key }) => { if (key === 'bad') throw new Error('失败'); } });
  await h.start(pictures('ok', 'bad'));
  assert.equal(h.actions().importTask.kind, 'failed');
  assert.equal(h.urls.length, 2);
  assert.ok(h.urls.every((url) => resolveObjectURL(url)));
  h.setNodes((nodes) => nodes.map((item) => item.id === 'existing' ? { ...item, data: { ...item.data, prompt: '新改动' } } : item));
  h.actions().cancelImport();
  assert.deepEqual(h.updates.at(-1), { origin: 'load', record: false });
  assert.equal(h.actions().importTask, null);
  assert.equal(h.getNodes().length, 1);
  assert.equal(h.getNodes()[0].data.prompt, '新改动');
  assert.ok(h.urls.every((url) => !resolveObjectURL(url)));
  assert.deepEqual([h.writes, h.posts], [[], []]);
  h.history.undo();
  assert.equal(h.getNodes()[0].data.prompt, '');
  assert.equal(h.getNodes().length, 1);
});

test('聚焦只选新增顶层节点，空画布撤销恢复视口并解除离开保护，自动保存不写空布局', async (t) => {
  const original = { x: 15, y: -8, zoom: 1 };
  let viewport = original, focused;
  const flowInstance = {
    getViewport: () => viewport,
    fitView: ({ nodes }) => { focused = nodes; viewport = { x: -500, y: -10, zoom: 0.2 }; },
    setViewport: (value) => { viewport = value; },
  };
  const h = await canvas(t, { flowInstance, upload: () => { throw new Error('模拟断网'); } });
  const autosave = createCanvasAutosave({ onError: assert.fail });
  t.after(autosave.dispose);
  const check = () => autosave.update(() => hasCanvasLocalUploadDraft(h.getNodes()) ? null
    : JSON.stringify(serializeCanvasDocument(h.getNodes(), [], viewport)), !h.actions().importTask, h.server.persist);
  autosave.acknowledge(JSON.stringify(serializeCanvasDocument([], [], original)));
  await h.start(project());
  check();
  assert.deepEqual(focused, h.getNodes().filter((item) => !item.parentId).map(({ id }) => ({ id })));
  assert.notDeepEqual(viewport, original);
  assert.equal(autosave.dirty(), true);
  assert.equal(await autosave.flush(), false);
  h.actions().cancelImport();
  check();
  assert.deepEqual(viewport, original);
  assert.equal(autosave.dirty(), false);
  assert.equal(await autosave.flush(), true);
  assert.deepEqual([h.writes, h.posts, h.getNodes()], [[], [], []]);
});

for (const action of ['取消', '切换画布', '退出登录', '卸载']) {
  test(action + '中止上传，迟到完成不更新进度、不写节点、不保存空画布', async (t) => {
    const gate = Promise.withResolvers(), started = Promise.withResolvers();
    const h = await canvas(t, { upload: () => { started.resolve(); return gate.promise; } });
    const importing = h.start(pictures('a', 'b', 'c', 'd'));
    await started.promise;
    assert.equal(h.uploads.length, 3);
    if (action === '取消') h.actions().cancelImport();
    if (action === '切换画布') h.actions('b');
    if (action === '退出登录') h.auth.abort();
    if (action === '卸载') h.unmount();
    assert.ok(h.uploads.every((item) => item.signal.aborted));
    assert.equal(h.urls.length, 4);
    assert.ok(h.urls.every((url) => !resolveObjectURL(url)));
    const count = h.updates.length;
    gate.resolve();
    await importing;
    if (action !== '卸载') assert.equal(h.actions(action === '切换画布' ? 'b' : 'a').importTask, null);
    assert.equal(h.updates.length, count);
    assert.equal(h.uploads.length, 3);
    assert.deepEqual([h.writes, h.posts, h.getNodes(), h.feedback], [[], [], [], []]);
  });
}

test('只有孤立媒体时直接合并，保留纯 materialId 的身份投影和可见地址', async (t) => {
  const h = await canvas(t);
  const file = portable([node('text', '正文'), node('image', '认证素材')]);
  file.media.orphan = media();
  file.results = [output('正文', { text: '文章' })];
  file.inputs = [{ nodeId: '认证素材', path: [], materialId: uuid(78) }];
  await h.start(file);
  assert.deepEqual([h.uploads, h.urls], [[], []]);
  assert.equal(h.updates[0], undefined);
  assert.equal(h.writes.length, 1);
  assert.equal(h.posts.length, 1);
  assert.equal(h.getNodes()[1].data.asset.url, '/public/' + uuid(78));
  h.history.undo();
  assert.deepEqual(h.getNodes(), []);
});

test('节点 POST 413 携带具体节点身份和下载动作', async (t) => {
  const rejected = Object.assign(new Error('超限'), { status: 413 });
  const h = await canvas(t, { post: () => { throw rejected; } });
  const file = portable([node('text', '旁白')]);
  file.results = [output('旁白', { text: '测试内容' })];
  await h.start(file);
  assert.equal(rejected.saveScope, 'node-result');
  assert.equal(rejected.nodeId, h.getNodes()[0].id);
  assert.equal(rejected.nodeLabel, '旁白');
  assert.match(h.feedback.at(-1)[0], /旁白.*256 KiB/);
  assert.equal(h.feedback.at(-1)[2].action.label, '下载画布');
});

test('结果请求网络失败后重试保存复用请求 ID，不重复 PATCH 或上传', async (t) => {
  let attempt = 0;
  const h = await canvas(t, { post: () => { if (!attempt++) throw new Error('网络断开'); } });
  const file = pictures('one');
  file.results = [output('one', { mediaKey: 'one' })];
  await h.start(file);
  const action = h.feedback.at(-1)[2].action;
  assert.equal(action.label, '重试保存');
  await action.onClick();
  assert.equal(h.posts.length, 2);
  assert.equal(h.posts[0].requestId, h.posts[1].requestId);
  assert.equal(h.writes.length, 1);
  assert.equal(h.uploads.length, 1);
});

test('状态栏空闲无 DOM，三个阶段只给出约定文案和动作', async () => {
  const component = await hookFixture('../../src/components/canvas/CanvasImportStatusBar.jsx', 'CanvasImportStatusBar', {
    element: createElement, Fragment, TextButton: ({ children }) => createElement('button', null, children),
  });
  const render = (task) => renderToStaticMarkup(component.render({ task })).replace(/<[^>]+>/g, '');
  assert.equal(render(null), '');
  assert.equal(render({ kind: 'uploading', completed: 2, total: 5 }), '正在导入媒体 2/5取消导入');
  assert.equal(render({ kind: 'failed', failedCount: 1, total: 5 }), '1/5 项媒体上传失败重试失败项撤销本次导入');
  assert.equal(render({ kind: 'committing', total: 5 }), '正在保存画布...');
});

test('嵌套位置上传失败再重试，不给无顶层媒体的节点留下上传草稿', async (t) => {
  let attempt = 0;
  const h = await canvas(t, { upload: () => { if (!attempt++) throw new Error('断开'); } });
  const file = portable([node('video', 'v', { poster: {} })]);
  file.media.cover = media();
  file.inputs.push({ nodeId: 'v', path: ['poster'], mediaKey: 'cover' });
  await h.start(file);
  assert.equal(h.actions().importTask.kind, 'failed');
  await h.actions().retryImport();
  assert.equal(h.writes[0].document.records[0].props.poster.assetId, uuid(2));
  assert.equal(h.getNodes()[0].data.asset, null);
  assert.equal(hasCanvasLocalUploadDraft(h.getNodes()), false);
});

test('PATCH 网络失败后复用原请求续写，成功后也刷新纯输入图', async (t) => {
  let attempt = 0;
  const h = await canvas(t, { patch: () => { if (!attempt++) throw new Error('连接中断'); } });
  await h.start(pictures('one'));
  assert.equal(h.signings.length, 0);
  await h.feedback.at(-1)[2].action.onClick();
  assert.equal(h.writes.length, 2);
  assert.equal(h.writes[0].requestId, h.writes[1].requestId);
  assert.equal(h.uploads.length, 1);
  assert.equal(h.getNodes()[0].data.asset.url, '/signed/' + uuid(1));
});

test('跳过已删节点后又撤销删除，补齐该节点的媒体才允许保存', async (t) => {
  const gates = Array.from({ length: 3 }, () => Promise.withResolvers());
  const entered = Promise.withResolvers(), skipped = Promise.withResolvers();
  const h = await canvas(t, { upload: ({ key }) => {
    if (key === '2') entered.resolve();
    if (key === '4') skipped.resolve();
    return gates[key]?.promise;
  } });
  const importing = h.start(pictures('0', '1', '2', '3', '4'));
  await entered.promise;
  h.setNodes((nodes) => nodes.filter((item) => item.data.label !== '3'));
  gates[0].resolve();
  await skipped.promise;
  assert.deepEqual(h.uploads.map(({ key }) => key), ['0', '1', '2', '4']);
  h.history.undo();
  assert.equal(h.getNodes().length, 5);
  gates[1].resolve();
  gates[2].resolve();
  await importing;
  assert.deepEqual(h.uploads.map(({ key }) => key), ['0', '1', '2', '4', '3']);
  assert.equal(h.writes.length, 1);
  assert.equal(h.writes[0].document.records.find((item) => item.props.label === '3').props.assetId, uuid(5));
  assert.equal(h.actions().importTask, null);
});
