import { test } from 'node:test';
import assert from 'node:assert/strict';
import { editReceipt, fixture, tabStorage } from './lib/creation-media-edits.mjs';

const trim = { mode: 'trim', start_time: 0, end_time: 4.2, duration: 12 };

test('剪辑在受理时写入独立轮次，重复点击共享请求，切换会话不改变完成归属', async () => {
  const pending = Promise.withResolvers();
  let body;
  const f = fixture('video', { api: {
    submit: async args => { body = args; return editReceipt(args, 'queued'); },
    getTurn: async args => { assert.equal(args.turnId, 'turn-' + body.requestId); return pending.promise; },
  } });
  const one = f.submit(trim);
  assert.equal(one, f.submit(trim));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(f.changes, [['s', 'queued']]);
  assert.equal(f.store.getState().turns.s['turn-' + body.requestId].state, 'queued');
  assert.deepEqual(body.input.parameters, { startSeconds: 0, endSeconds: 4.2 });
  f.store.selectSession('other');
  pending.resolve(editReceipt(body).turn);
  assert.equal((await one).videoUrl, '/original');
  assert.equal(f.store.getState().activeSessionId, 'other');
  assert.equal(f.store.getState().turnPages.s.ids.length, 2);
  assert.deepEqual(f.changes.at(-1), ['s', 'ready']);
  assert.equal(f.storage.data.size, 0);
});

for (const point of ['提交', '读取']) test(point + '时断网，重新打开只查原请求，参数改变不发第二次 POST', async () => {
  const storage = tabStorage();
  let body;
  const f = fixture('video', { storage, api: {
    submit: async args => { body = args; if (point === '提交') throw Error('offline'); return editReceipt(body, 'accepted'); },
    getTurn: async () => { throw Error('offline'); },
  } });
  await assert.rejects(f.submit(trim), /offline/);
  assert.equal(storage.data.size, 1);
  const g = fixture('video', { storage, api: { findSubmission: async args => {
    assert.deepEqual(args, { requestId: body.requestId, sessionId: 's' });
    return editReceipt(body);
  } } });
  assert.equal((await g.submit({ ...trim, end_time: 5 })).videoUrl, '/original');
  assert.equal(g.calls.length, 0);
  assert.equal(storage.data.size, 0);
});

for (const change of ['账号', '删除']) test(change + '后拒绝迟到的视频结果', async () => {
  const f = fixture('video', { api: { submit: async body => {
    if (change === '账号') f.store.reset('other');
    else f.store.removeSession('s');
    return editReceipt(body);
  } } });
  await assert.rejects(f.submit(trim), { name: 'AbortError' });
  assert.deepEqual(f.changes, []);
  assert.equal(f.store.getState().turns.s, undefined);
});

for (const [key, patch] of Object.entries({
  session: r => { r.session.id = 'other'; },
  mode: r => { r.turn.input = { ...r.turn.input, operation: 'video.upscale' }; },
  type: r => { r.turn.cards[0].type = 'image'; },
  source: r => { r.turn.input = { ...r.turn.input, source: { ...r.turn.input.source, cardIndex: 1 } }; },
  overwrite: r => { r.turn.id = 'origin'; },
  url: r => { delete r.turn.cards[0].originalUrl; },
  task: r => { r.turn.taskId = null; },
  taskKind: r => { r.turn.taskKind = 'video'; },
  request: r => { r.turn.requestId = 'other'; },
})) test('回执错配不得落入会话，原请求可查回 ' + key, async () => {
  const f = fixture('video', { api: { submit: async body => {
    const result = editReceipt(body);
    patch(result);
    return result;
  } } });
  await assert.rejects(f.submit(trim));
  assert.deepEqual(f.store.getState().turnPages.s.ids, ['origin']);
  assert.equal(f.storage.data.size, 1);
});

test('终态失败保留独立轮次，下次明确操作使用新编号', async () => {
  const ids = [];
  const f = fixture('video', { api: { submit: async body => {
    ids.push(body.requestId);
    return editReceipt(body, ids.length === 1 ? 'failed' : 'ready');
  } } });
  await assert.rejects(f.submit(trim), /未完成/);
  assert.equal(f.store.getState().turns.s['turn-' + ids[0]].state, 'failed');
  await f.submit(trim);
  assert.notEqual(ids[0], ids[1]);
});

test('单帧仅发一个时间点，生成 JPEG 图片卡片', async () => {
  const f = fixture('video');
  const card = await f.submit({ mode: 'frame_extract', timestamp: 0 });
  assert.deepEqual(f.calls[0].input.parameters, { timestamp: 0 });
  assert.equal(card.type, 'image');
  assert.equal(card.imageUrl, '/original');
  for (const timestamp of [-1, 3601, [1], 10]) {
    await assert.rejects(f.submit({ mode: 'frame_extract', timestamp, duration: 10 }));
  }
  assert.equal(f.calls.length, 1);
});

test('已确认的轮次、任务和序号不能在后续读取时被替换', async () => {
  for (const patch of [{ taskId: 'wrong' }, { id: 'wrong' }, { sequence: 3 }]) {
    let body;
    const f = fixture('video', { api: {
      submit: async args => { body = args; return editReceipt(args, 'queued'); },
      getTurn: async () => ({ ...editReceipt(body).turn, ...patch }),
    } });
    await assert.rejects(f.submit(trim));
    assert.deepEqual(f.changes, [['s', 'queued']]);
    assert.equal(JSON.parse([...f.storage.data.values()][0]).taskId, 'job');
  }
});

test('凭证换代阻止旧请求读取，新编辑重新获取本次信号', async () => {
  let auth = new AbortController();
  let reads = 0;
  let body;
  const f = fixture('video', {
    getEditSignal: () => auth.signal,
    wait: async () => { auth.abort(); auth = new AbortController(); },
    api: {
      submit: async args => { body = args; return editReceipt(body, 'queued'); },
      getTurn: async () => { reads++; return editReceipt(body).turn; },
      findSubmission: async () => editReceipt(body),
    },
  });
  await assert.rejects(f.submit(trim), { name: 'AbortError' });
  assert.equal(reads, 0);
  assert.equal((await f.submit(trim)).status, 'ready');
  assert.equal(f.storage.data.size, 0);
});
