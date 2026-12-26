import test from 'node:test';
import assert from 'node:assert/strict';
import { createTestViteServer } from './lib/create-test-vite-server.mjs';
import { followCanvasExecutions, listCanvasPending, syncRecoveredMedia } from '../src/components/canvas/CanvasExecutionRecovery.js';
import { isCanvasOutputProtected } from '../src/components/canvas/CanvasAssets.js';
import { createCanvasSaveSession } from '../src/components/canvas/CanvasSaveSession.js';
import { getProviderModelMessage } from '../src/utils/ProviderModelMessages.js';
const job = {canvasId:'c',executionId:'e',nodeId:'n',status:'running'};
function setup() {
  const calls=[];const controller=new AbortController();
  return {calls,controller, options:{canvasId:'c',states:[{nodeId:'n',outputVersion:0}],current:()=>true,signal:controller.signal,
    list:async(c,{cursor})=>cursor?{items:[job]}:{items:[{...job,nodeId:'deleted'}],nextCursor:'next'},
    get:async(c,id)=>{calls.push(id);return {...job,status:'succeeded'};},apply:async(v,id)=>calls.push(id),wait:async()=>{},report:error=>{throw error;}}};
}
test('翻页查回进行中的任务，先复查版本再按目标节点回填',async()=>{const {calls,options}=setup();await followCanvasExecutions(options);assert.deepEqual(calls,[null,'e','n']);});
test('离开后不回填迟到任务',async()=>{const {calls,options,controller}=setup();options.get=async()=>{controller.abort();return {...job,status:'succeeded'};};await followCanvasExecutions(options);assert.deepEqual(calls,[null]);});
test('失败任务不覆盖原有节点',async()=>{const {calls,options}=setup();options.get=async()=>({...job,status:'failed'});await followCanvasExecutions(options);assert.deepEqual(calls,[null]);});

test('一个任务连续查询失败不丢弃其他仍在生成的节点',async()=>{
  const {options}=setup();const errors=[],applied=[];let attempts=0;
  options.states.push({nodeId:'other',outputVersion:0});
  options.list=async()=>({items:[job,{...job,nodeId:'other',executionId:'second'}]});
  options.get=async(c,id)=>{if(id===job.executionId)throw Error('暂不可用');return {...job,nodeId:'other',executionId:id,status:++attempts===5?'succeeded':'running'};};
  options.apply=async(v,id)=>applied.push(id);options.report=e=>errors.push(e.message);
  await followCanvasExecutions(options);
  assert.deepEqual(errors,['暂不可用']);assert.deepEqual(applied,[null,'other']);
});


test('刷新后两节点恢复动画，先完成的独立回填，另一节点短暂断网仍显示生成中', async () => {
  const {options}=setup();
  const second={...job,nodeId:'b',executionId:'b'};
  options.states.push({nodeId:'b',outputVersion:0});
  options.list=async()=>({items:[job,second]});
  let nodes=['n','b'].map(id=>({id,type:'image',data:{}}));
  const frames=[];
  options.onPending=jobs=>{nodes=syncRecoveredMedia(nodes,jobs);frames.push(nodes.map(n=>!!n.data.generating));};
  let count=0;
  options.get=async(_,id)=>{
    if(id==='b')return {...second,status:'succeeded'};
    if(++count===1)throw Error('暂时断网');
    return {...job,status:'failed'};
  };
  await followCanvasExecutions(options);
  assert.deepEqual(frames,[[true,true],[true,false],[false,false]]);
  const local={id:'n',type:'image',data:{generating:true,generationRequestId:'new'}};
  assert.equal(syncRecoveredMedia([local],[])[0],local);
});

test('刷新按原剪辑认领两个未建卡任务，删掉剪辑仍跟进，只有成功才刷新目标视频', async () => {
  const { options } = setup();
  const cut = { ...job, operation: 'clip.render', targetNodeId: 'out' };
  const other = { ...cut, executionId: 'second', targetNodeId: 'out-2' };
  options.list = async () => ({ items: [cut, other, { ...cut, canvasId: 'other' }] });
  const states = [];
  let nodes = [{ id: 'n', type: 'clip', data: {} }];
  options.onPending = jobs => {
    nodes = syncRecoveredMedia(nodes, jobs);
    states.push(nodes[0]?.data.generationTaskIds);
    nodes = [];
  };
  options.get = async (_, id) => id === 'second' ? { ...other, status: 'failed' } : { ...cut, status: 'succeeded' };
  const refreshed = [];
  options.apply = async (_, id, operation) => refreshed.push([id, operation]);
  await followCanvasExecutions(options);
  assert.deepEqual(states, [['e', 'second'], undefined, undefined]);
  assert.deepEqual(refreshed, [[null, undefined], ['out', 'clip.render']]);
});

test('新提交的导出只查询原执行，状态未知、可恢复时停止轮询，不新建或自动恢复', async () => {
  for (const final of [{ status: 'unknown' }, { status: 'running', canRecover: true }]) {
    const { options } = setup();
    const accepted = { ...job, operation: 'clip.render', targetNodeId: 'video' };
    const results = [];
    let reads = 0;
    await followCanvasExecutions({ ...options, accepted, list: assert.fail, apply: assert.fail,
      get: async (canvas, id, {nodeId}) => {
        assert.deepEqual([canvas, id, nodeId, ++reads], ['c', 'e', 'n', 1]);
        return { ...accepted, ...final };
      },
      onClipResult: result => results.push(result),
    });
    assert.deepEqual(results, [{ ...accepted, ...final }]);
  }
});

const subtitle = { ...job, operation: 'video.subtitle_remove', targetNodeId: 'out' };
const upscale = { ...job, executionId: 'u', operation: 'video.upscale', targetNodeId: 'out-2' };

test('刷新找回未建卡的去字幕、超清和可恢复失败任务，仅运行中的任务保护源视频', async () => {
  for (const edit of [subtitle, upscale]) {
    const { options } = setup();
    const paused = { ...edit, executionId: 'paused', status: 'failed', canRecover: true };
    const targetOnly = { ...edit, executionId: 'target', nodeId: 'gone', targetNodeId: 'existing' };
    options.states.push({ nodeId: 'existing', outputVersion: 1 });
    options.list = async () => ({ items: [edit, paused, targetOnly,
      { ...edit, executionId: 'gone', nodeId: 'gone' }, { ...paused, executionId: 'failed', canRecover: false },
      { ...edit, executionId: 'other', operation: 'video.generate' }] });
    const initialPending = await listCanvasPending(options);
    assert.deepEqual([...initialPending.values()], [edit, paused, targetOnly]);
    let nodes = options.states.map(({ nodeId }) => ({ id: nodeId, type: 'video', data: {} }));
    const results = [], reads = [];
    await followCanvasExecutions({ ...options, initialPending, list: assert.fail,
      onPending: jobs => { nodes = syncRecoveredMedia(nodes, jobs); },
      get: async (_, id) => {
        reads.push(id);
        if (id === edit.executionId) {
          assert.ok(isCanvasOutputProtected(nodes[0]));
          assert.equal(nodes[0].data.generating, true);
          assert.deepEqual(nodes[0].data.generationTaskIds, [id]);
          assert.deepEqual(nodes[1].data.generationTaskIds, ['target']);
        }
        return { ...(id === 'target' ? targetOnly : edit), status: 'failed' };
      },
      onVideoSceneResult: result => results.push(result),
    });
    assert.deepEqual(reads, [edit.executionId, 'target']);
    assert.deepEqual(results.map(item => item.executionId), [edit.executionId, 'paused', 'target']);
    assert.deepEqual(results[1], paused);
    assert.ok(nodes.every(node => !isCanvasOutputProtected(node) && !node.data.generationTaskIds));
  }
});

test('同页受理立即锁源节点，刷新枚举去重，并行任务分别完成和解锁，按目标和操作刷新', async () => {
  const { options } = setup();
  const second = { ...upscale, nodeId: 'b' };
  let nodes = ['n', 'b'].map(id => ({ id, type: 'video', data: {} }));
  const gates = new Map([subtitle, second].map(task => [task.executionId, Promise.withResolvers()]));
  const refreshed = [], reads = [];
  const recovery = { ...options, tracked: new Map(),
    onPending: jobs => { nodes = syncRecoveredMedia(nodes, jobs); },
    list: async () => ({ items: [subtitle] }),
    get: (_, id) => { reads.push(id); return gates.get(id).promise; },
    apply: async (_, id, operation) => { if (id) refreshed.push([id, operation]); },
  };
  const firstRun = followCanvasExecutions({ ...recovery, accepted: subtitle });
  const secondRun = followCanvasExecutions({ ...recovery, accepted: second });
  assert.ok(nodes.every(isCanvasOutputProtected));
  await followCanvasExecutions(recovery);
  gates.get('e').resolve({ ...subtitle, status: 'succeeded' });
  await firstRun;
  assert.deepEqual(nodes.map(isCanvasOutputProtected), [false, true]);
  gates.get('u').resolve({ ...second, status: 'partial' });
  await secondRun;
  assert.deepEqual(nodes.map(isCanvasOutputProtected), [false, false]);
  assert.deepEqual(reads, ['e', 'u']);
  assert.deepEqual(refreshed, [['out', 'video.subtitle_remove'], ['out-2', 'video.upscale']]);
});

test('后续分页中断仍跟进已锁定的源视频，任务暂停后通知恢复并解锁', async () => {
  const { options } = setup();
  let nodes = [{ id: 'n', type: 'video', data: {} }];
  const reports = [], results = [];
  let reads = 0;
  await followCanvasExecutions({ ...options,
    list: async (_, { cursor }) => {
      if (cursor) throw new Error('分页中断');
      return { items: [subtitle], nextCursor: 'more' };
    },
    onPending: jobs => { nodes = syncRecoveredMedia(nodes, jobs); },
    report: (error, task) => reports.push([error.message, task.operation]),
    get: async () => {
      assert.equal(++reads, 1);
      assert.ok(isCanvasOutputProtected(nodes[0]));
      return { ...job, canRecover: true };
    },
    onVideoSceneResult: result => results.push(result),
  });
  assert.deepEqual(reports, [['分页中断', subtitle.operation]]);
  assert.deepEqual(results, [{ ...job, canRecover: true, operation: subtitle.operation }]);
  assert.equal(isCanvasOutputProtected(nodes[0]), false);
});

test('画布视频编辑拒绝与写回错误均可映射为中文', () => {
  for (const [code, message] of [
    ['VIDEO_UPSCALE_ALREADY_AT_TARGET', '原视频已达到目标清晰度，无需重复超清'],
    ['SCENE_MODEL_CAPABILITY_MISMATCH', '当前配置的模型不支持此视频编辑能力，请联系管理员核对场景路由'],
    ['CANVAS_MEDIA_TARGET_CHANGED', '源视频节点已变化或被删除，结果已保存在生成历史中，请刷新画布核对'],
    ['CANVAS_MEDIA_DOCUMENT_LIMIT', '画布节点或连线数量已达上限，无法继续生成结果节点'],
    ['CANVAS_MEDIA_EDGE_CYCLE', '节点连线形成环路，无法写回编辑结果'],
  ]) assert.equal(getProviderModelMessage(code), message);
});

test('画布仅在有编辑权且点击恢复后续跑原执行，完成合并节点和连线并通知资产刷新', async t => {
  // 沿用剪辑导出的页面测试边界，在 Vite 中执行原回调，保留真实 API、追踪器、保存会话与提示。
  const server = await createTestViteServer({
    server: { middlewareMode: true, hmr: false, ws: false, watch: null }, appType: 'custom',
    plugins: [{
      name: 'test-canvas-recovery', enforce: 'pre',
      transform(code, id) {
        if (!id.endsWith('/src/pages/CanvasPage.jsx')) return;
        const start = code.indexOf('const recoveryBase =');
        const end = code.indexOf('} catch (loadError)', start);
        return code + `
          export function startRecovery({ canvasId, states, restoredNodes, saveSessionRef, editorRef, syncRef,
            signal, isCurrent, setNodes, setCanvasRevision, initialPending }) {
            ${code.slice(start, end)}
          }`;
      },
    }],
  });
  t.after(() => server.close());
  const { startRecovery } = await server.ssrLoadModule('/src/pages/CanvasPage.jsx');
  const { useToastStore } = await server.ssrLoadModule('/src/stores/toastStore.js');
  const { CANVAS_ASSETS_CHANGED_EVENT } = await server.ssrLoadModule('/src/utils/canvasAssetsEvents.js');
  const toast = () => useToastStore.getState().toast;
  globalThis.window = Object.assign(new EventTarget(), { location: new URL('https://app.test') });
  t.after(() => { useToastStore.getState().hideToast(); delete globalThis.window; });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const advance = async () => { t.mock.timers.tick(2000); await new Promise(resolve => setImmediate(resolve)); };
  const events = [];
  window.addEventListener(CANVAS_ASSETS_CHANGED_EVENT, event => events.push(event.detail.canvasId));
  for (const [edit, label, name] of [[subtitle, '恢复去字幕', '去字幕'], [upscale, '恢复超清', '智能超清']]) {
    const calls = [], controller = new AbortController();
    const editor = { token: crypto.randomUUID(), current: () => true };
    const editorRef = { current: editor };
    let nodes = [{ id: 'n', type: 'video', data: {} }], completed = false, revision;
    const before = { records: [{ id: 'n', x: 10, props: {} }], businessBindings: [] };
    const after = { records: [...before.records, { id: edit.targetNodeId, x: 500, props: { nodeType: 'video' } }],
      businessBindings: [{ id: 'binding-1', fromId: 'n', toId: edit.targetNodeId }] };
    let local = { ...before, records: [{ ...before.records[0], x: 40 }] };
    const owner = { session: createCanvasSaveSession(assert.fail, undefined, {
      editor: () => editorRef.current, project: doc => doc, reconcile: merged => { local = merged; },
    }) };
    owner.session.remember('c', before);
    const home = '/api/v1/canvases/c';
    const run = home + '/executions/' + edit.executionId;
    const http = t.mock.method(globalThis, 'fetch', async (url, { method, body, headers }) => {
      const path = new URL(url, window.location).pathname;
      calls.push([method, path]);
      if (path === home) return Response.json({ id: 'c', projectId: 'p', revision: completed ? 2 : 1,
        document: completed ? after : before, nodeStates: [] });
      if (path === run + '/recover') {
        assert.equal(headers.get('X-Canvas-Editor'), editor.token);
        assert.match(JSON.parse(body).requestId, /^[0-9a-f-]{36}$/);
        return Response.json(edit, { status: 202 });
      }
      assert.equal(path, run);
      completed = true;
      return Response.json({ ...edit, status: 'succeeded' });
    });
    startRecovery({ canvasId: 'c', states: [{ nodeId: 'n', outputVersion: 1 }], restoredNodes: nodes,
      saveSessionRef: { current: owner }, editorRef, syncRef: { current: { local: () => local } },
      signal: controller.signal, isCurrent: () => !controller.signal.aborted,
      setNodes: update => { nodes = update(nodes); }, setCanvasRevision: value => { revision = value; },
      initialPending: new Map([[edit.executionId, { ...edit, status: 'failed', canRecover: true }]]),
    });
    await new Promise(resolve => setImmediate(resolve));
    await advance();
    assert.equal(toast().type, 'warning');
    assert.equal(toast().action.label, label);
    const click = toast().action.onClick;
    editorRef.current = null;
    assert.equal(click(), false);
    assert.deepEqual(calls, [['GET', home]]);
    editorRef.current = editor;
    click();
    click();
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(isCanvasOutputProtected(nodes[0]));
    await advance();
    assert.deepEqual(calls, [['GET', home], ['POST', run + '/recover'], ['GET', run], ['GET', home]]);
    assert.equal(isCanvasOutputProtected(nodes[0]), false);
    assert.deepEqual([revision, owner.savedRevision], [2, 2]);
    assert.equal(local.records[0].x, 40);
    assert.equal(local.records[1].id, edit.targetNodeId);
    assert.deepEqual(local.businessBindings, after.businessBindings);
    assert.deepEqual(events.splice(0), ['c']);
    assert.deepEqual([toast().type, toast().message], ['success', name + '完成']);
    controller.abort();
    http.mock.restore();
  }
});
