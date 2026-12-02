import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { transformWithOxc } from 'vite';
import { flush, hookFixture } from './lib/workbench-hook-harness.mjs';
import { mockFetch, request } from './lib/mio-contract-harness.mjs';

const api = await import('../src/api/canvas.js');
const projects = await import('../src/api/CanvasProjects.js');
const { createCanvasNode } = await import('../src/components/canvas/canvasNodeUtils.js');
const { readCanvasDocument, serializeCanvasDocument } = await import('../src/components/canvas/CanvasDocument.js');
const { createCanvasSaveSession } = await import('../src/components/canvas/CanvasSaveSession.js');
const { resolveCanvasDocumentAssets } = await import('../src/components/canvas/CanvasAssetResolver.js');
const { applyCanvasNodeState, canvasNodeStateFromBatches, restoreCanvasNodeStates, stageCanvasResult } =
  await import('../src/components/canvas/CanvasServerResults.js');
const { getCanvasUpstreamUpdates } = await import('../src/components/canvas/CanvasUpstreamUpdates.js');
const { connectTextToAudio, getTextAudioEdges } = await import('../src/components/canvas/CanvasTextAudio.js');
const { connectCanvasImage, getCanvasImageEdges } = await import('../src/components/canvas/CanvasImageGeneration.js');
const { connectCanvasVideo, getCanvasVideoEdges } = await import('../src/components/canvas/CanvasVideoGeneration.js');
const { buildCanvasExecution, buildCanvasVideoEdit } = await import('../src/components/canvas/CanvasExecutionParams.js');
const { needsCanvasExecutionRead, readKnownCanvasExecution } = await import('../src/components/canvas/CanvasExecutionResults.js');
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
    useState: () => [null, () => {}], useStoreApi: () => ({}), getCanvasResultHistory,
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
    buildCanvasExecution(select('i'), nodes, { model, prompt: '提示词', capabilities: { allowExplicitN: true }, params: { count: 4 } }),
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
  assert.deepEqual(body(calls[1]).parameters, { prompt: '提示词', n: 4 });
  assert.deepEqual(body(calls[2]).parameters, { voiceRef: uuid(9), parameters: { pitch: 0 } });
  assert.deepEqual(body(calls[3]).parameters, { mode: 'text_to_video', durationSeconds: 6, generateAudio: false });
  assert.equal(body(calls[3]).expectedCapabilitiesVersion, 'cap:1');
  const authored = buildCanvasExecution(select('a'), nodes, { model, prompt: '  导语  \n' + select('a').data.prompt, params: { voiceRef: uuid(9) } });
  assert.equal(authored.parameters.text, '  导语  ');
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
  await send('i', { operation: 'image.edit', modelRef: model, parameters: { imageAssetId: uuid(2), maskAssetId: uuid(3) } });
  await api.apiRecoverCanvasExecution(canvasId, id, { requestId: uuid(1) });
  await api.apiCancelCanvasExecution(canvasId, id, { requestId: uuid(1) });
  const settled = await readKnownCanvasExecution(canvasId, id, api.apiGetCanvasExecution, (view) => view.status);
  assert.equal(settled, 'succeeded');
  assert.deepEqual(body(calls[0]).parameters, { targetNodeId: 'frame-target', timestampSeconds: 0 });
  assert.deepEqual(body(calls[1]).parameters, { targetNodeId: 'trim-target', startSeconds: 0, endSeconds: 20.5 });
  assert.equal(body(calls[2]).modelRef, undefined);
  assert.deepEqual(body(calls[2]).parameters, { sourceAssetId: uuid(2), assetId: uuid(3) });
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
  const { ACTIVE_CANVAS_EXECUTIONS, SUCCESSFUL_CANVAS_EXECUTIONS, isCanvasExecutionSubmissionUnknown } =
    await import('../src/components/canvas/CanvasExecutionResults.js');
  const views = [error(503, 'CANVAS_TEXT_UNAVAILABLE'), execution(taskId, 'text', 'succeeded', 'text.generate'), error(503, 'CANVAS_UNAVAILABLE')];
  let nodes = [node('text')];
  let submissions = 0;
  let listReads = 0;
  const details = [];
  let settled;
  const fixture = await hookFixture('../../src/components/canvas/UseCanvasExecutions.js', 'useCanvasExecutions', {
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
  await assert.rejects(() => run.start('text', payload), /CANVAS_TEXT_UNAVAILABLE/);
  assert.equal(nodes[0].data.canvasExecution.status, 'failed');
  assert.equal(nodes[0].data.generationError, 'CANVAS_TEXT_UNAVAILABLE');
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
