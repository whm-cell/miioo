import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { createTestViteServer } from './lib/create-test-vite-server.mjs';

const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
const browser = new EventTarget();
browser.location = new URL('https://test.invalid/');
let server, canvas, text, projects, media, selection;
before(async () => {
  server = await createTestViteServer({
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
    appType: 'custom',
  });
  Object.defineProperty(globalThis, 'window', { value: browser, configurable: true });
  canvas = await server.ssrLoadModule('/src/api/canvas.js');
  text = await server.ssrLoadModule('/src/api/CanvasTextSubmissions.js');
  projects = await server.ssrLoadModule('/src/api/CanvasProjects.js');
  media = await server.ssrLoadModule('/src/api/CanvasMediaExecution.js');
  selection = await server.ssrLoadModule('/src/components/canvas/CanvasSelectionPersistence.js');
});
after(async () => {
  if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
  else Reflect.deleteProperty(globalThis, 'window');
  await server.close();
});

const token = crypto.randomUUID();
const requestId = crypto.randomUUID();
const editor = { token, current: () => true, lost: () => assert.fail('没有失权') };
const conflict = code => Response.json({ error: { code, requestId } }, { status: 409 });

test('租约仅向专用接口发送令牌，接管校验持有人，离页释放使用 keepalive，续约不触发存储刷新', async t => {
  const changes = t.mock.fn();
  browser.addEventListener('storage:write-success', changes);
  t.after(() => browser.removeEventListener('storage:write-success', changes));
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(new URL(url, browser.location).pathname, '/api/v1/canvases/c/edit-lease');
    assert.equal(options.method, 'POST');
    assert.equal(options.headers.has('X-Canvas-Editor'), false);
    calls.push([JSON.parse(options.body), options.keepalive]);
    return Response.json({ granted: true });
  });
  for (const action of ['acquire', 'takeover', 'renew', 'release']) {
    const body = { action, token };
    if (action === 'takeover') body.expectedHolderId = 'previous';
    assert.deepEqual(await canvas.apiCanvasEditLease('c', body, action === 'release' ? { keepalive: true } : {}), { granted: true });
    assert.deepEqual(calls.at(-1), [body, action === 'release' ? true : undefined]);
  }
  assert.equal(changes.mock.callCount(), 0);
});

test('保存、手写与导入结果、切换结果、生成、取消和恢复仅在写请求头携带编辑令牌', async t => {
  const state = { nodeId: 'n', currentResultId: 'old', outputVersion: 0, batches: [{ outputs: [{ resultId: 'r', text: '正文' }] }] };
  const task = { canvasId: 'c', nodeId: 'n', executionId: 'e', operation: 'text.generate', status: 'queued' };
  const replies = [
    { id: 'c', projectId: 'p', revision: 1 },
    { ...state, currentResultId: 'r', outputVersion: 1, batch: { batchId: 'b', outputs: state.batches[0].outputs } },
    { nodeId: 'n', outputVersion: 1 }, state, { nodeId: 'n', currentResultId: 'r', outputVersion: 1 },
    task, task, task,
  ];
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, { method, body, headers }) => {
    const path = new URL(url, browser.location).pathname;
    assert.equal(headers.get('X-Canvas-Editor'), method === 'GET' ? null : token);
    assert.ok(!url.includes(token) && !body?.includes(token));
    calls.push([method, path, body && JSON.parse(body)]);
    return Response.json(replies.shift());
  });
  await canvas.apiUpdateCanvasDocument('c', { baseRevision: 0, document: {}, clientSaveId: requestId, editor });
  await text.apiAppendCanvasTextBatch('c', 'n', {
    operation_id: requestId, results: [{ content: '正文' }], expected_version: 0,
  }, undefined, editor);
  await canvas.appendImportedCanvasResult('c', 'n', { assetId: 'a' }, 0, undefined, editor);
  const node = { id: 'n', data: { nodeResults: { batches: [{ results: [{ id: 'r', type: 'text', content: '正文' }] }] } } };
  await selection.saveCanvasSelection('c', node, 'r', editor.current, undefined, editor);
  await text.apiSubmitCanvasText('c', 'n', {
    client_submission_id: requestId, baseRevision: 0, expected_version: 0, model: 'm',
  }, undefined, editor);
  await text.apiCancelCanvasTextSubmission('c', 'n', requestId, undefined, 'e', editor);
  await canvas.apiRecoverCanvasRun('c', 'e', { nodeId: 'n', editor });
  assert.deepEqual(calls.map(([method, path]) => [method, path.slice('/api/v1/canvases/c'.length)]), [
    ['PATCH', ''], ['POST', '/nodes/n/results'], ['POST', '/nodes/n/results'], ['GET', '/nodes/n/results'],
    ['PUT', '/nodes/n/current-result'], ['POST', '/executions'], ['POST', '/executions/e/cancel'], ['POST', '/executions/e/recover'],
  ]);
  assert.deepEqual(calls[0][2], { requestId, baseRevision: 0, document: {} });
  assert.deepEqual(calls[1][2], { requestId, expectedOutputVersion: 0, text: '正文' });
  assert.equal(calls[4][2].expectedOutputVersion, 0);
  assert.equal(calls[5][2].requestId, requestId);
});

test('媒体任务返回失权时立即停用当前会话，后续保存不发请求', async t => {
  let active = true;
  const owner = { token, current: () => active, lost: () => { active = false; } };
  const bridge = {
    canvasId: 'c', editor: owner, ready: true, current: owner.current, revision: () => 1,
    persist: async () => true, getNodes: () => [{ id: 'n', data: { generationRequestId: requestId } }],
  };
  const sent = t.mock.method(globalThis, 'fetch', async (url, { method, headers }) => {
    if (method === 'GET') return Response.json({ nodeId: 'n', outputVersion: 0 });
    assert.ok(url.endsWith('/executions'));
    assert.equal(headers.get('X-Canvas-Editor'), token);
    return conflict('CANVAS_EDIT_LOST');
  });
  await assert.rejects(media.generateCanvasMedia(bridge, 'c', { nodeId: 'n', requestId, model: 'm' }, 'image', {}), {
    status: 409, code: 'CANVAS_EDIT_LOST', requestId,
  });
  assert.equal(active, false);
  await assert.rejects(canvas.apiUpdateCanvasDocument('c', { baseRevision: 0, document: {}, editor: owner }), { name: 'AbortError' });
  assert.equal(sent.mock.callCount(), 2);
});

test('旧会话的成功与失权回执都作废，不能停用新持有人', async t => {
  let sent;
  t.mock.method(globalThis, 'fetch', () => new Promise(resolve => sent(resolve)));
  for (const response of [Response.json({ id: 'c', projectId: 'p', revision: 1 }), conflict('CANVAS_EDIT_LOST')]) {
    let active = true;
    const owner = { ...editor, current: () => active };
    const dispatched = new Promise(resolve => { sent = resolve; });
    const pending = canvas.apiUpdateCanvasDocument('c', { baseRevision: 0, document: {}, editor: owner });
    const finish = await dispatched;
    active = false;
    finish(response);
    await assert.rejects(pending, { name: 'AbortError' });
  }
});

test('画布与整项目占用返回明确错误，保留当前编辑权，无自动接管', async t => {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, { method, headers }) => {
    calls.push([method, new URL(url, browser.location).pathname, headers.get('X-Canvas-Editor')]);
    return conflict('CANVAS_EDIT_OCCUPIED');
  });
  for (const send of [
    () => canvas.apiUpdateCanvasDocument('c', { baseRevision: 0, title: '名称' }),
    () => canvas.apiArchiveCanvasDocument('other'),
    () => canvas.apiPurgeCanvasDocument('other'),
    () => projects.apiArchiveCanvasProject('p'),
    () => projects.apiPurgeCanvasProject('p'),
  ]) await assert.rejects(send(), { status: 409, code: 'CANVAS_EDIT_OCCUPIED', message: /占用/ });
  assert.deepEqual(calls, [
    ['PATCH', '/api/v1/canvases/c', null], ['DELETE', '/api/v1/canvases/other', null],
    ['POST', '/api/v1/canvases/other/purge', null], ['DELETE', '/api/v1/canvas-projects/p', null],
    ['POST', '/api/v1/canvas-projects/p/purge', null],
  ]);
});

async function canvasList(activeEditor) {
  const source = await readFile(new URL('../src/components/canvas/UseCanvasList.js', import.meta.url), 'utf8');
  const items = [{ id: 'c', project_id: 'p' }, { id: 'next', project_id: 'p' }];
  const states = [items, true, false, [], 0];
  const cleanup = [];
  const notices = [];
  const selected = [];
  const deps = {
    useState: () => [states.shift(), () => {}],
    useRef: current => ({ current }),
    useEffect: init => cleanup.push(init()),
    apiListCanvasDocuments: async ({ status }) => ({ items: status === 'active' ? items : [] }),
    apiArchiveCanvasDocument: canvas.apiArchiveCanvasDocument,
    apiPurgeCanvasDocument: canvas.apiPurgeCanvasDocument,
    showGlobalToast: (type, message) => notices.push([type, message]),
  };
  const hook = new Function(...Object.keys(deps),
    source.replace(/^import .*;$/gm, '').replace('export function', 'return function'))(...Object.values(deps));
  const list = hook({ canvas: items[0], editor: activeEditor, onSelectCanvas: id => selected.push(id) });
  return { list, notices, selected, cleanup };
}

test('目录归档和永久删除仅为当前画布携带编辑令牌', async t => {
  const { list, notices, selected } = await canvasList(editor);
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, { method, headers }) => {
    calls.push([method, new URL(url, browser.location).pathname, headers.get('X-Canvas-Editor')]);
    return conflict('CANVAS_EDIT_OCCUPIED');
  });
  for (const id of ['c', 'next']) {
    for (const purge of [false, true]) {
      assert.equal(await list.remove(id, { requestId: crypto.randomUUID(), purge }), false);
    }
  }
  assert.deepEqual(calls, [
    ['DELETE', '/api/v1/canvases/c', token], ['POST', '/api/v1/canvases/c/purge', token],
    ['DELETE', '/api/v1/canvases/next', null], ['POST', '/api/v1/canvases/next/purge', null],
  ]);
  assert.equal(notices.length, 4);
  assert.deepEqual(selected, []);
});

test('只读目录占用时保留视图，可直接切换，离开后旧归档回执不再跳转', async t => {
  const { list, notices, selected, cleanup } = await canvasList();
  const sent = Promise.withResolvers();
  const receipt = Promise.withResolvers();
  let count = 0;
  t.mock.method(globalThis, 'fetch', async (url, { method, headers }) => {
    assert.equal(method, 'DELETE');
    assert.equal(headers.has('X-Canvas-Editor'), false);
    if (!count++) return conflict('CANVAS_EDIT_OCCUPIED');
    sent.resolve();
    return receipt.promise;
  });
  assert.equal(await list.remove('c', { requestId }), false);
  assert.deepEqual(selected, []);
  assert.match(notices[0][1], /占用/);
  assert.equal(await list.select('next'), true);
  assert.deepEqual(selected, ['next']);
  const pending = list.remove('c', { requestId });
  await sent.promise;
  cleanup.forEach(dispose => dispose());
  receipt.resolve(Response.json({ id: 'c', archivedAt: '2026-12-24' }));
  await pending;
  assert.deepEqual(selected, ['next']);
  assert.equal(notices.length, 1);
});

test('项目归档保留确认请求号，仅接受目标项目的归档回执', async t => {
  const archived = { id: 'p', archivedAt: '2026-12-24' };
  const replies = [{ id: 'p' }, { ...archived, id: 'other' }, archived];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(new URL(url, browser.location).pathname, '/api/v1/canvas-projects/p');
    assert.equal(options.method, 'DELETE');
    assert.deepEqual(JSON.parse(options.body), { requestId });
    return Response.json(replies.shift());
  });
  const archive = () => projects.apiArchiveCanvasProject('p', { requestId });
  await assert.rejects(archive(), /归档结果未确认/);
  await assert.rejects(archive(), /归档结果未确认/);
  assert.deepEqual(await archive(), archived);
});

test('配音请求只移除仍有上游原文作证的自动副本，草稿及快照保留', async () => {
  const { connectTextToAudio, disconnectTextAudio } = await server.ssrLoadModule('/src/components/canvas/CanvasTextAudio.js');
  const { planCanvasAudioGeneration } = await server.ssrLoadModule('/src/components/canvas/CanvasAudioGeneration.js');
  const { dubbingSubmission } = await server.ssrLoadModule('/src/utils/dubbingSubmission.js');
  const link = (base, text = '尾声') => connectTextToAudio([
    { type: 'text', id: 'text', data: { content: text } },
    { type: 'audio', id: 'audio', data: { prompt: base } },
  ], { source: 'text', target: 'audio' });
  function submit(nodes, draft = nodes[1].data.prompt) {
    const { text, emotion, segments } = dubbingSubmission(draft, ['happy', 'sad'], [], true);
    const plan = planCanvasAudioGeneration(nodes, 'audio', text, 'm', { voiceId: 'voice', emotion, segments });
    assert.equal(plan.snapshot.prompt, text);
    return JSON.parse(JSON.stringify(media.executionInput(plan, 'audio', 1, 0))).parameters;
  }
  const auto = link('');
  assert.equal(Object.hasOwn(submit(auto), 'text'), false);
  assert.equal(auto[1].data.prompt, '尾声');
  assert.equal(submit(link('本地')).text, '本地');
  assert.equal(submit(link('尾声')).text, '尾声');
  assert.equal(submit(disconnectTextAudio(link('本地'), 'audio', 'text')).text, '本地\n尾声');
  const multi = connectTextToAudio([...link('序言'), { id: 'other', type: 'text', data: { content: '第二段' } }],
    { source: 'other', target: 'audio' });
  assert.equal(submit(multi).text, '序言');
  assert.equal(submit(disconnectTextAudio(multi, 'audio', 'text')).text, '序言\n尾声');
  const uncertain = link('本地');
  assert.equal(submit(uncertain, '正在改写\n尾声').text, '正在改写\n尾声');
  uncertain[0].data.content = '另一版';
  assert.equal(submit(uncertain).text, '本地\n尾声');
  uncertain[0].data.content = '尾声';
  uncertain[1].data.textSync.edited = true;
  assert.equal(submit(uncertain).text, '本地\n尾声');
  delete uncertain[1].data.textSync;
  assert.equal(submit(uncertain).text, '本地\n尾声');

  const imported = connectTextToAudio([...link('', '{happy}甲{/happy}\n'), { id: 'end', type: 'text', data: { content: '尾声' } }],
    { source: 'end', target: 'audio' });
  const retained = disconnectTextAudio(imported, 'audio', 'text');
  assert.deepEqual(submit(retained).segments, [{ text: '甲', emotion: 'happy' }]);
  assert.equal(submit(link('{happy}甲{/happy} 乙 ')).segments.at(-1).text, ' 乙 ');

  const marked = link('{happy}甲{/happy}{sad}乙{/sad}旁白');
  const segmented = submit(marked);
  assert.equal(segmented.parameters.format, 'mp3');
  assert.deepEqual(segmented.segments, [{ text: '甲', emotion: 'happy' }, { text: '乙', emotion: 'sad' }, { text: '旁白' }]);
  assert.deepEqual(submit(link('{happy}甲{/happy}')).segments, [{ text: '甲', emotion: 'happy' }]);
  assert.equal(submit(marked, '{happy}甲{/happy}手写\n尾声').segments.at(-1).text, '手写\n尾声');
  assert.deepEqual(submit(auto, '{happy}尾声{/happy}').parameters, { emotion: 'happy' });
});

test('剪辑导出串行保存后只提交版本和新目标，导出两版的请求号和目标均独立', async t => {
  const calls = [];
  const controller = new AbortController();
  const { signal } = controller;
  const submittedSignals = [];
  const { createCanvasNode } = await server.ssrLoadModule('/src/components/canvas/canvasNodeUtils.js');
  const { syncClips, linkClip } = await server.ssrLoadModule('/src/components/canvas/ClipProject.js');
  const { serializeCanvasDocument } = await server.ssrLoadModule('/src/components/canvas/CanvasDocument.js');
  const image = createCanvasNode('image', undefined, 'image');
  image.data.asset = { asset_id: crypto.randomUUID(), asset_type: 'image', width: 500, height: 400 };
  const nodes = syncClips(linkClip([image, createCanvasNode('clip', undefined, 'cut')], { source: 'image', target: 'cut' }));
  let revision = 5;
  const gate = Promise.withResolvers();
  let queue = gate.promise;
  const bridge = {
    canvasId: 'c', ready: true, current: editor.current, editor, getNodes: () => nodes, revision: () => revision,
    enqueueSubmission: submit => (queue = queue.then(submit)),
    persist: async () => {
      const updated = await canvas.apiUpdateCanvasDocument('c', { baseRevision: revision, document: serializeCanvasDocument(nodes), editor });
      revision = updated.revision;
      return true;
    },
  };
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const path = new URL(url, browser.location).pathname;
    const body = JSON.parse(options.body);
    calls.push([options.method, path, body]);
    assert.equal(options.headers.get('X-Canvas-Editor'), token);
    if (options.method === 'PATCH') {
      assert.equal(body.document.records[1].props.clip.segments.length, 1);
      return Response.json({ id: 'c', projectId: 'p', revision: body.baseRevision + 1 });
    }
    assert.ok(Buffer.byteLength(options.body) < 8192);
    submittedSignals.push(options.signal);
    const { requestId, parameters: { targetNodeId } } = body;
    assert.deepEqual(body, { requestId, nodeId: 'cut', baseRevision: revision, operation: 'clip.render',
      expectedOutputVersion: 0, parameters: { targetNodeId } });
    return Response.json({ canvasId: 'c', executionId: crypto.randomUUID(), nodeId: 'cut',
      operation: 'clip.render', status: 'queued', targetNodeId }, { status: 202 });
  });
  const runs = [1, 2].map(() => media.submitCanvasClipRender(bridge, 'cut', signal));
  await Promise.resolve();
  assert.deepEqual(calls, []);
  gate.resolve();
  const accepted = await Promise.all(runs);
  assert.deepEqual(calls.map(([method, path, body]) => [method, path, body.baseRevision]), [
    ['PATCH', '/api/v1/canvases/c', 5], ['POST', '/api/v1/canvases/c/executions', 6],
    ['PATCH', '/api/v1/canvases/c', 6], ['POST', '/api/v1/canvases/c/executions', 7],
  ]);
  assert.equal(new Set([calls[1][2].requestId, calls[3][2].requestId, ...accepted.map(job => job.targetNodeId)]).size, 4);
  assert.deepEqual(nodes.map(n => n.id), ['image', 'cut']);
  controller.abort();
  assert.deepEqual(submittedSignals.map(combined => combined.aborted), [true, true]);
});

test('剪辑保存失败、删源或失权不派发，冲突与受理未知均不重发', async t => {
  const bridge = { canvasId: 'c', ready: true, editor, current: editor.current, getNodes: () => [{ id: 'cut', type: 'clip' }],
    persist: async () => true, revision: () => 6, enqueueSubmission: submit => submit() };
  const submit = overrides => media.submitCanvasClipRender({ ...bridge, ...overrides }, 'cut', new AbortController().signal);
  const replies = [() => conflict('REVISION_CONFLICT'), () => { throw new TypeError('网络中断'); }];
  const sent = t.mock.method(globalThis, 'fetch', async () => replies.shift()());
  await assert.rejects(submit({ persist: async () => false }), /尚未保存/);
  await assert.rejects(submit({ current: () => false }), /会话已结束/);
  await assert.rejects(submit({ getNodes: () => [] }), /剪辑节点已变化/);
  assert.equal(sent.mock.callCount(), 0);
  await assert.rejects(submit(), { code: 'REVISION_CONFLICT', status: 409 });
  await assert.rejects(submit(), /受理结果未知/);
  assert.equal(sent.mock.callCount(), 2);
});
