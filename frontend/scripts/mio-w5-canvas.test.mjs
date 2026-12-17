import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { transformWithOxc } from 'vite';
import { flush, hookFixture } from './lib/workbench-hook-harness.mjs';
import { deferred, mockFetch, request } from './lib/mio-contract-harness.mjs';
import { OUTPAINT_SCENE, SMART_UPSCALE_SCENE } from '../src/utils/MediaEditPolicy.js';
import { isUnsupportedScene, resolvePublicErrorMessage } from '../src/utils/ProviderModelMessages.js';
import { OPEN_ONELINK_CONFIG_EVENT, openOneLinkConfig } from '../src/components/image-edit/ImageSceneActions.js';

const api = await import('../src/api/canvas.js');
const projects = await import('../src/api/CanvasProjects.js');
const { createCanvasNode } = await import('../src/components/canvas/canvasNodeUtils.js');
const { getCanvasMediaIdentity, readCanvasDocument, serializeCanvasDocument } = await import('../src/components/canvas/CanvasDocument.js');
const { createCanvasSaveSession } = await import('../src/components/canvas/CanvasSaveSession.js');
const { getCanvasAssetIdentities, mergeResolvedCanvasNode, mergeResolvedCanvasNodes, resolveCanvasDocumentAssets } =
  await import('../src/components/canvas/CanvasAssetResolver.js');
const { applyCanvasNodeState, canvasNodeStateFromBatches, restoreCanvasNodeStates, stageCanvasResult } =
  await import('../src/components/canvas/CanvasServerResults.js');
const { getCanvasUpstreamUpdates } = await import('../src/components/canvas/CanvasUpstreamUpdates.js');
const { connectTextToAudio, getTextAudioEdges } = await import('../src/components/canvas/CanvasTextAudio.js');
const { connectCanvasImage, getCanvasImageEdges } = await import('../src/components/canvas/CanvasImageGeneration.js');
const { connectCanvasVideo, getCanvasVideoEdges } = await import('../src/components/canvas/CanvasVideoGeneration.js');
const { buildCanvasExecution, buildCanvasVideoEdit } = await import('../src/components/canvas/CanvasExecutionParams.js');
const { imageCapabilities } = await import('../src/utils/WorkbenchParameters.js');
const { ACTIVE_CANVAS_EXECUTIONS, SUCCESSFUL_CANVAS_EXECUTIONS, isCanvasExecutionSubmissionUnknown,
  needsCanvasExecutionRead, readKnownCanvasExecution } = await import('../src/components/canvas/CanvasExecutionResults.js');
const { getCanvasDirectUpstreamIds } = await import('../src/components/canvas/CanvasOperationGuards.js');
const { assertCanvasSharePrivacy } = await import('../src/components/canvas/CanvasSharePrivacy.js');
const { readCanvasShareDocument } = await import('../src/components/canvas/CanvasShareDocument.js');
const { parseCanvasFile, prepareCanvasFileImport, serializeCanvasFile } = await import('../src/components/canvas/CanvasFile.js');
const { getCanvasVideoPlaybackSource } = await import('../src/components/canvas/CanvasMediaSources.js');
const { serializeSharedCanvasFile } = await import('../src/components/canvas/SharedCanvasFile.js');
const { resolveAssets, apiImportNewCanvasProject } = await import('../src/api/AssetLibrary.js');

const uuid = (id) => `50000000-0000-4000-8000-${String(id).padStart(12, '0')}`;
const body = (call) => JSON.parse(call.options.body);
const error = (status, code) => Object.assign(new Error(code), { status, code });
const node = (type, id = type, data = {}) => {
  const created = createCanvasNode(type, { x: 0, y: 32 }, id);
  return { ...created, data: { ...created.data, ...data } };
};
const output = (id, index, value) => ({ resultId: uuid(id), index, ...value });
const batch = (id, outputs, usedInputs = []) => ({ batchId: uuid(id), createdAt: '2026-01-01T00:00:00.000Z', outputs, usedInputs });
const nodeState = (nodeId, currentResult, outputVersion = 0, usedInputs = []) =>
  ({ nodeId, currentResult, currentResultId: currentResult?.resultId ?? null, outputVersion, usedInputs });
const execution = (executionId, nodeId, status, operation, properties = {}) =>
  ({ executionId, nodeId, operation, status, usedInputs: [], outputs: [], canCancel: false, canRecover: false, ...properties });
const origin = 'https://miioo.example.test';
const model = 'onelink:model:example';
const bytes = { contentType: 'image/png', bytesBase64: 'AAEC' };
const inline = () => new Response(new Uint8Array([0, 1, 2]), { headers: { 'Content-Type': 'image/png' } });
const imageSpec = (maxN, operations) => imageCapabilities({ image: {
  parameters: { allowedAspectRatios: ['16:9'], allowedSizes: ['2K'], defaultSize: '2K', maxN, maxReferenceImages: 2 },
  adaptation: { metadata: { image: { modes: ['generate', 'edit'], references: { maxImages: 2 },
    async: { operations, maxQueries: 6, maxAgeSeconds: 60 },
  } } },
} });

test('xyflow 保存剥离全树 URL 与服务器结果，只存互斥稳定素材身份和合法零', () => {
  const n = node('image', 'image-0', {
    source: { assetId: uuid(1), materialId: uuid(2), previewUrl: '/api/v1/assets/unsafe', label: 'stable' },
    documentMedia: { assetId: uuid(1), materialId: uuid(3) },
    prompt: 'remove https://example.test/media', details: [{ value: 'blob:x' }, { value: 'data:image/png;x' }, { value: '//example.test/file' }, { count: 0 }],
    asset: { url: 'https://example.test/secret', asset_id: uuid(1) },
    nodeResults: { batches: [{ outputVersion: 0, assetId: uuid(1) }] }, 'https://example.test/key': true,
  });
  const document = serializeCanvasDocument([n], [], { x: 0, y: 0, zoom: 1 });
  const props = document.records[0].props;
  assert.deepEqual(props.source, { label: 'stable', materialId: uuid(2) });
  assert.deepEqual(props.details, [{}, {}, {}, { count: 0 }]);
  assert.equal(props.materialId, uuid(3));
  assert.equal(props.assetId, undefined);
  assert.doesNotMatch(JSON.stringify(document), /https?:|blob:|data:|nodeResults|outputVersion/);
  assert.equal(readCanvasDocument(document).nodes[0].data.documentMedia.materialId, uuid(3));
});

test('现有的混合节点连线经 xyflow 往返，保留多个直接文本来源、槽位和媒体顺序', () => {
  let nodes = [
    node('text', 'text-1', { content: '读一次' }), node('text', 'text-2', { content: '读第二次' }),
    node('image', 'image-1'), node('image', 'image-2'), node('video', 'video-1'), node('audio', 'audio-1'),
  ];
  nodes = connectCanvasImage(nodes, { source: 'text-1', target: 'image-1' });
  nodes = connectCanvasImage(nodes, { source: 'image-2', target: 'image-1' });
  nodes = connectTextToAudio(nodes, { source: 'text-1', target: 'audio-1' });
  nodes = connectTextToAudio(nodes, { source: 'text-2', target: 'audio-1' });
  nodes = connectCanvasVideo(nodes, { source: 'text-1', target: 'video-1' });
  nodes = connectCanvasVideo(nodes, { source: 'audio-1', target: 'video-1' });
  const document = serializeCanvasDocument(nodes);
  const target = (id) => document.records.find((row) => row.id === id).props;
  assert.deepEqual(target('image-1').textSourceIds, ['text-1']);
  assert.deepEqual(target('image-1').imageSourceIds, ['image-2']);
  assert.deepEqual(target('audio-1').textSourceIds, ['text-1', 'text-2']);
  assert.deepEqual(document.businessBindings.filter((edge) => edge.toId === 'audio-1').map((edge) => [edge.fromId, edge.role, edge.order]),
    [['text-1', 'prompt', 0], ['text-2', 'prompt', 1]]);
  const restored = readCanvasDocument(document).nodes;
  const expected = (items) => items.map((edge) => [edge.source, edge.target]);
  for (const getEdges of [getCanvasImageEdges, getTextAudioEdges, getCanvasVideoEdges]) {
    assert.deepEqual(expected(getEdges(restored)), expected(getEdges(nodes)));
  }
});

test('409 隔离未保存草稿且拒绝后续旧版本 PATCH，413 按字节限制可修改后保存同一版本', async () => {
  const calls = [];
  const initial = serializeCanvasDocument([]);
  const session = createCanvasSaveSession(async (_id, patch) => { calls.push(patch); throw error(409, 'REVISION_CONFLICT'); }, () => uuid(1));
  session.initialize(0, initial);
  const first = session.save(uuid(2), 0, serializeCanvasDocument([node('text')]));
  const second = session.save(uuid(2), 0, serializeCanvasDocument([node('image')]), { retry: true });
  await assert.rejects(first, { code: 'REVISION_CONFLICT' });
  await assert.rejects(second, { code: 'REVISION_CONFLICT' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].baseRevision, 0);
  assert.equal(calls[0].requestId, uuid(1));
  const good = createCanvasSaveSession(async (_id, patch) => { calls.push(patch); return { revision: patch.baseRevision + 1 }; });
  good.initialize(0, initial);
  await assert.rejects(good.save(uuid(2), 0, { ...initial, oversized: '大'.repeat(700000) }), { status: 413 });
  assert.equal(calls.length, 1);
  await good.save(uuid(2), 0, serializeCanvasDocument([node('text')]));
  assert.equal(calls.at(-1).baseRevision, 0);
});

test('未确认的改名在用户显式重试时沿同一请求身份，成功回执后不重复 PATCH', async () => {
  const calls = [];
  const session = createCanvasSaveSession(async (_id, patch) => {
    calls.push(patch);
    if (calls.length === 1) throw new Error('lost response');
    return { revision: 1 };
  }, () => uuid(calls.length + 1));
  const doc = serializeCanvasDocument([]);
  session.initialize(0, doc);
  await assert.rejects(session.save(uuid(2), 0, doc, { title: '改名' }), /lost response/);
  await assert.rejects(session.save(uuid(2), 0, doc, { title: '改名' }), /lost response/);
  await session.save(uuid(2), 0, doc, { title: '改名', retry: true });
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1], calls[0]);
});

test('项目、排序、历史和操作轮询采用严格 camelCase，最后一张画布冲突可读', async () => {
  const calls = mockFetch([
    { projectId: uuid(1), firstCanvasId: uuid(2) }, { defaultCanvasId: uuid(2), canvasOrderVersion: 0 },
    { items: [], nextCursor: null }, { canvasOrderVersion: 1, canvasIds: [uuid(2)] },
    { operationId: uuid(3) }, { status: 'succeeded', result: { canvasId: uuid(4), projectId: uuid(1) } },
    ({ url }) => Response.json({ error: { code: 'LAST_ACTIVE_CANVAS', message: 'only canvas', requestId: 'server-409' } }, { status: 409, headers: { 'X-Endpoint': url } }),
    { items: [], nextCursor: null }, { items: [{ historyId: uuid(5) }] }, { projectId: uuid(7), canvasId: uuid(8), inputToNode: [] },
  ]);
  await projects.apiCreateCanvasProject({ name: '项目', requestId: uuid(9), visualStyle: '不发送' });
  assert.equal(await projects.apiGetCanvasProjectEntry(uuid(1)), uuid(2));
  await api.apiListCanvasDocuments({ projectId: uuid(1), limit: 100, cursor: 'next' });
  await api.apiReorderCanvasDocuments(uuid(1), { expectedOrderVersion: 0, canvasIds: [uuid(2)], requestId: uuid(9) });
  const accepted = await api.apiDuplicateCanvasDocument(uuid(2), { requestId: uuid(9) });
  assert.equal((await api.waitForCanvasOperation(accepted.operationId)).canvasId, uuid(4));
  await assert.rejects(api.apiArchiveCanvasDocument(uuid(2)), { code: 'LAST_ACTIVE_CANVAS', requestId: 'server-409', status: 409 });
  await api.apiListCanvasGenerationHistory(uuid(2), { mediaType: 'image', limit: 50 });
  await api.apiDeleteCanvasGenerationHistory(uuid(5), { requestId: uuid(9) });
  await apiImportNewCanvasProject({ requestId: uuid(9), projectName: '新画布', items: [{ type: 'history', historyId: uuid(5) }] });
  assert.deepEqual(body(calls[0]), { requestId: uuid(9), name: '项目' });
  assert.equal(calls[2].url, `/api/v1/canvases?projectId=${uuid(1)}&limit=100&cursor=next`);
  assert.equal(calls[3].url, `/api/v1/canvas-projects/${uuid(1)}/canvas-order`);
  assert.equal(calls[3].options.method, 'PUT');
  assert.deepEqual(body(calls[3]), { requestId: uuid(9), expectedOrderVersion: 0, canvasIds: [uuid(2)] });
  assert.equal(calls[5].url, `/api/v1/canvas-operations/${uuid(3)}`);
  assert.match(calls[7].url, /generation-history\?mediaType=image&limit=50$/);
  assert.equal(calls[8].url, '/api/v1/asset-history/deletions');
  assert.deepEqual(body(calls[8]).historyIds, [uuid(5)]);
  assert.equal(calls[9].url, '/api/v1/canvas-project-imports');
  assert.equal(calls.every((call) => call.options.credentials === 'include'), true);
});

test('手工结果、媒体和认证选择同接口，刷新后从当前第二项懒读真实四图批次', async () => {
  const image = node('image', 'image-1');
  const rows = [1, 2, 3, 4].map((id, index) => output(id, index, { assetId: uuid(id + 10) }));
  const first = nodeState(image.id, rows[0], 0);
  const selected = nodeState(image.id, rows[1], 1);
  const calls = mockFetch([
    { ...first, batch: batch(21, [rows[0]]) }, { ...selected, batch: batch(22, [output(5, 0, { materialId: uuid(40) })]) },
    { ...first, batches: [batch(21, rows)] }, selected,
    { document: serializeCanvasDocument([image]), nodeStates: [selected] },
  ]);
  await api.apiCreateCanvasNodeResult(uuid(10), image.id, { expectedOutputVersion: 0, assetId: uuid(11), requestId: uuid(9) });
  await api.apiCreateCanvasNodeResult(uuid(10), image.id, { expectedOutputVersion: 0, materialId: uuid(40), requestId: uuid(9) });
  let [live] = restoreCanvasNodeStates([image], [first]);
  assert.equal(live.data.nodeResults.batches[0].results.length, 1);
  const component = (await readFile(new URL('../src/components/canvas/CanvasNodeResultControls.jsx', import.meta.url), 'utf8'))
    .replace(/^import .+\n/gm, '').replace('export default function ', 'function ');
  const { code } = await transformWithOxc(component, 'CanvasNodeResultControls.jsx', { jsx: { runtime: 'classic' } });
  const { getCanvasResultHistory } = await import('../src/components/canvas/CanvasNodeResults.js');
  const effects = [];
  let loading;
  let choosing;
  const load = (id, signal) => (loading = api.apiGetCanvasNodeResults(uuid(10), id, { signal })
    .then((response) => { live = canvasNodeStateFromBatches(live, response); }));
  const select = (id, resultId) => (choosing = api.apiSelectCanvasNodeResult(uuid(10), id, { expectedOutputVersion: 0, resultId, requestId: uuid(9) })
    .then((response) => { live = applyCanvasNodeState(live, response); }));
  const environment = { useEffect: (effect) => effects.push(effect), useId: () => 'id', useRef: () => ({}),
    ...await import('../src/components/canvas/CanvasMediaSources.js'),
    useState: (initial) => [initial, () => {}], useStoreApi: () => ({}), getCanvasResultHistory,
    React: { createElement: (type, props, ...children) => ({ type, props, children }), Fragment: 'fragment' },
    IconButton: 'icon', Tooltip: 'tooltip', History: 'history', CanvasNodeResultsPopover: 'popover', CanvasNodeReplaceControl: 'replace',
  };
  const controls = new Function(...Object.keys(environment), code + '\nreturn CanvasNodeResultControls;')(...Object.values(environment));
  const render = (selected) => controls({ selected, nodeType: 'image', data: { ...live.data, nodeId: image.id, onLoadResults: load, onSelectResult: select } });
  render(false);
  effects.splice(0).forEach((effect) => effect());
  assert.equal(calls.length, 2);
  render(true);
  effects.splice(0).forEach((effect) => effect());
  await loading;
  assert.equal(live.data.nodeResults.batches[0].results.length, 4);
  const popover = render(true).children.find((item) => item?.type === 'popover');
  popover.props.onSelect(rows[1].resultId);
  await choosing;
  assert.equal(live.data.nodeResults.currentResultId, rows[1].resultId);
  const detail = await api.apiGetCanvasDocument(uuid(10));
  const [reloaded] = restoreCanvasNodeStates(readCanvasDocument(detail).nodes, detail.nodeStates);
  assert.equal(reloaded.data.asset.asset_id, rows[1].assetId);
  assert.equal(reloaded.data.canvasNodeState.outputVersion, 1);
  assert.deepEqual(body(calls[1]), { requestId: uuid(9), expectedOutputVersion: 0, materialId: uuid(40) });
  assert.deepEqual(body(calls[3]), { requestId: uuid(9), expectedOutputVersion: 0, resultId: rows[1].resultId });
  assert.match(calls[3].url, /\/nodes\/image-1\/current-result$/);
});

test('迟到的手工结果确认只清对应意图，保留更新的服务端版本和本地后续草稿', () => {
  const text = node('text');
  let draft = stageCanvasResult(text, { text: 'A' }, null, uuid(11));
  draft = stageCanvasResult(draft, { text: 'B' }, null, uuid(12));
  draft = applyCanvasNodeState(draft, nodeState(text.id, output(4, 0, { text: '新服务器结果' }), 2));
  const later = applyCanvasNodeState(draft, nodeState(text.id, output(3, 0, { text: 'A' }), 1),
    { acknowledged: uuid(11) });
  assert.equal(later.data.canvasNodeState.outputVersion, 2);
  assert.equal(later.data.canvasNodeState.currentResult.text, '新服务器结果');
  assert.equal(later.data.content, 'B');
  assert.deepEqual(later.data.canvasPendingResult.map(({ requestId }) => requestId), [uuid(12)]);
});

test('带 canvasId 的解析保持普通/认证输出分域，0 秒与私有 HLS 只留在运行态', async () => {
  const assetId = uuid(1), materialId = uuid(2), canvasId = uuid(3);
  const video = applyCanvasNodeState(node('video'), nodeState('video', output(5, 0, { assetId }), 1));
  const image = applyCanvasNodeState(node('image'), nodeState('image', output(6, 0, { materialId }), 1));
  const hlsUrl = `/api/v1/compute/media/${uuid(7)}/hls`;
  const calls = mockFetch([{
    assets: [{ assetId, available: true, originalUrl: 'https://cos.example/video', hlsUrl, durationSeconds: 0 }],
    materials: [{ materialId, assetId: uuid(8), available: true, previewUnavailable: true }],
  }]);
  const [restored, certified] = await resolveCanvasDocumentAssets(canvasId, [video, image], resolveAssets);
  assert.deepEqual(body(calls[0]), { canvasId, assetIds: [assetId], materialIds: [materialId] });
  assert.equal(restored.data.asset.durationSeconds, 0);
  assert.equal(restored.data.asset.hlsUrl, hlsUrl);
  assert.equal(certified.data.asset.materialId, materialId);
  assert.equal(certified.data.asset.assetId, undefined);
  const videoSource = { hlsUrl, originalUrl: 'https://cos.example/original', previewVideoUrl: 'https://cos.example/preview' };
  assert.deepEqual(getCanvasVideoPlaybackSource(videoSource, origin, true), { src: hlsUrl, manifest: hlsUrl });
  assert.deepEqual(getCanvasVideoPlaybackSource(videoSource, origin, false), { src: videoSource.previewVideoUrl });
  assert.deepEqual(getCanvasVideoPlaybackSource(videoSource, origin, true, hlsUrl), { src: videoSource.originalUrl });
  assert.deepEqual(getCanvasVideoPlaybackSource({ ...videoSource, hlsUrl: `https://other.example${hlsUrl}` }, origin, true), { src: videoSource.previewVideoUrl });
  assert.doesNotMatch(JSON.stringify(serializeCanvasDocument([restored, certified])), /hls|https:/);
});

async function canvasServerFixture(canvasId, initialNodes) {
  let nodes = initialNodes;
  const getNodes = () => nodes;
  const setNodes = (apply) => { nodes = apply(nodes); };
  const signal = new AbortController().signal;
  const ownerRef = { current: { canvasId, signal, generation: 0, selection: new Set(),
    session: createCanvasSaveSession(() => assert.fail('结果同步不应写入布局')) } };
  const fixture = await hookFixture('../../src/components/canvas/UseCanvasServerState.js', 'useCanvasServerState', {
    useLayoutEffect: (effect) => effect(), getAuthSessionGeneration: () => 0,
    apiGetCanvasNodeResults: api.apiGetCanvasNodeResults, apiSelectCanvasNodeResult: api.apiSelectCanvasNodeResult,
    applyCanvasNodeState, canvasNodeStateFromBatches, getCanvasMediaIdentity, getCanvasAssetIdentities,
    mergeResolvedCanvasNode, mergeResolvedCanvasNodes, resolveCanvasDocumentAssets, resolveAssets,
    showGlobalToast: (message) => assert.fail(message),
  });
  const server = fixture.render({ canvasId, ownerRef, getNodes, setNodes });
  return { server, signal, getNodes, setNodes };
}

function signCanvasMedia(call) {
  const { assetIds, materialIds } = body(call);
  return Response.json({
    assets: assetIds.map((assetId) => ({ assetId, available: true, originalUrl: '/signed/' + assetId })),
    materials: materialIds.map((materialId) => ({ materialId, available: true, previewUnavailable: true })),
  });
}

test('完工批次与首轮媒体真正并发，展开历史才按 200 个分批补签', async () => {
  const canvasId = uuid(800), image = node('image');
  const old = Array.from({ length: 201 }, (_, i) => output(1000 + i, 0, { assetId: uuid(2000 + i) }));
  const material = output(10, 0, { materialId: uuid(11) });
  const fresh = [output(30, 0, { assetId: uuid(31) }), output(32, 2, { assetId: uuid(33) })];
  const batches = [...old.map((row, i) => batch(3000 + i, [row])), batch(40, [material]), batch(42, fresh)];
  const metadata = { nodeId: image.id, currentResultId: fresh[0].resultId, outputVersion: 9, batches };
  const batchRead = deferred(), signing = deferred();
  const calls = mockFetch([() => batchRead.promise, () => signing.promise, metadata, signCanvasMedia, signCanvasMedia]);
  const { server, signal, getNodes, setNodes } = await canvasServerFixture(canvasId, [image]);
  await server.loadResults(image.id, signal, { onSelection: true });
  assert.equal(calls.length, 0);

  const original = applyCanvasNodeState(image, nodeState(image.id, old[0], 8), { asset: { url: '/current' } });
  setNodes(() => [original]);
  const task = server.synchronize({ nodeId: image.id, status: 'partial', outputs: fresh }, signal);
  await flush();
  assert.equal(calls.length, 2);
  assert.match(calls[0].url, /\/nodes\/image\/results$/);
  assert.deepEqual(body(calls[1]), { canvasId, assetIds: [old[0].assetId, fresh[0].assetId, fresh[1].assetId], materialIds: [] });

  const concurrentView = { url: '/other-request' };
  const concurrentViews = { ...original.data.resultAssetViews, [old[1].assetId]: concurrentView };
  setNodes(() => [{ ...original, data: { ...original.data, resultAssetViews: concurrentViews } }]);
  const whileSigning = getNodes();
  batchRead.resolve(Response.json(metadata));
  await flush();
  assert.strictEqual(getNodes(), whileSigning);
  assert.equal(getNodes()[0].data.asset.url, '/current');

  signing.resolve(signCanvasMedia(calls[1]));
  const hydrated = await task;
  assert.equal(hydrated.data.canvasNodeState.currentResultId, fresh[0].resultId);
  assert.equal(hydrated.data.canvasNodeState.outputVersion, 9);
  assert.equal(hydrated.data.asset.url, '/signed/' + fresh[0].assetId);
  assert.equal(hydrated.data.resultAssetViews[fresh[1].assetId].url, '/signed/' + fresh[1].assetId);
  assert.equal(hydrated.data.resultAssetViews[old[0].assetId].url, '/signed/' + old[0].assetId);
  assert.strictEqual(hydrated.data.resultAssetViews[old[1].assetId], concurrentView);
  assert.equal(hydrated.data.resultAssetViews[old[2].assetId], undefined);
  assert.equal(calls.length, 2);

  const history = await server.loadResults(image.id, signal, { includeHistory: true });
  const pages = calls.slice(3).map(body);
  assert.deepEqual(pages.map((page) => page.assetIds.length + page.materialIds.length), [200, 4]);
  assert.deepEqual(pages.flatMap((page) => page.materialIds), [material.materialId]);
  assert.equal(history.data.resultAssetViews[old.at(-1).assetId].url, '/signed/' + old.at(-1).assetId);
  assert.equal(history.data.resultAssetViews[material.materialId].previewUnavailable, true);
  assert.equal(history.data.canvasNodeState.outputVersion, 9);
  assert.equal(history.data.canvasNodeState.currentResultId, fresh[0].resultId);
});

test('后发完工签名的不可用回执覆盖较早签名，之后可显式重签恢复', async () => {
  const canvasId = uuid(800), image = node('image');
  const current = output(1, 0, { assetId: uuid(11) });
  const fresh = output(2, 0, { assetId: uuid(12) });
  const before = applyCanvasNodeState(image, nodeState(image.id, current, 8));
  const { server, signal } = await canvasServerFixture(canvasId, [before]);
  const earlier = deferred(), batchRead = deferred(), completionSign = deferred();
  const calls = mockFetch([() => earlier.promise, () => batchRead.promise, () => completionSign.promise, signCanvasMedia]);

  const refresh = server.refreshMedia([image.id], signal);
  await flush();
  assert.equal(calls.length, 1);
  assert.deepEqual(body(calls[0]).assetIds, [current.assetId]);
  const completed = server.synchronize({ nodeId: image.id, outputs: [fresh] }, signal);
  await flush();
  assert.equal(calls.length, 3);
  assert.deepEqual(body(calls[2]).assetIds, [current.assetId, fresh.assetId]);

  earlier.resolve(Response.json({ assets: [{ assetId: current.assetId, available: true, originalUrl: '/old-signature' }], materials: [] }));
  const [refreshed] = await refresh;
  assert.equal(refreshed.data.asset.url, '/old-signature');
  batchRead.resolve(Response.json({ nodeId: image.id, currentResultId: current.resultId, outputVersion: 9,
    batches: [batch(100, [current]), batch(101, [fresh])] }));
  completionSign.resolve(Response.json({ assets: [{ assetId: current.assetId, available: false },
    { assetId: fresh.assetId, available: true, originalUrl: '/fresh-output' }], materials: [] }));

  const synchronized = await completed;
  assert.equal(synchronized.data.canvasNodeState.outputVersion, 9);
  assert.equal(synchronized.data.nodeResults.currentResultId, current.resultId);
  assert.equal(synchronized.data.assetUnavailable, true);
  assert.equal(synchronized.data.asset.url, undefined);
  assert.equal(synchronized.data.resultAssetViews[current.assetId].availability, 'missing');
  assert.equal(synchronized.data.resultAssetViews[fresh.assetId].url, '/fresh-output');
  assert.equal(calls.length, 3);

  const [recovered] = await server.refreshMedia([image.id], signal);
  assert.deepEqual(body(calls[3]).assetIds, [current.assetId]);
  assert.equal(recovered.data.asset.url, '/signed/' + current.assetId);
  assert.equal(recovered.data.assetUnavailable, false);
  assert.equal(recovered.data.resultAssetViews[current.assetId].availability, 'ready');
  assert.strictEqual(recovered.data.resultAssetViews[fresh.assetId], synchronized.data.resultAssetViews[fresh.assetId]);
  assert.equal(calls.length, 4);
});

test('后发重签先返回时保留当前素材的成功预览', async () => {
  const canvasId = uuid(800), image = node('image');
  const current = output(1, 0, { assetId: uuid(11) });
  const fresh = output(2, 0, { assetId: uuid(12) });
  const before = applyCanvasNodeState(image, nodeState(image.id, current, 8));
  const { server, signal, getNodes } = await canvasServerFixture(canvasId, [before]);
  const batchRead = deferred(), completionSign = deferred(), later = deferred();
  const calls = mockFetch([() => batchRead.promise, () => completionSign.promise, () => later.promise]);

  const completed = server.synchronize({ nodeId: image.id, outputs: [fresh] }, signal);
  await flush();
  assert.equal(calls.length, 2);
  assert.deepEqual(body(calls[1]).assetIds, [current.assetId, fresh.assetId]);
  const refresh = server.refreshMedia([image.id], signal);
  await flush();
  assert.equal(calls.length, 3);
  assert.deepEqual(body(calls[2]).assetIds, [current.assetId]);

  later.resolve(signCanvasMedia(calls[2]));
  const [refreshed] = await refresh;
  batchRead.resolve(Response.json({ nodeId: image.id, currentResultId: current.resultId, outputVersion: 9,
    batches: [batch(100, [current]), batch(101, [fresh])] }));
  await flush();
  assert.strictEqual(getNodes()[0], refreshed);
  completionSign.resolve(Response.json({ assets: [{ assetId: current.assetId, available: false },
    { assetId: fresh.assetId, available: true, originalUrl: '/fresh-output' }], materials: [] }));

  const synchronized = await completed;
  assert.equal(synchronized.data.canvasNodeState.outputVersion, 9);
  assert.equal(synchronized.data.nodeResults.currentResultId, current.resultId);
  assert.equal(synchronized.data.assetUnavailable, false);
  assert.equal(synchronized.data.asset.url, '/signed/' + current.assetId);
  assert.strictEqual(synchronized.data.resultAssetViews[current.assetId], refreshed.data.resultAssetViews[current.assetId]);
  assert.equal(synchronized.data.resultAssetViews[fresh.assetId].url, '/fresh-output');
  assert.equal(calls.length, 3);
});

test('跨窗口先选中的旧媒体只增量补签权威当前项', async () => {
  const canvasId = uuid(800), image = node('image');
  const previous = output(1, 0, { assetId: uuid(11) });
  const selected = output(2, 0, { assetId: uuid(12) });
  const fresh = output(3, 0, { assetId: uuid(13) });
  const unrelated = output(4, 0, { assetId: uuid(14) });
  const batches = [batch(100, [selected]), batch(101, [previous]), batch(102, [fresh]), batch(103, [unrelated])];
  const current = applyCanvasNodeState(image, nodeState(image.id, previous, 8));
  const { server, signal } = await canvasServerFixture(canvasId, [current]);
  const calls = mockFetch([
    { nodeId: image.id, currentResultId: selected.resultId, outputVersion: 10, batches },
    signCanvasMedia,
    signCanvasMedia,
  ]);
  const hydrated = await server.synchronize({ nodeId: image.id, outputs: [fresh] }, signal);
  assert.equal(hydrated.data.canvasNodeState.outputVersion, 10);
  assert.equal(hydrated.data.nodeResults.currentResultId, selected.resultId);
  assert.equal(hydrated.data.asset.asset_id, selected.assetId);
  assert.equal(hydrated.data.asset.url, '/signed/' + selected.assetId);
  assert.equal(hydrated.data.resultAssetViews[fresh.assetId].url, '/signed/' + fresh.assetId);
  assert.deepEqual(calls.slice(1).map(body), [
    { canvasId, assetIds: [previous.assetId, fresh.assetId], materialIds: [] },
    { canvasId, assetIds: [selected.assetId], materialIds: [] },
  ]);
});

test('历史第二页按该页请求的顺序覆盖中途补签的同一素材', async () => {
  const canvasId = uuid(800), image = node('image');
  const historyOutputs = Array.from({ length: 201 }, (_, index) => output(index + 1, 0, { assetId: uuid(1000 + index) }));
  const previous = historyOutputs[0], selected = historyOutputs.at(-1);
  const fresh = output(300, 0, { assetId: uuid(1500) });
  const historyBatches = historyOutputs.map((row, index) => batch(2000 + index, [row]));
  const firstPage = deferred(), secondPage = deferred();
  const calls = mockFetch([
    { nodeId: image.id, currentResultId: previous.resultId, outputVersion: 8, batches: historyBatches },
    () => firstPage.promise,
    { nodeId: image.id, currentResultId: selected.resultId, outputVersion: 9, batches: [...historyBatches, batch(3000, [fresh])] },
    signCanvasMedia,
    signCanvasMedia,
    () => secondPage.promise,
  ]);
  const { server, signal, getNodes } = await canvasServerFixture(canvasId, [image]);
  const history = server.loadResults(image.id, signal, { includeHistory: true });
  await flush();
  const firstPageIds = historyOutputs.slice(0, 200).map((row) => row.assetId);
  assert.equal(calls.length, 2);
  assert.deepEqual(body(calls[1]).assetIds, firstPageIds);

  const synchronized = await server.synchronize({ nodeId: image.id, outputs: [fresh] }, signal);
  assert.equal(calls.length, 5);
  assert.equal(synchronized.data.asset.url, '/signed/' + selected.assetId);
  assert.equal(synchronized.data.nodeResults.currentResultId, selected.resultId);

  firstPage.resolve(Response.json({
    assets: firstPageIds.map((assetId) => ({ assetId, available: true, originalUrl: '/history/' + assetId })), materials: [],
  }));
  await flush();
  assert.deepEqual(calls.map((call) => call.options.method ?? 'GET'), ['GET', 'POST', 'GET', 'POST', 'POST', 'POST']);
  assert.deepEqual(calls.filter((call) => call.options.method === 'POST').map(body), [
    { canvasId, assetIds: firstPageIds, materialIds: [] },
    { canvasId, assetIds: [previous.assetId, fresh.assetId], materialIds: [] },
    { canvasId, assetIds: [selected.assetId], materialIds: [] },
    { canvasId, assetIds: [selected.assetId], materialIds: [] },
  ]);
  assert.strictEqual(getNodes()[0], synchronized);

  secondPage.resolve(Response.json({ assets: [{ assetId: selected.assetId, available: false }], materials: [] }));
  const hydrated = await history;
  assert.equal(hydrated.data.canvasNodeState.outputVersion, 9);
  assert.equal(hydrated.data.nodeResults.currentResultId, selected.resultId);
  assert.equal(hydrated.data.assetUnavailable, true);
  assert.equal(hydrated.data.asset.url, undefined);
  assert.equal(hydrated.data.resultAssetViews[selected.assetId].availability, 'missing');
  assert.strictEqual(hydrated.data.resultAssetViews[previous.assetId], synchronized.data.resultAssetViews[previous.assetId]);
  assert.strictEqual(hydrated.data.resultAssetViews[fresh.assetId], synchronized.data.resultAssetViews[fresh.assetId]);
  assert.equal(calls.length, 6);
});

test('签名回执标为不可用时保留权威结果及失败态', async () => {
  const canvasId = uuid(800), image = node('image');
  const selected = output(1, 0, { assetId: uuid(2) });
  const previous = applyCanvasNodeState(image, nodeState(image.id, selected), {
    asset: { availability: 'ready', url: '/old-signature', width: 640, height: 480 },
  });
  const { server, signal } = await canvasServerFixture(canvasId, [previous]);
  const calls = mockFetch([
    { nodeId: image.id, currentResultId: selected.resultId, outputVersion: 1, batches: [batch(3, [selected])] },
    { assets: [{ assetId: selected.assetId, available: false }], materials: [] },
  ]);
  const hydrated = await server.synchronize({ nodeId: image.id, outputs: [selected] }, signal);
  assert.equal(hydrated.data.nodeResults.currentResultId, selected.resultId);
  assert.equal(hydrated.data.assetUnavailable, true);
  assert.equal(hydrated.data.asset.url, undefined);
  const view = hydrated.data.resultAssetViews[selected.assetId];
  assert.equal(view.availability, 'missing');
  assert.equal(view.url, undefined);
  assert.equal(Object.hasOwn(view, 'width'), false);
  assert.equal(Object.hasOwn(view, 'height'), false);
  assert.equal(calls.length, 2);
});

test('首轮签名 HTTP 失败仍应用权威批次并抛出原错误', async () => {
  const canvasId = uuid(800), image = node('image');
  const previous = output(1, 0, { assetId: uuid(11) });
  const fresh = output(2, 0, { assetId: uuid(12) });
  const before = applyCanvasNodeState(image, nodeState(image.id, previous, 8), { asset: { url: '/old-signature' } });
  const { server, signal, getNodes } = await canvasServerFixture(canvasId, [before]);
  const batches = deferred();
  const signingError = { code: 'SIGNATURE_UNAVAILABLE', message: '签名服务不可用' };
  const calls = mockFetch([
    () => batches.promise,
    () => Response.json({ error: signingError }, { status: 503 }),
  ]);
  let rejected = false;
  const task = server.synchronize({ nodeId: image.id, outputs: [fresh] }, signal);
  const failure = assert.rejects(task, { status: 503, ...signingError }).then(() => { rejected = true; });
  await flush();
  assert.equal(calls.length, 2);
  assert.equal(rejected, false);
  assert.strictEqual(getNodes()[0], before);

  batches.resolve(Response.json({ nodeId: image.id, currentResultId: fresh.resultId, outputVersion: 9,
    batches: [batch(100, [previous]), batch(101, [fresh])] }));
  await failure;
  const data = getNodes()[0].data;
  assert.equal(data.canvasNodeState.outputVersion, 9);
  assert.equal(data.nodeResults.currentResultId, fresh.resultId);
  assert.equal(data.asset.assetId, fresh.assetId);
  assert.equal(data.asset.url, undefined);
  assert.equal(data.resultAssetViews[previous.assetId].url, '/old-signature');
  assert.equal(calls.length, 2);
});

test('批次已返回但同步请求取消时不应用权威结果', async () => {
  const canvasId = uuid(800), image = node('image');
  const fresh = output(1, 0, { assetId: uuid(11) });
  const { server, getNodes } = await canvasServerFixture(canvasId, [image]);
  const signing = deferred();
  const calls = mockFetch([
    { nodeId: image.id, currentResultId: fresh.resultId, outputVersion: 1, batches: [batch(100, [fresh])] },
    () => signing.promise,
  ]);
  const controller = new AbortController();
  const task = server.synchronize({ nodeId: image.id, outputs: [fresh] }, controller.signal);
  const failure = assert.rejects(task, { name: 'AbortError' });
  await flush();
  assert.equal(calls.length, 2);
  assert.strictEqual(getNodes()[0], image);
  controller.abort();
  signing.resolve(Response.json({}, { status: 503 }));
  await failure;
  assert.strictEqual(getNodes()[0], image);
  assert.equal(calls.length, 2);
});

test('纯文本完工只读权威批次并保留合法的版本 0', async () => {
  const canvasId = uuid(800), text = node('text');
  const selected = output(1, 0, { text: '服务端正文' });
  const { server, signal } = await canvasServerFixture(canvasId, [text]);
  const calls = mockFetch([{ nodeId: text.id, currentResultId: selected.resultId, outputVersion: 0, batches: [batch(3, [selected])] }]);
  const hydrated = await server.synchronize({ nodeId: text.id, outputs: [selected] }, signal);
  assert.equal(hydrated.data.content, '服务端正文');
  assert.equal(hydrated.data.canvasNodeState.outputVersion, 0);
  assert.equal(hydrated.data.asset, null);
  assert.equal(calls.length, 1);
});

test('切换 409 重读版本并为展开历史中的新候选签名', async () => {
  const canvasId = uuid(800), image = node('image');
  const previous = output(1, 0, { assetId: uuid(11) });
  const candidate = output(2, 0, { assetId: uuid(12) });
  const selected = output(3, 0, { assetId: uuid(13) });
  const extra = output(4, 1, { assetId: uuid(14) });
  const oldBatches = [batch(100, [previous]), batch(101, [candidate])];
  const initial = canvasNodeStateFromBatches(image, { nodeId: image.id, currentResultId: previous.resultId,
    outputVersion: 7, batches: oldBatches });
  const currentBatches = [...oldBatches, batch(102, [selected, extra])];
  const { server, getNodes } = await canvasServerFixture(canvasId, [initial]);
  const calls = mockFetch([
    () => Response.json({ error: { code: 'OUTPUT_VERSION_CONFLICT' } }, { status: 409 }),
    { nodeId: image.id, currentResultId: selected.resultId, outputVersion: 9, batches: currentBatches },
    signCanvasMedia,
  ]);
  await server.select(image.id, candidate.resultId);
  assert.deepEqual(calls.map((call) => call.options.method ?? 'GET'), ['PUT', 'GET', 'POST']);
  assert.equal(body(calls[0]).expectedOutputVersion, 7);
  assert.equal(body(calls[0]).resultId, candidate.resultId);
  assert.deepEqual(body(calls[2]), { canvasId,
    assetIds: [selected.assetId, previous.assetId, candidate.assetId, extra.assetId], materialIds: [] });
  const data = getNodes()[0].data;
  assert.equal(data.canvasNodeState.outputVersion, 9);
  assert.equal(data.nodeResults.currentResultId, selected.resultId);
  assert.equal(data.resultAssetViews[extra.assetId].url, '/signed/' + extra.assetId);
  assert.equal(data.resultAssetViews[candidate.assetId].url, '/signed/' + candidate.assetId);
  assert.equal(data.selectionPending, false);
  assert.match(data.selectionError, /其他窗口变化/);
});

test('upstreamUpdated 读取当前结果的 usedInputs，同时检查结果身份与 outputVersion 0', () => {
  const previous = output(2, 0, { text: '正文' });
  const source = applyCanvasNodeState(node('text'), nodeState('text', previous, 0));
  const used = [{ nodeId: source.id, resultId: previous.resultId, outputVersion: 0 }];
  const target = applyCanvasNodeState(node('image'), nodeState('image', output(4, 0, { assetId: uuid(3) }), 1, used));
  const graph = [{ source: source.id, target: target.id }];
  assert.equal(getCanvasUpstreamUpdates([source, target], graph).upstreamUpdatedIds.size, 0);
  const changed = applyCanvasNodeState(source, nodeState(source.id, previous, 1));
  assert.deepEqual([...getCanvasUpstreamUpdates([changed, target], graph).upstreamUpdatedIds], [target.id]);
  assert.equal(getCanvasUpstreamUpdates([changed, target], []).upstreamUpdatedIds.size, 0);
});

test('四节点使用单次原生执行，配音省略纯上游台词，纯文本连接保留视频正常时长', async () => {
  const t = node('text', 't', { content: '  读一次  ' });
  let nodes = [t, node('image', 'i'), node('audio', 'a'), node('video', 'v')];
  nodes = connectTextToAudio(nodes, { source: 't', target: 'a' });
  nodes = connectCanvasVideo(nodes, { source: 't', target: 'v' });
  const select = (id) => nodes.find((item) => item.id === id);
  const videoCapabilities = { capabilitiesVersion: 'cap:1', modes: [{ mode: 'text_to_video', supported: true,
    parameters: { durations: [4, 6, 8], referenceDurations: [8], generateAudio: true } }] };
  const payload = [
    buildCanvasExecution(select('t'), nodes, { model, prompt: '  指令  ' }),
    buildCanvasExecution(select('i'), nodes, { model, prompt: '提示词', capabilities: imageSpec(4, ['generate']),
      params: { count: 4, ratio: '16:9', resolution: '2K' } }),
    buildCanvasExecution(select('a'), nodes, { model, prompt: select('a').data.prompt, capabilities: { pitch: { min: -1, max: 1 } }, params: { voiceRef: uuid(9), pitch: 0 } }),
    buildCanvasExecution(select('v'), nodes, { model, capabilities: videoCapabilities, params: { refMode: 'text_to_video', duration: 6, soundEnabled: false } }),
  ];
  assert.deepEqual(payload.map((input) => input.operation), ['text.generate', 'image.generate', 'audio.generate', 'video.generate']);
  const wire = [execution(uuid(1), 't', 'queued', 'text.generate'), execution(uuid(2), 'i', 'queued', 'image.generate'),
    execution(uuid(3), 'a', 'queued', 'audio.generate'), execution(uuid(4), 'v', 'queued', 'video.generate')];
  const calls = mockFetch(wire);
  await Promise.all(payload.map((input, index) => api.apiCreateCanvasExecution(uuid(10), {
    ...input, nodeId: ['t', 'i', 'a', 'v'][index], baseRevision: 0, expectedOutputVersion: 0, requestId: uuid(9),
  })));
  assert.equal(calls.every((call) => call.url === `/api/v1/canvases/${uuid(10)}/executions` && call.options.method === 'POST'), true);
  assert.deepEqual(body(calls[0]).parameters, { prompt: '  指令  ' });
  assert.deepEqual(body(calls[1]).parameters, { prompt: '提示词', n: 4, size: '2K', aspectRatio: '16:9', async: true });
  assert.deepEqual(body(calls[2]).parameters, { voiceRef: uuid(9), parameters: { pitch: 0 } });
  assert.deepEqual(body(calls[3]).parameters, { mode: 'text_to_video', durationSeconds: 6, generateAudio: false });
  assert.equal(body(calls[3]).expectedCapabilitiesVersion, 'cap:1');
  const authored = buildCanvasExecution(select('a'), nodes, { model, prompt: '  导语  \n' + select('a').data.prompt, params: { voiceRef: uuid(9) } });
  assert.equal(authored.parameters.text, '  导语  ');
});

test('画布图片数量检查上下界，单张执行省略 n，编辑的异步声明不影响生成', () => {
  const target = node('image');
  const generate = (capabilities, count) => buildCanvasExecution(target, [target], {
    model, prompt: '提示词', capabilities, params: { count, ratio: '1:1', resolution: '4K' },
  });
  const many = imageSpec(3, ['edit']);
  assert.deepEqual(generate(many, 1).parameters, { prompt: '提示词', n: 1 });
  assert.deepEqual(generate(many, 3).parameters, { prompt: '提示词', n: 3 });
  for (const invalid of [0, 1.5, 4]) assert.deepEqual(generate(many, invalid).parameters, { prompt: '提示词' });
  assert.deepEqual(generate(imageSpec(1, ['generate']), 1).parameters, { prompt: '提示词', async: true });
  assert.throws(() => generate(null, 1), /请选择可用的图片模型/);
});

test('二次编辑请求保留视频 0 秒并明确目标，恢复和取消查询原 executionId', async () => {
  const id = uuid(4), canvasId = uuid(10);
  const frame = buildCanvasVideoEdit({ mode: 'frame_extract', timestamp: 0 }, 'frame-target');
  const trim = buildCanvasVideoEdit({ mode: 'trim', start_time: 0, end_time: 20.5 }, 'trim-target');
  const views = [
    execution(id, 'v', 'succeeded', 'video.extract_frame', { targetNodeId: 'frame-target' }),
    execution(id, 'v', 'queued', 'video.trim', { targetNodeId: 'trim-target' }),
    execution(id, 'i', 'succeeded', 'image.transform'),
    execution(id, 'i', 'queued', 'image.edit'),
    execution(id, 'i', 'queued', 'image.generate'),
    execution(id, 't', 'cancelled', 'text.generate'),
    execution(id, 't', 'succeeded', 'text.generate'),
  ];
  const calls = mockFetch(views);
  const send = (nodeId, value) => api.apiCreateCanvasExecution(canvasId, { ...value, requestId: uuid(1), nodeId, baseRevision: 0, expectedOutputVersion: 0 });
  await send('v', frame);
  await send('v', trim);
  await send('i', { operation: 'image.transform', parameters: { sourceAssetId: uuid(2), assetId: uuid(3) } });
  const masked = { operation: 'image.edit', parameters: { imageAssetId: uuid(2), prompt: '重绘', maskAssetId: uuid(3) } };
  await send('i', masked);
  await api.apiRecoverCanvasExecution(canvasId, id, { requestId: uuid(1) });
  await api.apiCancelCanvasExecution(canvasId, id, { requestId: uuid(1) });
  const settled = await readKnownCanvasExecution(canvasId, id, api.apiGetCanvasExecution, (view) => view.status);
  assert.equal(settled, 'succeeded');
  assert.deepEqual(body(calls[0]).parameters, { targetNodeId: 'frame-target', timestampSeconds: 0 });
  assert.deepEqual(body(calls[1]).parameters, { targetNodeId: 'trim-target', startSeconds: 0, endSeconds: 20.5 });
  assert.equal(body(calls[2]).modelRef, undefined);
  assert.deepEqual(body(calls[2]).parameters, { sourceAssetId: uuid(2), assetId: uuid(3) });
  assert.deepEqual(body(calls[3]), { requestId: uuid(1), nodeId: 'i', baseRevision: 0, expectedOutputVersion: 0, ...masked });
  assert.equal(calls[4].url, `/api/v1/canvases/${canvasId}/executions/${id}/recover`);
  assert.equal(calls[5].url, `/api/v1/canvases/${canvasId}/executions/${id}/cancel`);
  assert.equal(calls[6].options.method, undefined);
  assert.equal(needsCanvasExecutionRead(views[0], null, [node('video', 'v')]), true);
});

test('共享投影只接受允许字段，按可见当前资产签发，匿名请求不携带 Cookie', async () => {
  const token = 'a'.repeat(43), image = node('image', 'item-1');
  const results = [output(1, 0, { assetId: uuid(3) }), output(2, 1, { assetId: uuid(4) })];
  const document = serializeCanvasDocument([image]);
  document.records[0].props = { nodeType: 'image', width: 360, height: 240 };
  const payload = { title: '公开画布', document, nodeStates: [{ nodeId: image.id, currentResultId: results[1].resultId, outputs: results }] };
  assert.doesNotThrow(() => assertCanvasSharePrivacy(payload));
  assert.equal(readCanvasShareDocument(payload).nodes[0].data.assetId, uuid(4));
  const leaked = structuredClone(payload);
  leaked.document.records[0].props.parameters = { apiKey: 'private-test' };
  assert.throws(() => assertCanvasSharePrivacy(leaked));
  const leakedState = structuredClone(payload);
  leakedState.nodeStates[0].usedInputs = [];
  assert.throws(() => assertCanvasSharePrivacy(leakedState));
  const calls = mockFetch([payload, { assetId: uuid(4), url: 'https://cos.example/a', expiresIn: 300 },
    { enabled: false, token: null }, { enabled: true, token }]);
  await api.apiGetSharedCanvas(token);
  await api.apiGetSharedCanvasAsset(token, uuid(4));
  await api.apiGetCanvasShareStatus(uuid(5));
  await api.apiUpdateCanvasShare(uuid(5), { requestId: uuid(6), enabled: true });
  assert.equal(calls[0].options.credentials, 'omit');
  assert.equal(calls[1].url, `/api/v1/canvas-shares/${token}/assets/${uuid(4)}`);
  assert.equal(calls[1].options.credentials, 'omit');
  assert.equal(calls[3].options.method, 'PUT');
  assert.deepEqual(body(calls[3]), { requestId: uuid(6), enabled: true });
});

test('既有分享按钮按会话切换文案和事件，克隆只 POST 一次并按 operationId 跳转', async () => {
  const token = 'b'.repeat(43), identity = { userId: 'user-1', sessionId: 'session-1' };
  const calls = [];
  const view = await hookFixture('../../src/components/canvas/UseCanvasShareImport.js', 'useCanvasShareImport', {
    apiGetSessionIdentity: async () => identity,
    apiImportSharedCanvas: async (value, opts) => { calls.push([value, opts.requestId]); return { operationId: uuid(2) }; },
    completeCanvasOperation: api.completeCanvasOperation,
    getAuthSessionGeneration: request.getAuthSessionGeneration,
    setAuthSession: request.setAuthSession,
    showGlobalToast(message) { assert.fail(message); },
  });
  const reads = mockFetch([{ status: 'succeeded', result: { projectId: uuid(3), canvasId: uuid(4) } }]);
  let target;
  window.location = { assign(pathname) { target = pathname; } };
  assert.equal(view.render(token).signedIn, false);
  await flush();
  const signed = view.render(token);
  assert.equal(signed.signedIn, true);
  await Promise.all([signed.clone(), signed.clone()]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], token);
  assert.equal(reads[0].url, `/api/v1/canvas-operations/${uuid(2)}`);
  assert.equal(target, `/workspace/canvas/${uuid(4)}`);
  view.unmount();
  const source = await readFile(new URL('../src/pages/SharedCanvasPage.jsx', import.meta.url), 'utf8');
  const { code } = await transformWithOxc(source, 'SharedCanvasPage.jsx', { jsx: { runtime: 'classic' } });
  assert.match(code, /shareActionLabel: clone\.signedIn \? .克隆到我的画布. : .复制链接./);
  assert.match(code, /onCopy: clone\.signedIn \? clone\.clone : copy/);
});

test('已受理复制在查询断开后只读取原 operationId', async () => {
  const requests = [];
  const pending = new Map();
  const accepted = async (requestId) => { requests.push(requestId); return { operationId: uuid(20) }; };
  const response = mockFetch([() => { throw new Error('disconnected'); }, { status: 'succeeded', result: { projectId: uuid(21), canvasId: uuid(22) } }]);
  await assert.rejects(api.completeCanvasOperation(pending, 'copy', accepted), /disconnected/);
  const result = await api.completeCanvasOperation(pending, 'copy', accepted);
  assert.equal(result.canvasId, uuid(22));
  assert.equal(requests.length, 1);
  assert.deepEqual(response.map((call) => call.url), Array(2).fill(`/api/v1/canvas-operations/${uuid(20)}`));
});

test('可移植文件保留候选、选中项、独立媒体位置和连线，导入按新资产身份登记', async () => {
  const first = output(21, 0, { assetId: uuid(1) });
  const second = output(22, 1, { assetId: uuid(2) });
  const text = node('text', 't', { content: '正文' });
  const image = node('image', 'i', { secondary: { assetId: uuid(2) }, textSourceIds: ['t'] });
  const t1 = applyCanvasNodeState(image, nodeState('i', second, 4), { batches: [batch(23, [first, second])] });
  const sign = [];
  const exported = await serializeCanvasFile([text, t1], '可移植', {
    fetchMedia: async () => inline(), encode: async () => bytes,
    signAsset: (assetId) => { sign.push(assetId); return `https://cos.example/${assetId}?signature=redacted`; },
  });
  assert.doesNotMatch(exported, /https?:|blob:|data:|signature|50000000/);
  const parsed = parseCanvasFile(exported);
  assert.equal(parsed.document.businessBindings.length, 1);
  assert.deepEqual(parsed.inputs[0].path, ['secondary']);
  assert.deepEqual(parsed.results.find((item) => item.nodeId === 'i').current, [0, 1]);
  assert.deepEqual(parsed.results.find((item) => item.nodeId === 'i').batches[0].outputs.map((out) => out.index), [0, 1]);
  assert.equal(sign.length, 2);
  const uploads = [];
  const imported = await prepareCanvasFileImport(parsed, async (file, type) => {
    assert.equal(file.type, 'image/png');
    assert.equal(type, 'image');
    const assetId = uuid(101 + uploads.length);
    uploads.push(assetId);
    return { assetId, asset_type: 'image', url: 'blob:local-runtime' };
  });
  const ref = imported.find((item) => item.id === 'i');
  assert.equal(ref.data.secondary.assetId, uploads[0]);
  assert.equal(ref.data.canvasPendingResult.length, 2);
  assert.equal(ref.data.canvasPendingResult.at(-1).value.assetId, uploads[0]);
  assert.equal(imported.find((item) => item.id === 't').data.content, '正文');
});

test('私有救稿去重核对所有权，403 仅续签同一资产一次，对非 404 故障不误判权限', async () => {
  const one = uuid(1), granted = uuid(2);
  const rows = [output(1, 0, { assetId: one }), output(2, 1, { assetId: granted })];
  const i = applyCanvasNodeState(node('image', 'i', { secondary: { assetId: one } }), nodeState('i', rows[0], 1),
    { batches: [batch(3, rows)] });
  const owners = [], signatures = [], omitted = [];
  let attempts = 0;
  const file = await serializeCanvasFile([i], '恢复', {
    canExportAsset: (assetId) => { owners.push(assetId); return assetId !== granted; },
    onOmitted: (assetId) => omitted.push(assetId),
    signAsset: (assetId) => { signatures.push(assetId); return `https://cos.example/renewed/${assetId}`; },
    fetchMedia: async () => (++attempts === 1 ? new Response('', { status: 403 }) : inline()),
    encode: async () => bytes,
  });
  assert.deepEqual(owners.sort(), [one, granted].sort());
  assert.deepEqual(signatures, [one, one]);
  assert.deepEqual(omitted, [granted]);
  assert.equal(parseCanvasFile(file).results[0].batches[0].outputs.length, 1);
  await assert.rejects(serializeCanvasFile([i], '恢复', { canExportAsset() { throw error(503, 'UNAVAILABLE'); } }), { status: 503 });
});

test('公开文件从同一分享批次嵌入全部授权候选，不持久化签名', async () => {
  const raw = { engine: 'xyflow', engineVersion: '12.11.2', schemaVersion: 1, viewport: { x: 0, y: 0, zoom: 1 },
    records: [{ id: 'item-1', type: 'free-canvas-node', x: 0, y: 0, props: { nodeType: 'image' } }], businessBindings: [] };
  const outputs = [output(1, 0, { assetId: uuid(3) }), output(2, 1, { assetId: uuid(4) })];
  const payload = { title: '公开画布', document: raw, nodeStates: [{ nodeId: 'item-1', currentResultId: outputs[1].resultId, outputs }] };
  const sign = [];
  const file = await serializeSharedCanvasFile(payload, readCanvasShareDocument(payload), {
    signAsset: (id) => { sign.push(id); return `https://cos.example/${id}`; }, fetchMedia: async () => inline(), encode: async () => bytes,
  });
  assert.deepEqual(sign, [uuid(3), uuid(4)]);
  assert.doesNotMatch(file, /https?:|blob:|data:|50000000/);
  assert.deepEqual(parseCanvasFile(file).results[0].current, [0, 1]);
});

test('确证服务不可用保留错误并允许显式重试，失联保留未知且拒绝重发', async () => {
  const canvasId = uuid(72), taskId = uuid(73);
  const views = [error(503, 'CANVAS_TEXT_UNAVAILABLE'), execution(taskId, 'text', 'succeeded', 'text.generate'), error(503, 'CANVAS_UNAVAILABLE')];
  let nodes = [node('text')];
  let submissions = 0;
  let listReads = 0;
  const details = [];
  let settled;
  const fixture = await hookFixture('../../src/components/canvas/UseCanvasExecutions.js', 'useCanvasExecutions', {
    SMART_UPSCALE_SCENE, isUnsupportedScene, resolvePublicErrorMessage,
    useLayoutEffect: (effect) => effect(), ACTIVE: ACTIVE_CANVAS_EXECUTIONS, SUCCESS: SUCCESSFUL_CANVAS_EXECUTIONS,
    isCanvasExecutionSubmissionUnknown, needsCanvasExecutionRead, readKnownCanvasExecution,
    getAuthRequestSignal: (signal) => signal, getCanvasDirectUpstreamIds: () => [],
    apiListCanvasExecutions: async () => ({ items: listReads++ ? [execution(uuid(99), 'text', 'succeeded', 'text.generate')] : [] }),
    apiGetCanvasExecution: async (_, id) => { details.push(id); return execution(id, 'text', 'partial', 'text.generate'); },
    apiCreateCanvasExecution: async () => {
      const outcome = views[submissions++];
      if (outcome instanceof Error) throw outcome;
      return outcome;
    },
    showGlobalToast: () => {},
  });
  const run = fixture.render({ canvasId, ready: true, getNodes: () => nodes, setNodes: (update) => { nodes = update(nodes); },
    dispatch: (nodeId, send) => send({ baseRevision: 0, expectedOutputVersion: 0 }),
    synchronize: async (value) => { settled = value.executionId; }, cancelPendingClicks: () => {},
  });
  const payload = { operation: 'text.generate', parameters: { prompt: '单轮' } };
  await assert.rejects(() => run.start('text', payload), { code: 'CANVAS_TEXT_UNAVAILABLE', status: 503, message: '画布任务失败' });
  assert.equal(nodes[0].data.canvasExecution.status, 'failed');
  assert.equal(nodes[0].data.generationError, '画布任务失败');
  await run.start('text', payload, { wait: true });
  assert.equal(settled, taskId);
  await run.control('text', 'read');
  assert.deepEqual(details, [taskId]);
  assert.equal(nodes[0].data.canvasExecution.status, 'partial');
  await assert.rejects(() => run.start('text', payload), /CANVAS_UNAVAILABLE/);
  assert.equal(nodes[0].data.canvasExecution.status, 'submissionUnknown');
  await run.control('text', 'read');
  assert.equal(nodes[0].data.canvasExecution.executionId, undefined);
  await assert.rejects(() => run.start('text', payload), /核对当前节点/);
  assert.equal(submissions, 3);
  assert.equal(isCanvasExecutionSubmissionUnknown(true, new TypeError('network')), true);
  assert.equal(isCanvasExecutionSubmissionUnknown(false, new TypeError('network')), false);
  fixture.unmount();
});

async function canvasPollingFixture(t, nodeType) {
  const canvasId = uuid(800);
  let nodes = [node(nodeType), node('text', 'other')];
  const timers = new Map(), toasts = [], synchronized = [];
  const fixture = await hookFixture('../../src/components/canvas/UseCanvasExecutions.js', 'useCanvasExecutions', {
    SMART_UPSCALE_SCENE, isUnsupportedScene, resolvePublicErrorMessage,
    useLayoutEffect: (effect) => effect(), ACTIVE: ACTIVE_CANVAS_EXECUTIONS, SUCCESS: SUCCESSFUL_CANVAS_EXECUTIONS,
    isCanvasExecutionSubmissionUnknown, needsCanvasExecutionRead, readKnownCanvasExecution, getCanvasDirectUpstreamIds,
    apiCreateCanvasExecution: api.apiCreateCanvasExecution, apiGetCanvasExecution: api.apiGetCanvasExecution,
    apiRecoverCanvasExecution: api.apiRecoverCanvasExecution, buildCanvasExecution,
    apiListCanvasExecutions: api.apiListCanvasExecutions, getAuthRequestSignal: (signal) => signal,
    showGlobalToast: (message, type, options) => toasts.push({ message, type, action: options?.action }),
    dispatchCanvasAssetsChanged: () => {},
    setTimeout: (callback, delay) => {
      const timer = Symbol();
      timers.set(timer, { callback, delay });
      return timer;
    },
    clearTimeout: (timer) => timers.delete(timer),
  });
  t.after(fixture.unmount);
  const getNodes = () => nodes;
  const runner = fixture.render({ canvasId, ready: true, getNodes, setNodes: (apply) => { nodes = apply(nodes); },
    dispatch: (_nodeId, send, { signal }) => send({ baseRevision: 0, expectedOutputVersion: 0 }, signal),
    synchronize: async (value) => { synchronized.push(value.executionId); }, cancelPendingClicks: () => {},
  });
  const poll = async (delay) => {
    assert.equal(timers.size, 1);
    const [[timer, scheduled]] = timers;
    assert.equal(scheduled.delay, delay);
    timers.delete(timer);
    scheduled.callback();
    await flush();
  };
  return { canvasId, getNodes, runner, poll, timers, toasts, synchronized, unmount: fixture.unmount };
}

test('画布配音错配和并发限制在原节点显示，已受理的策略拒绝不再提交', async t => {
  const errorResponse = (code, status) => () => Response.json({ error: { code, message: code } }, { status });
  const queued = execution(uuid(1), 'audio', 'queued', 'audio.generate');
  const calls = mockFetch([{ items: [] }, errorResponse('VOICE_NOT_FOUND', 404), errorResponse('AUDIO_CONCURRENCY_LIMIT', 429),
    errorResponse('PROVIDER_DISABLED', 409),
    queued, { ...queued, status: 'failed', errorCode: 'CUSTOM_PROVIDER_DISABLED', errorMessage: 'CUSTOM_PROVIDER_DISABLED' }]);
  const { runner, poll, toasts, getNodes } = await canvasPollingFixture(t, 'audio');
  const input = { nodeId: 'audio', prompt: '你好', model: 'custom:model:' + uuid(2), params: { voiceRef: uuid(3) } };
  for (const expected of [/音色.*配音模型/, /配音并发.*上限/, /^此服务商已停用$/]) {
    await runner.generate(input);
    assert.match(getNodes()[0].data.generationError, expected);
    assert.equal(toasts.at(-1).message, getNodes()[0].data.generationError);
    assert.equal(getNodes()[0].data.submissionLocked, false);
  }
  await runner.generate(input);
  assert.equal(getNodes()[0].data.generating, true);
  await poll(400);
  assert.equal(getNodes()[0].data.generating, false);
  assert.equal(getNodes()[0].data.generationError, '自定义服务商入口已关闭');
  assert.equal(toasts.at(-1).message, '自定义服务商入口已关闭');
  assert.deepEqual(calls.map(call => call.options.method ?? 'GET'), ['GET', 'POST', 'POST', 'POST', 'POST', 'GET']);
});

test('画布按直连顺序报告首个未就绪节点，上传中的素材优先于已有或缺失的结果', async t => {
  const calls = mockFetch([{ items: [] }]);
  const { runner, getNodes, toasts } = await canvasPollingFixture(t, 'video');
  const [target, text] = getNodes();
  const image = node('image', 'photo', { label: '  主角  ', asset: { uploadStatus: 'uploading' } });
  getNodes().push(image);
  target.data.videoSourceIds = [image.id, text.id];
  const input = { nodeId: target.id, prompt: '城市', model, params: { refMode: 'full' },
    capabilities: { capabilitiesVersion: 'v1', modes: [{ mode: 'full', supported: true, parameters: {} }] } };
  await runner.generate(input);
  image.data.canvasNodeState = nodeState(image.id, output(1, 0, { assetId: uuid(2) }));
  await runner.generate(input);
  target.data.videoSourceIds = [text.id, image.id];
  text.data.label = '  剧本  ';
  await runner.generate(input);
  target.data.videoSourceIds = [image.id, text.id];
  image.data.asset = { asset_id: uuid(2) };
  text.data.label = '  ';
  text.data.canvasPendingResult = [];
  await runner.generate(input);
  assert.deepEqual(toasts.map(toast => toast.message), [
    '上游节点「主角」素材正在上传，请等待上传完成',
    '上游节点「主角」素材正在上传，请等待上传完成',
    '请先为上游节点「剧本」输入内容、上传素材或生成结果，或断开该连线',
    '请先为上游节点「文本」输入内容、上传素材或生成结果，或断开该连线',
  ]);
  assert.equal(getNodes()[0].data.canvasExecution, undefined);
  assert.deepEqual(calls.map(call => call.options.method ?? 'GET'), ['GET']);
});

test('画布上游图片替换上传时，即使已有当前结果也拦截下游生成', async t => {
  const calls = mockFetch([{ items: [] }]);
  const { runner, getNodes, toasts } = await canvasPollingFixture(t, 'video');
  const image = applyCanvasNodeState(node('image', 'photo', { label: '主角' }),
    nodeState('photo', output(1, 0, { assetId: uuid(2) })));
  image.data.pendingCanvasUpload = { asset: { uploadStatus: 'uploading' } };
  getNodes().push(image);
  getNodes()[0].data.videoSourceIds = [image.id];
  await runner.generate({ nodeId: 'video', prompt: '城市', model, params: { refMode: 'full' },
    capabilities: { capabilitiesVersion: 'v1', modes: [{ mode: 'full', supported: true, parameters: {} }] } });
  assert.deepEqual(toasts.map(toast => toast.message), ['上游节点「主角」素材正在上传，请等待上传完成']);
  assert.deepEqual(calls.map(call => call.options.method ?? 'GET'), ['GET']);
});

test('画布空上游按类型点名，展开面板在参数校验和提交前收到错误', async t => {
  const calls = mockFetch([{ items: [] }]);
  const { runner, getNodes, toasts } = await canvasPollingFixture(t, 'video');
  const rejected = [];
  for (const [type, name] of [['image', '图片'], ['video', '视频'], ['audio', '音频']]) {
    const source = node(type, 'source-' + type, { label: '' });
    getNodes().push(source);
    getNodes()[0].data.referenceInputs = [{ sourceId: source.id, slot: 0 }];
    await runner.generate({ nodeId: 'video', onRejected: message => rejected.push(message) });
    assert.equal(rejected.at(-1), `请先为上游节点「${name}」输入内容、上传素材或生成结果，或断开该连线`);
  }
  assert.deepEqual(toasts, []);
  assert.deepEqual(calls.map(call => call.options.method ?? 'GET'), ['GET']);
});

test('画布直连文本待保存即可提交，不递归拦截空节点，服务端 409 仍生效', async t => {
  const calls = mockFetch([{ items: [] },
    () => Response.json({ error: { code: 'UPSTREAM_RESULT_REQUIRED', message: 'UPSTREAM_RESULT_REQUIRED' } }, { status: 409 })]);
  const { runner, getNodes, toasts } = await canvasPollingFixture(t, 'video');
  const nodes = getNodes();
  nodes.push(node('text', 'indirect'));
  nodes[1].data.textSourceIds = ['indirect'];
  nodes[1] = stageCanvasResult(nodes[1], { text: '雨后街景' });
  nodes[0].data.videoSourceIds = [nodes[1].id];
  await runner.generate({ nodeId: 'video', model, params: { refMode: 'full' },
    capabilities: { capabilitiesVersion: 'v1', modes: [{ mode: 'full', supported: true, parameters: {} }] } });
  assert.deepEqual(calls.map(call => call.options.method ?? 'GET'), ['GET', 'POST']);
  assert.equal(body(calls[1]).parameters.mode, 'full');
  assert.equal(toasts.at(-1).message, '连接的上游节点需要先选择一个结果');
});

test('画布视频提交前拒绝缺少视觉伴随的音频及超额媒体，文本不占媒体名额', async t => {
  const calls = mockFetch([{ items: [] }, execution(uuid(1), 'video', 'queued', 'video.generate')]);
  const { runner, getNodes, toasts } = await canvasPollingFixture(t, 'video');
  const nodes = getNodes();
  nodes[1] = applyCanvasNodeState(nodes[1], nodeState('other', output(2, 0, { text: '远景' })));
  nodes.push(applyCanvasNodeState(node('audio'), nodeState('audio', output(3, 0, { assetId: uuid(4) }))),
    applyCanvasNodeState(node('image'), nodeState('image', output(5, 0, { assetId: uuid(6) }))));
  nodes[0].data.videoSourceIds = ['other', 'audio'];
  const parameters = { maxInputs: 2, referenceAudioRequiresVisual: true };
  const input = { nodeId: 'video', prompt: '城市', model: 'onelink:model:' + uuid(2), params: { refMode: 'full' },
    capabilities: { capabilitiesVersion: 'v1', modes: [{ mode: 'full', supported: true, parameters }] } };
  await runner.generate(input);
  assert.match(toasts.at(-1).message, /参考图或参考视频/);
  parameters.referenceAudioRequiresVisual = false;
  assert.equal(buildCanvasExecution(nodes[0], nodes, input).operation, 'video.generate');
  parameters.referenceAudioRequiresVisual = true;
  nodes[0].data.videoSourceIds.push('image');
  parameters.maxInputs = 1;
  await runner.generate(input);
  assert.match(toasts.at(-1).message, /参考素材总数/);
  assert.deepEqual(calls.map(call => call.options.method ?? 'GET'), ['GET']);
  parameters.maxInputs = 2;
  await runner.generate(input);
  assert.deepEqual(calls.map(call => call.options.method ?? 'GET'), ['GET', 'POST']);
  assert.equal(body(calls[1]).operation, 'video.generate');
  assert.equal(body(calls[1]).parameters.mode, 'full');
  assert.equal(body(calls[1]).expectedCapabilitiesVersion, 'v1');
});

test('画布视频过期只刷新一次，提交未知不提供恢复，结果保存失败只恢复原执行', async t => {
  const id = uuid(1);
  const failed = execution(id, 'video', 'failed', 'video.generate',
    { errorCode: 'VIDEO_MATERIALIZATION_FAILED', canRecover: true });
  const unknown = execution(uuid(2), 'video', 'unknown', 'video.generate', { errorCode: 'VIDEO_SUBMISSION_UNKNOWN' });
  const calls = mockFetch([{ items: [] }, () => Response.json({ error: { code: 'VIDEO_CAPABILITIES_STALE', message: 'VIDEO_CAPABILITIES_STALE' } }, { status: 409 }),
    failed, { ...failed, status: 'succeeded', errorCode: null, canRecover: false }, unknown]);
  const { runner, canvasId, toasts, getNodes, synchronized } = await canvasPollingFixture(t, 'video');
  let reloads = 0;
  const input = { nodeId: 'video', prompt: '风景', model: 'custom:model:' + uuid(3), params: { refMode: 'text_to_video' },
    capabilities: { capabilitiesVersion: 'v1', modes: [{ mode: 'text_to_video', supported: true, parameters: {} }] },
    onStaleCapabilities: () => { reloads++; } };
  await runner.generate(input);
  assert.equal(reloads, 1);
  assert.match(toasts.at(-1).message, /视频模型能力已更新.*核对/);
  assert.equal(calls.length, 2);
  await runner.generate({ ...input, capabilities: { ...input.capabilities, capabilitiesVersion: 'v2' } });
  assert.equal(body(calls[2]).expectedCapabilitiesVersion, 'v2');
  assert.match(getNodes()[0].data.generationError, /视频结果保存失败/);
  assert.equal(toasts.at(-1).action.label, '恢复原任务');
  await toasts.at(-1).action.onClick();
  assert.equal(calls[3].url, `/api/v1/canvases/${canvasId}/executions/${id}/recover`);
  assert.deepEqual(synchronized, [id]);
  await runner.generate(input);
  assert.match(toasts.at(-1).message, /视频提交结果待确认.*勿重复发送/);
  assert.equal(toasts.at(-1).action, undefined);
  await runner.control('video', 'recover');
  assert.equal(calls.length, 5);
});

test('画布图片编辑提交动态拒绝时保留错误码，停止于单次 POST 并交编辑器反馈', async (t) => {
  const code = 'SCENE_CUSTOM_PROVIDER_UNSUPPORTED';
  const message = '服务商不支持当前场景';
  const imageAssetId = uuid(1), maskAssetId = uuid(2);
  const commands = [
    { operation: SMART_UPSCALE_SCENE, parameters: { imageAssetId, size: '4K' } },
    { operation: 'image.edit', parameters: { imageAssetId, maskAssetId, prompt: '重绘' } },
    { operation: 'image.edit', parameters: { imageAssetId, maskAssetId, prompt: '消除' } },
    { operation: OUTPAINT_SCENE, parameters: { imageAssetId, prompt: '扩图',
      geometry: { left: 32, top: 0, right: 0, bottom: 0 } } },
  ];
  const reject = () => Response.json({ error: { code, message: '服务商不支持当前场景', requestId: uuid(3) } }, { status: 409 });
  const requests = mockFetch([{ items: [] }, ...commands.map(() => reject)]);
  const { canvasId, getNodes, runner, timers, toasts, synchronized } = await canvasPollingFixture(t, 'image');
  for (const command of commands) {
    const previous = requests.length;
    await assert.rejects(runner.start('image', command, { wait: true }), {
      code, status: 409, requestId: uuid(3),
    });
    assert.equal(requests.length, previous + 1);
    const call = requests.at(-1);
    assert.equal(call.url, '/api/v1/canvases/' + canvasId + '/executions');
    assert.equal(call.options.method, 'POST');
    assert.equal(body(call).operation, command.operation);
    assert.deepEqual(body(call).parameters, command.parameters);
    assert.equal(body(call).modelRef, undefined);
    assert.equal(getNodes()[0].data.canvasExecution.status, 'failed');
    assert.equal(getNodes()[0].data.submissionLocked, false);
    assert.equal(getNodes()[0].data.generationError, message);
  }
  assert.equal(timers.size, 0);
  assert.deepEqual(toasts, []);
  assert.deepEqual(synchronized, []);
});

test('等待画布图片编辑结果时保留场景终态拒绝码和节点提示，编辑器独立反馈', async (t) => {
  const code = 'SCENE_CUSTOM_PROVIDER_UNSUPPORTED';
  const message = '服务商不支持当前场景';
  const parameters = { imageAssetId: uuid(1), prompt: '扩图', geometry: { left: 32, top: 0, right: 0, bottom: 0 } };
  const failed = execution(uuid(3), 'image', 'failed', OUTPAINT_SCENE, {
    errorCode: code, errorMessage: '服务商不支持当前场景',
  });
  const requests = mockFetch([{ items: [] }, failed]);
  const { getNodes, runner, timers, toasts, synchronized } = await canvasPollingFixture(t, 'image');
  await assert.rejects(runner.start('image', { operation: OUTPAINT_SCENE, parameters }, { wait: true }), { code, message });
  assert.equal(getNodes()[0].data.generationError, message);
  assert.deepEqual(requests.map(({ options }) => options.method ?? 'GET'), ['GET', 'POST']);
  assert.equal(timers.size, 0);
  assert.deepEqual(toasts, []);
  assert.deepEqual(synchronized, []);
});

test('普通工作区和画布详情共用 OneLinkAI 配置入口，权限变化与卸载清理监听', async (t) => {
  const source = await readFile(new URL('../src/pages/Home.jsx', import.meta.url), 'utf8');
  const effect = source.match(/  useEffect\(\(\) => \{\n    const openOneLink = [\s\S]*?\n  \}, \[closeApiConfig\]\);/)?.[0];
  assert.ok(effect);
  let config = null;
  const close = () => { config = null; };
  const attach = new Function('useEffect', 'OPEN_ONELINK_CONFIG_EVENT', 'hasAuthSession',
    'setApiConfigRequest', 'closeApiConfig', effect);
  let detach;
  t.after(() => { detach?.(); request.clearAuthSession(); });
  attach((subscribe) => { detach = subscribe(); }, OPEN_ONELINK_CONFIG_EVENT, request.hasAuthSession,
    (value) => { config = value; }, close);
  request.clearAuthSession();
  openOneLinkConfig();
  assert.equal(config, null);
  request.setAuthSession({ userId: 'canvas-user' });
  openOneLinkConfig();
  assert.deepEqual(config, { initialProviderId: 'onelink' });
  request.clearAuthSession();
  assert.equal(config, null);
  detach();
  request.setAuthSession({ userId: 'canvas-user' });
  openOneLinkConfig();
  assert.equal(config, null);

  assert.match(source, /const apiConfigModal = <ApiConfigModal open=\{apiConfigOpen\} initialProviderId=\{apiConfigRequest\?\.initialProviderId\}/);
  assert.match(source, /const CanvasPage = lazy\(\(\) => import\('\.\/CanvasPage'\)\)/);
  assert.match(source, /if \(canvasRouteId\) \{\s*return <><Suspense fallback=\{pageLoadingFallback\}>\s*<CanvasPage [\s\S]*?\/>\s*<\/Suspense>\{apiConfigModal\}\{assetOverlays\}<\/>/);
  assert.match(source, /return <>\{workspace\}\{apiConfigModal\}<\/>/);
  assert.match(source, /if \(key === 'api'\) \{[\s\S]*?setApiConfigRequest\(\{\}\);/);
});

test('轮询仅更新时间时复用原节点数组，结果身份、顺序和长度变化才更新', async (t) => {
  const taskId = uuid(1);
  const first = output(11, 0, { assetId: uuid(21) });
  const second = output(12, 1, { assetId: uuid(22) });
  const running = execution(taskId, 'image', 'running', 'image.generate', {
    outputs: [first, second], canCancel: true, updatedAt: '2026-01-01T00:00:00Z',
  });
  const resultChanged = { ...first, resultId: uuid(13) };
  const assetChanged = { ...resultChanged, assetId: uuid(23) };
  const material = output(13, 0, { materialId: uuid(24) });
  const materialChanged = { ...material, materialId: uuid(25) };
  const updates = [[resultChanged, second], [assetChanged, second], [material, second], [materialChanged, second],
    [second, materialChanged], [second]];
  const heartbeat = { ...running, updatedAt: '2026-01-01T00:00:01Z' };
  mockFetch([{ items: [] }, running, heartbeat, ...updates.map((outputs) => ({ ...heartbeat, outputs }))]);
  const { runner, getNodes, poll } = await canvasPollingFixture(t, 'image');
  await runner.start('image', { operation: running.operation });
  const original = getNodes();
  delete original[0].data.submissionLocked;
  await poll(1400);
  assert.strictEqual(getNodes(), original);
  assert.equal(getNodes()[0].data.generating, true);
  for (const outputs of updates) {
    const before = getNodes();
    await poll(1400);
    assert.notStrictEqual(getNodes(), before);
    assert.strictEqual(getNodes()[1], original[1]);
    assert.deepEqual(getNodes()[0].data.canvasExecution.outputs, outputs);
  }
});

test('确定性 400 停止生成提示，现有重查动作只对原执行 GET', async (t) => {
  const taskId = uuid(1);
  const queued = execution(taskId, 'text', 'queued', 'text.generate');
  const complete = { ...queued, status: 'succeeded' };
  const calls = mockFetch([{ items: [] }, queued,
    () => Response.json({ error: { message: '执行状态读取失败' } }, { status: 400 }), complete]);
  const { canvasId, runner, poll, timers, toasts, synchronized, getNodes } = await canvasPollingFixture(t, 'text');
  await runner.start('text', { operation: queued.operation });
  await poll(400);
  assert.equal(timers.size, 0);
  assert.equal(getNodes()[0].data.generating, false);
  assert.equal(getNodes()[0].data.canvasExecution.executionId, taskId);
  assert.equal(getNodes()[0].data.canvasExecution.status, 'unknown');
  assert.equal(getNodes()[0].data.generationError, '执行状态读取失败');
  assert.equal(toasts.length, 1);
  assert.equal(toasts[0].action.label, '重新查询原任务');
  await toasts[0].action.onClick();
  assert.equal(getNodes()[0].data.canvasExecution.status, 'succeeded');
  assert.equal(getNodes()[0].data.generationError, '');
  assert.deepEqual(synchronized, [taskId]);
  assert.deepEqual(calls.map((call) => call.options.method ?? 'GET'), ['GET', 'POST', 'GET', 'GET']);
  assert.ok(calls.slice(2).every((call) => call.url === `/api/v1/canvases/${canvasId}/executions/${taskId}`));
});

test('画布智能超清任务失败后保留场景文案，只查询原执行', async (t) => {
  const taskId = uuid(1);
  const queued = execution(taskId, 'image', 'queued', SMART_UPSCALE_SCENE);
  const failed = { ...queued, status: 'failed', errorCode: 'IMAGE_OPERATION_UNSUPPORTED' };
  const calls = mockFetch([{ items: [] }, queued, failed]);
  const { canvasId, runner, poll, toasts, getNodes } = await canvasPollingFixture(t, 'image');
  const posted = runner.start('image', { operation: queued.operation,
    parameters: { imageAssetId: uuid(2), size: '4K', aspectRatio: '16:9', prompt: '提高清晰度' } }, { wait: true });
  const rejected = assert.rejects(posted, /智能超清场景不支持当前图片比例和画质组合/);
  await flush();
  await poll(1400);
  await rejected;
  assert.equal(getNodes()[0].data.generationError, '智能超清场景不支持当前图片比例和画质组合');
  assert.equal(toasts[0].message, '智能超清场景不支持当前图片比例和画质组合');
  assert.deepEqual(calls.map(call => call.options.method ?? 'GET'), ['GET', 'POST', 'GET']);
  assert.equal(calls[2].url, `/api/v1/canvases/${canvasId}/executions/${taskId}`);
});

test('503、网络、解析、408 和 429 只继续原执行 GET，短任务间隔逐步增加', async (t) => {
  const taskId = uuid(1);
  const queued = execution(taskId, 'text', 'queued', 'text.generate');
  const responseError = (status) => () => Response.json({ error: { message: '暂时无法读取' } }, { status });
  const malformed = Response.json({});
  malformed.json = async () => { throw new Error('响应解析失败'); };
  const calls = mockFetch([{ items: [] }, queued, responseError(503), () => { throw new TypeError('network'); },
    () => malformed, responseError(408), responseError(429), responseError(599),
    { ...queued, status: 'running' }, responseError(500), { ...queued, status: 'succeeded' }]);
  const { canvasId, runner, poll, timers, toasts, synchronized, getNodes } = await canvasPollingFixture(t, 'text');
  await runner.start('text', { operation: queued.operation });
  for (const delay of [400, 2800, 5600, 11200, 22400, 30000]) {
    const before = getNodes();
    await poll(delay);
    assert.strictEqual(getNodes(), before);
  }
  await poll(30000);
  assert.equal(getNodes()[0].data.canvasExecution.status, 'running');
  await poll(1400);
  await poll(2800);
  assert.equal(timers.size, 0);
  assert.equal(getNodes()[0].data.generating, false);
  assert.deepEqual(synchronized, [taskId]);
  assert.deepEqual(toasts, []);
  assert.equal(calls.length, 11);
  assert.equal(calls.filter((call) => call.options.method === 'POST').length, 1);
  assert.ok(calls.slice(2).every((call) => call.url === `/api/v1/canvases/${canvasId}/executions/${taskId}`
    && (call.options.method ?? 'GET') === 'GET'));
});

test('画布查询 401、403、404 在退避后仍立即中止，不新建执行', async t => {
  for (const status of [403, 404, 401]) {
    const queued = execution(uuid(1), 'image', 'queued', 'image.generate');
    const error = code => () => Response.json({ error: { message: '查询失败' } }, { status: code });
    const calls = mockFetch([{ items: [] }, queued, error(503), error(status)]);
    const { runner, poll, timers, unmount } = await canvasPollingFixture(t, 'image');
    await runner.start('image', { operation: queued.operation });
    await poll(1400);
    await poll(2800);
    assert.equal(timers.size, 0);
    assert.equal(calls.length, 4);
    assert.equal(calls.filter(call => call.options.method === 'POST').length, 1);
    unmount();
  }
});

test('配音与视频编辑用短间隔，生图生视频维持原间隔，离开时清除待轮询计时器', async (t) => {
  for (const [operation, first, second] of [
    ['audio.generate', 400, 800], ['video.trim', 400, 800], ['video.extract_frame', 400, 800],
    ['image.generate', 1400, 1400], ['video.generate', 1400, 1400],
  ]) {
    const nodeType = operation.split('.')[0];
    const queued = execution(uuid(1), nodeType, 'queued', operation);
    const calls = mockFetch([{ items: [] }, queued, { ...queued, status: 'running' }]);
    const { runner, poll, timers, toasts, unmount } = await canvasPollingFixture(t, nodeType);
    await runner.start(nodeType, { operation });
    await poll(first);
    assert.deepEqual([...timers.values()].map((timer) => timer.delay), [second]);
    unmount();
    assert.equal(timers.size, 0);
    await flush();
    assert.equal(calls.length, 3);
    assert.deepEqual(toasts, []);
  }
});

test('执行 GET 主动取消时停止轮询并静默结束', async (t) => {
  const queued = execution(uuid(1), 'text', 'queued', 'text.generate');
  const calls = mockFetch([{ items: [] }, queued, () => { throw new DOMException('读取取消', 'AbortError'); }]);
  const { runner, poll, timers, toasts } = await canvasPollingFixture(t, 'text');
  await runner.start('text', { operation: queued.operation });
  await poll(400);
  assert.equal(timers.size, 0);
  assert.equal(calls.length, 3);
  assert.deepEqual(toasts, []);
});

test('归档画布从历史面板点击添加时，在素材转换和布局写入前返回', async () => {
  const source = await readFile(new URL('../src/pages/CanvasPage.jsx', import.meta.url), 'utf8');
  const callback = source.slice(source.indexOf('  const addHistoryAssetToCanvas ='), source.indexOf('  const autosave ='));
  const environment = { useCallback: (value) => value, readOnly: true, error: '', flowInstance: {}, loading: false,
    history: {}, canvasContainerRef: { current: {} }, cancelPendingClicks: () => assert.fail('意外修改画布'),
    getCanvasGenerationImportAsset: () => assert.fail('意外读取可添加素材'), setNodes: () => assert.fail('意外写节点'),
  };
  const run = new Function(...Object.keys(environment), callback + '\nreturn addHistoryAssetToCanvas;')(...Object.values(environment));
  assert.equal(await run({ assetId: uuid(1) }), false);
});

test('删除获已保存回执后撤销，读取新生命周期版本并重新登记结果，加载时恢复原选项', async () => {
  const canvasId = uuid(75);
  const { createCanvasHistory } = await import('../src/components/canvas/CanvasHistory.js');
  const { stageCanvasTransferredResults, deleteCanvasNodes } = await import('../src/components/canvas/CanvasNodeActions.js');
  const current = output(2, 0, { text: '已选择的正文' });
  const other = output(3, 0, { text: '历史正文' });
  const original = applyCanvasNodeState(node('text'), nodeState('text', current, 8), {
    batches: [batch(10, [current]), batch(11, [other])],
  });
  const history = createCanvasHistory([original]);
  let raw = serializeCanvasDocument([original]);
  let revision = 0;
  let version = 8;
  let state = nodeState('text', current, version);
  let resultBatches = [];
  const writes = [];
  const session = createCanvasSaveSession(async (_, { document, baseRevision }) => {
    assert.equal(baseRevision, revision);
    raw = document;
    if (!raw.records.length) { version += 1; state = nodeState('text', null, version); }
    return { revision: ++revision };
  });
  session.initialize(0, raw);
  const ownerRef = { current: { canvasId, session, generation: 0, signal: new AbortController().signal,
    resultIntents: new Map(), selection: new Set() } };
  const fixture = await hookFixture('../../src/components/canvas/UseCanvasServerState.js', 'useCanvasServerState', {
    useLayoutEffect: (effect) => effect(), serializeCanvasDocument, stageCanvasTransferredResults, applyCanvasNodeState,
    canvasNodeStateFromBatches, getAuthSessionGeneration: () => 0,
    resolveCanvasDocumentAssets, mergeResolvedCanvasNodes: (nodes) => nodes,
    resolveAssets: async () => assert.fail('纯文本无需签名'),
    apiGetCanvasNodeResults: async () => ({ nodeId: 'text', outputVersion: version, currentResultId: state.currentResultId, batches: resultBatches }),
    apiCreateCanvasNodeResult: async (_, nodeId, request) => {
      assert.equal(nodeId, 'text');
      assert.equal(request.expectedOutputVersion, version);
      assert.equal(raw.records.length, 1);
      writes.push(request);
      const result = output(40 + version, 0, { text: request.text });
      version += 1;
      const stored = batch(60 + version, [result]);
      resultBatches = [...resultBatches, stored];
      state = nodeState(nodeId, result, version);
      return { ...state, batch: stored };
    },
    showGlobalToast: () => {},
  });
  const save = fixture.render({ canvasId, ownerRef, getNodes: () => history.getSnapshot().nodes,
    setNodes: history.setNodes, viewport: raw.viewport, ready: true, onRevision: () => {}, acknowledgeRef: { current: null } });
  history.setNodes((nodes) => deleteCanvasNodes(nodes, ['text']));
  history.undo();
  await save.persist();
  assert.equal(writes.length, 0);
  history.setNodes((nodes) => deleteCanvasNodes(nodes, ['text']));
  await save.persist();
  assert.equal(raw.records.length, 0);
  history.undo();
  await save.persist();
  assert.deepEqual(writes.map(({ expectedOutputVersion, text }) => [expectedOutputVersion, text]), [[9, '历史正文'], [10, '已选择的正文']]);
  assert.equal(new Set(writes.map(({ requestId }) => requestId)).size, 2);
  assert.equal(history.getSnapshot().nodes[0].data.canvasPendingResult.length, 0);
  const reopened = restoreCanvasNodeStates(readCanvasDocument(raw).nodes, [state]);
  assert.equal(reopened[0].data.content, '已选择的正文');
  assert.notEqual(reopened[0].data.canvasNodeState.currentResultId, current.resultId);
  fixture.unmount();
  history.dispose();
});

test('画布本地选材按模式生成 accept，整批校验原件，拒绝时不留下部分节点', async () => {
  const { getCanvasMediaAccept, getCanvasMediaFileType, canvasFileFormatIssue } = await import('../src/components/canvas/CanvasLocalMedia.js');
  const { planCanvasReferenceBatch } = await import('../src/components/canvas/CanvasReferenceBatch.js');
  const formats = { image: ['image/heic'], video: ['video/mp4'], audio: ['audio/wav'] };
  assert.equal(getCanvasMediaAccept('all', formats), 'image/heic,.heic,video/mp4,.mp4,audio/wav,.wav');
  assert.equal(getCanvasMediaAccept('image', ['image/jpeg']), 'image/jpeg,.jpg,.jpeg');
  assert.equal(getCanvasMediaAccept('image', undefined), 'image/*');
  assert.equal(getCanvasMediaAccept('image', formats), 'image/heic,.heic');
  assert.equal(getCanvasMediaFileType(new File(['x'], 'photo.jpg', { type: 'video/mp4' }), 'all'), null);
  assert.equal(canvasFileFormatIssue([new File(['f'], 'shot.HEIC'), new File(['s'], 'voice.wav', { type: 'audio/x-wav' })], formats), '');
  const mov = new File(['f'], 'scene.mov', { type: 'video/quicktime' });
  assert.equal(canvasFileFormatIssue([mov], formats), '当前模型不支持 MOV');
  assert.equal(canvasFileFormatIssue([mov], undefined), '');
  const nodes = [node('image', 'target', { imageReferenceLimit: 3, allowedInputImageTypes: ['image/png'] })];
  const selected = ['image/png', 'image/webp'].map((contentType, index) => ({
    assetId: uuid(250 + index), contentType, assetType: 'image', asset_type: 'image', url: '/derived.png', originalUrl: '/original',
  }));
  const batch = planCanvasReferenceBatch(nodes, 'target', selected);
  assert.equal(batch.allowed, false);
  assert.equal(batch.message, '当前模型不支持 WebP');
  assert.equal(batch.nodes, nodes);
  assert.equal(nodes.length, 1);
});

test('画布模型和模式变化保留连线，红边与执行前预检均使用当前原件格式', () => {
  const source = node('image', 'upstream', { asset: {
    assetId: uuid(258), asset_type: 'image', contentType: 'image/heif', url: '/original', thumbnailUrl: '/preview.jpg',
  } });
  for (const type of ['image', 'video']) {
    const target = node(type, 'target', { [type + 'SourceIds']: [source.id] });
    const nodes = [source, target];
    const edges = type === 'image' ? getCanvasImageEdges : getCanvasVideoEdges;
    for (const allowed of [['image/heif'], ['image/jpeg'], [], undefined]) {
      const allowedInputMedia = allowed && { image: allowed, video: [], audio: [] };
      if (type === 'image') target.data.allowedInputImageTypes = allowed;
      else target.data.videoCapabilities = { selectedGenerationMode: 'full', allowedInputMedia };
      const capabilities = type === 'image' ? { allowedInputImageTypes: allowed } : {
        capabilitiesVersion: 'v1', modes: [
          { mode: 'first_frame', supported: true, parameters: { allowedInputMedia: { image: ['image/heif'] } } },
          { mode: 'full', supported: true, parameters: { maxInputs: 1, allowedInputMedia } },
        ],
      };
      const submit = () => buildCanvasExecution(target, nodes, { prompt: '描述', model: 'current', capabilities, params: { refMode: 'full' } });
      const blocked = allowed != null && !allowed.includes('image/heif');
      assert.deepEqual(edges(nodes).map(edge => [edge.source, edge.data.overflow]), [['upstream', blocked]]);
      if (blocked) assert.throws(submit, /当前模型不支持 HEIF/);
      else assert.equal(submit().operation, type + '.generate');
      assert.deepEqual(getCanvasDirectUpstreamIds(target), ['upstream']);
    }
  }
});
