import assert from 'node:assert/strict';
import test from 'node:test';
import { createCanvasEditLease } from '../src/components/canvas/CanvasEditLease.js';
import { createCanvasSaveSession } from '../src/components/canvas/CanvasSaveSession.js';

const drain = () => new Promise(resolve => setImmediate(resolve));

test('只读无心跳，接管使用最新持有人，续约失效后不再写，重新确认后只释放新凭证一次', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const calls = [];
  const results = [
    { granted: false, holderId: 'first' }, { granted: false, holderId: 'second' },
    { granted: true }, { granted: true }, { granted: false },
    { granted: false, holderId: 'third' }, { granted: true }, { granted: false },
  ];
  let state;
  const session = createCanvasEditLease('c', async (id, body, options) => {
    assert.equal(id, 'c');
    calls.push({ ...body, options });
    return results.shift();
  }, next => { state = next; }, () => true);
  await session.enter();
  assert.equal(state.kind, 'readonly');
  t.mock.timers.tick(60_000);
  assert.equal(calls.length, 1);
  await session.enter(true);
  assert.equal(calls[1].expectedHolderId, 'first');
  assert.equal(state.holderId, 'second');
  await session.enter(true);
  assert.equal(calls[2].expectedHolderId, 'second');
  const old = state.editor;
  assert.ok(old.current());
  t.mock.timers.tick(19_999);
  assert.equal(calls.length, 3);
  t.mock.timers.tick(1);
  await drain();
  assert.equal(calls[3].token, old.token);
  t.mock.timers.tick(20_000);
  await drain();
  assert.equal(state.kind, 'lost');
  assert.equal(old.current(), false);
  t.mock.timers.tick(60_000);
  assert.equal(calls.length, 5);
  await session.enter(true);
  assert.equal(calls[6].expectedHolderId, 'third');
  const fresh = state.editor;
  assert.notEqual(fresh.token, old.token);
  old.lost();
  assert.ok(fresh.current());
  session.dispose();
  session.dispose();
  assert.equal(fresh.current(), false);
  assert.equal(calls[7].token, fresh.token);
  assert.equal(calls[7].options.keepalive, true);
  assert.deepEqual(calls.map(call => call.action),
    ['acquire', 'takeover', 'takeover', 'renew', 'renew', 'acquire', 'takeover', 'release']);
});

test('已离开的会话只释放迟到的成功授权，不开启心跳或覆盖新会话', async () => {
  const pending = Promise.withResolvers();
  const calls = [];
  const states = [];
  const lease = createCanvasEditLease('c', async (_, body) => {
    calls.push(body);
    return body.action === 'acquire' ? pending.promise : { granted: false };
  }, state => states.push(state.kind), () => true);
  const open = lease.enter();
  lease.dispose();
  pending.resolve({ granted: true });
  await open;
  assert.deepEqual(states, ['acquiring']);
  assert.deepEqual(calls.map(c => c.action), ['acquire', 'release']);
  assert.equal(calls[0].token, calls[1].token);
});

test('409 失权立即停止续租和已排队的保存与节点操作，不读远端合并或重试', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const actions = [];
  let state;
  const lease = createCanvasEditLease('c', async (_, body) => {
    actions.push(body.action);
    return { granted: true };
  }, next => { state = next; }, () => true);
  await lease.enter();
  const { editor } = state;
  const pending = Promise.withResolvers();
  const session = createCanvasSaveSession(async () => {
    actions.push('save');
    await pending.promise;
    editor.lost();
    throw Object.assign(new Error('失权'), { status: 409, code: 'CANVAS_EDIT_LOST' });
  }, undefined, { current: editor.current, read: async () => actions.push('read') });
  session.remember('c', { records: [] });
  const queued = Promise.allSettled([
    session.save('c', 1, { records: [] }), session.save('c', 1, { records: [] }),
    session.mutate(() => actions.push('mutate')), session.recover(),
  ]);
  pending.resolve();
  assert.deepEqual((await queued).map(r => r.status), Array(4).fill('rejected'));
  assert.equal(state.kind, 'lost');
  t.mock.timers.tick(60_000);
  lease.dispose();
  assert.deepEqual(actions, ['acquire', 'save']);
});

test('接管先读完所有在途任务，未受理文本不重发，已受理任务只查询', async () => {
  const { listCanvasPending, takeOverCanvasNodes, followCanvasExecutions } = await import('../src/components/canvas/CanvasExecutionRecovery.js');
  const states = ['old', 'accepted'].map(nodeId => ({ nodeId, outputVersion: 0 }));
  const jobs = [{ canvasId: 'c', nodeId: 'accepted', executionId: 'e', status: 'running' }];
  const calls = [];
  const args = { canvasId: 'c', states, signal: new AbortController().signal, current: () => true,
    list: async (_, { cursor }) => {
      calls.push(cursor);
      return cursor ? { items: jobs } : { items: [], nextCursor: 'next' };
    } };
  const initialPending = await listCanvasPending(args);
  const nodes = states.map(({nodeId}) => ({ id: nodeId, type: 'text', data: {
    content: '保留正文', textSubmission: { status: 'preparing', clientSubmissionId: nodeId },
  } }));
  const restored = takeOverCanvasNodes(nodes, initialPending);
  assert.equal(restored[0].data.content, '保留正文');
  assert.equal(restored[0].data.textSubmission, undefined);
  assert.equal(restored[1].data.textSubmission, undefined);
  assert.deepEqual(restored[1].data.generationTaskIds, ['e']);
  await followCanvasExecutions({ ...args, initialPending, wait: async () => {},
    get: async (_, id) => { calls.push(id); return { ...jobs[0], status: 'succeeded' }; },
    apply: async (_, id) => calls.push(id), report: assert.fail });
  assert.deepEqual(calls, [undefined, 'next', null, 'e', 'accepted']);
});
