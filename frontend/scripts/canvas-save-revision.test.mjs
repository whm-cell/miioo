import test from 'node:test';
import assert from 'node:assert/strict';
import { createCanvasEditLease } from '../src/components/canvas/CanvasEditLease.js';
import { createCanvasSaveSession } from '../src/components/canvas/CanvasSaveSession.js';
for (const changed of [true,false]) test(changed ? '远端有改动不覆盖' : '版本推进内容不变只重试一次',async()=>{
  const calls=[];
  const session=createCanvasSaveSession(async (_,b)=>{
    calls.push(b);
    if(calls.length===1) throw Object.assign(new Error('冲突'),{status:409});
    return {revision:226};
  },()=>String(calls.length),{current:()=>true,project:d=>d,read:async()=>({id:'c',revision:225,document:{y:2,x:changed?3:1}})});
  session.remember('c',{x:1,y:2});
  const save=session.save('c',224,{x:5,y:2});
  if(changed){await assert.rejects(save,/冲突/);assert.equal(calls.length,1);return;}
  assert.equal((await save).revision,226);
  assert.deepEqual(calls.map(c=>c.baseRevision),[224,225]);
  assert.notEqual(calls[0].clientSaveId,calls[1].clientSaveId);
});

for (const scenario of ['视口变化','内容已保存','其他节点变化']) test('版本472冲突：'+scenario,async()=>{
  const base={records:[{id:'a',x:0},{id:'b',x:0}],viewport:{x:0,y:0,zoom:1},businessBindings:[]};
  const local={...base,records:[{id:'a',x:20},base.records[1]]};
  const remote=scenario==='内容已保存'?local:structuredClone(base);
  if(scenario==='视口变化')remote.viewport.x=30;
  if(scenario==='其他节点变化')remote.records[1].x=50;
  const calls=[];
  const session=createCanvasSaveSession(async(_,body)=>{
    calls.push(body.baseRevision);
    if(body.baseRevision===472)throw Object.assign(new Error('冲突'),{status:409,code:'REVISION_CONFLICT'});
    return {revision:body.baseRevision+1};
  },()=>String(calls.length),{current:()=>true,project:d=>d,read:async()=>({id:'c',revision:473,document:remote})});
  session.remember('c',base);
  const save=session.save('c',472,local);
  if(scenario==='其他节点变化'){await assert.rejects(save,/冲突/);assert.deepEqual(calls,[472]);return;}
  const result=await save;
  assert.equal(result.revision,scenario==='内容已保存'?473:474);
  await session.save('c',472,base);
  assert.equal(calls.at(-1),result.revision);
});


test('双端独立修改合并，同正文以已落盘为准，后续保存不丢远端修改',async()=>{
  const base={records:[{id:'a',x:1,props:{content:'旧'}},{id:'b',props:{label:'旧'}}],businessBindings:[],viewport:{zoom:1}};
  const remote=structuredClone(base),local=structuredClone(base);
  remote.records[0].props.content='远端';remote.records[1].props.label='新';
  local.records[0].x=5;local.records[0].props.content='本地';
  let applied;
  const session=createCanvasSaveSession(async(_,body)=>{
    if(body.baseRevision===1)throw Object.assign(new Error('冲突'),{status:409});
    assert.equal(body.document.records[0].x,5);assert.equal(body.document.records[0].props.content,'远端');
    assert.equal(body.document.records[1].props.label,'新');return {revision:body.baseRevision+1};
  },()=>crypto.randomUUID(),{current:()=>true,project:d=>d,read:async()=>({id:'c',revision:2,document:remote}),reconcile:d=>{applied=d;return JSON.stringify(d);}});
  session.remember('c',base);
  const saved = await session.save('c',1,local);
  assert.equal(saved.savedKey, JSON.stringify(applied));
  await session.save('c',3,applied);
});

for (const pending of [false, true]) {
  test(`重新取得编辑权后${pending ? '恢复未确认的 PATCH，冲突只重试一次' : '刷新远端，不主动写入'}，保留本地编辑和视口`, async t => {
    const base = { records: [{ id: 'a', x: 1, props: { content: '正文' } }, { id: 'b', x: 2, props: { label: '原名' } }],
      businessBindings: [], viewport: { x: 0, y: 0, zoom: 1 } };
    let local = structuredClone(base);
    local.records[0].props.content = '本地未保存';
    local.viewport = { x: 60, y: 20, zoom: 2 };
    const remote = structuredClone(base);
    remote.records[1].props.label = '另一页保存';
    remote.viewport.x = 100;
    let state;
    const lease = createCanvasEditLease('c', async (_, { action }) => ({ granted: action !== 'renew' }),
      next => { state = next; }, () => true);
    t.after(() => lease.dispose());
    await lease.enter();
    const first = state.editor;
    const writes = [];
    const reads = [];
    const session = createCanvasSaveSession(async (_, body, { token }) => {
      writes.push({ token, body });
      if (token === first.token) throw new TypeError('网络中断');
      if (body.baseRevision === 3) throw Object.assign(new Error('版本冲突'), { status: 409, code: 'REVISION_CONFLICT' });
      return { revision: body.baseRevision + 1 };
    }, undefined, {
      editor: () => state.editor, local: () => local, project: doc => doc,
      read: async id => { reads.push(id); return { id, revision: 5, document: remote }; },
      reconcile: merged => { local = merged; return JSON.stringify(merged); },
    });
    session.remember('c', base);
    if (pending) await assert.rejects(session.save('c', 3, local), /网络中断/);
    assert.equal(session.hasPending(), pending);
    lease.offline();
    assert.equal(state.reason, 'network');
    if (pending) local = { ...local, viewport: { x: 80, y: 30, zoom: 3 } };
    await lease.verify();
    assert.equal(state.editor.entry, 'reacquire');
    assert.notEqual(first.token, state.editor.token);
    if (session.hasPending()) {
      const saved = await session.recover();
      assert.equal(saved.revision, 6);
      assert.equal(saved.savedKey, JSON.stringify(local));
      assert.deepEqual(writes.map(w => [w.token, w.body.baseRevision]), [[first.token, 3], [state.editor.token, 3], [state.editor.token, 5]]);
      assert.deepEqual(writes[0].body, writes[1].body);
      assert.notEqual(writes[1].body.clientSaveId, writes[2].body.clientSaveId);
      assert.deepEqual(writes[2].body.document, local);
    } else {
      assert.equal(await session.refresh('c', () => local), 5);
      assert.equal(writes.length, 0);
    }
    assert.equal(session.hasPending(), false);
    assert.deepEqual(reads, ['c']);
    assert.equal(local.records[0].props.content, '本地未保存');
    assert.equal(local.records[1].props.label, '另一页保存');
    assert.deepEqual(local.viewport, pending ? { x: 80, y: 30, zoom: 3 } : { x: 60, y: 20, zoom: 2 });
    await session.save('c', 3, local);
    assert.equal(writes.at(-1).body.baseRevision, pending ? 6 : 5);
  });
}

test('冲突读取中途同令牌换代也不允许新编辑器重发旧请求', async () => {
  const first = { token: 'same', current: () => editor === first };
  let editor = first;
  const writes = [];
  const read = Promise.withResolvers();
  const requested = Promise.withResolvers();
  const session = createCanvasSaveSession(async () => {
    writes.push(editor);
    throw Object.assign(new Error('版本冲突'), { status: 409, code: 'REVISION_CONFLICT' });
  }, undefined, { editor: () => editor, project: d => d,
    read: () => { requested.resolve(); return read.promise; } });
  session.remember('c', { x: 1 });
  const saving = session.save('c', 1, { x: 2 });
  await requested.promise;
  editor = { token: first.token, current: () => true };
  read.resolve({ id: 'c', revision: 2, document: { x: 1 } });
  await assert.rejects(saving, /画布会话已结束/);
  assert.deepEqual(writes, [first]);
});

test('重新核权后远端内容没有变化，只推进版本，保留尚不能序列化的本地草稿', async () => {
  const document = { records: [], businessBindings: [], viewport: { x: 0, y: 0, zoom: 1 } };
  const writes = [];
  const session = createCanvasSaveSession(async (_, body) => {
    writes.push(body.baseRevision);
    return { revision: body.baseRevision + 1 };
  }, undefined, {
    getNodes: () => [{ id: 'a', data: { outputVersion: 3 } }], project: d => d,
    read: async id => ({ id, revision: 8, document: structuredClone(document),
      nodeStates: [{ nodeId: 'a', outputVersion: 3, currentResultId: 'selected' }] }),
    reconcile: () => assert.fail('不应重建节点'),
  });
  session.remember('c', document);
  assert.equal(await session.refresh('c', () => assert.fail('不应序列化临时素材')), 8);
  assert.deepEqual(writes, []);
  await session.save('c', 5, { ...document, records: [{ id: 'draft' }] });
  assert.deepEqual(writes, [8]);
});

test('文档相同仍合入新结果节点和已知节点更新的结果，不回退旧版本', async () => {
  const document = { records: [{ id: 'n' }, { id: 'new' }], businessBindings: [] };
  const applied = [];
  const session = createCanvasSaveSession(() => assert.fail('不写入'), undefined, {
    project: value => value, getNodes: () => [{ id: 'n', data: { outputVersion: 3 } }],
    reconcile: (_, fresh) => applied.push(fresh.revision),
  });
  session.remember('c', document);
  for (const [revision, nodeId, outputVersion] of [[1, 'n', 2], [2, 'n', 4], [3, 'new', 1]]) {
    await session.refresh('c', () => document, { id: 'c', document, revision,
      nodeStates: [{ nodeId, outputVersion, currentResultId: 'r' }] });
  }
  assert.deepEqual(applied, [2, 3]);
});

for (const pending of [false, true]) test('恢复' + (pending ? '未确认保存' : '刷新') + '时剪辑两端换版，不重试覆盖任一端', async () => {
  const doc = end => ({ records: [{ id: 'cut', props: { clip: { end } } }], businessBindings: [] });
  let writes = 0;
  const local = doc(2);
  const session = createCanvasSaveSession(async () => {
    if (++writes === 1) throw new TypeError('断网');
    throw Object.assign(new Error('版本冲突'), { status: 409, code: 'REVISION_CONFLICT' });
  }, undefined, {
    local: () => local, project: d => d, read: async id => ({ id, document: doc(3), revision: 2 }),
    reconcile: () => assert.fail('不得应用有冲突的内容'),
  });
  session.remember('c', doc(1));
  if (pending) await assert.rejects(session.save('c', 1, local), /断网/);
  await assert.rejects(pending ? session.recover() : session.refresh('c', () => local),
    { status: 409, code: 'REVISION_CONFLICT', message: /剪辑工程/ });
  assert.equal(writes, pending ? 2 : 0);
  assert.deepEqual(local, doc(2));
  assert.equal(session.hasPending(), false);
});
