import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fixture, editReceipt, tabStorage } from './lib/creation-media-edits.mjs';

const speed = { mode: 'audio_speed', speed: 1.5, preserve_pitch: true };
const source = 'library_item';
test('资产音频受理和发布刷新相同会话，双击共用请求，下一次编辑重新生成请求号', async () => {
  const ids = [];
  let body;
  const f = fixture('audio', { api: {
    submit: async args => {
      ids.push(args.requestId);
      body = args;
      assert.equal(args.kind, 'media.edit');
      assert.equal('sessionId' in args, false);
      assert.deepEqual(args.input, { operation: 'audio.speed', source: { type: source, itemId: 'record', assetId: 'asset' },
        parameters: { speed: 1.5, preservePitch: true } });
      return editReceipt(body, 'accepted');
    },
    getTurn: async () => editReceipt(body).turn,
  } });
  const first = f.submit(speed, source);
  assert.equal(first, f.submit(speed, source));
  assert.equal((await first).audioUrl, '/original');
  assert.deepEqual(f.changes, [['daily-id', 'accepted'], ['daily-id', 'ready']]);
  assert.equal(f.storage.data.size, 0);
  await f.submit(speed, source);
  assert.equal(new Set(ids).size, 2);
});

test('跨日查回沿用已受理目标，不采信标题或新参数', async () => {
  const storage = tabStorage();
  let body;
  const f = fixture('audio', { storage, api: {
    submit: async args => { body = args; return editReceipt(body, 'queued'); },
    getTurn: async () => { throw Error('offline'); },
  } });
  await assert.rejects(f.submit(speed, source), /offline/);
  const g = fixture('audio', { storage, api: { findSubmission: async args => {
    assert.equal(args.requestId, body.requestId);
    const r = editReceipt(body);
    r.session.title = '明天再看';
    return r;
  } } });
  await g.submit({ ...speed, speed: 2 }, source);
  assert.deepEqual(g.calls, []);
  assert.deepEqual(g.changes, [['daily-id', 'ready']]);
});

for (const [key, patch] of Object.entries({
  '仅资产': r => { delete r.turn; },
  '请求替换': r => { r.requestId = 'wrong'; },
  '任务替换': r => { r.turn.taskId = 'wrong'; },
  '会话替换': r => { r.session.id = r.turn.sessionId = 'wrong'; },
  '覆盖源': r => { r.turn.id = 'record'; },
  '未发布': r => { delete r.turn.cards[0].assetId; },
  '空地址': r => { delete r.turn.cards[0].originalUrl; },
  '截取冒领变速': r => { r.turn.input.operation = 'audio.trim'; },
})) test('查回受理音频拒绝' + key, async () => {
  let body;
  const f = fixture('audio', { api: {
    submit: async args => { body = args; return editReceipt(body, 'unknown'); },
    findSubmission: async () => { const r = editReceipt(body); patch(r); return r; },
  } });
  await assert.rejects(f.submit(speed, source), /待确认/);
  await assert.rejects(f.submit(speed, source));
  assert.equal(f.storage.data.size, 1);
  assert.equal(JSON.parse([...f.storage.data.values()][0]).taskId, 'job');
  assert.deepEqual(f.changes, [['daily-id', 'unknown']]);
});

test('音频迟到回执不写回其他账号', async () => {
  const f = fixture('audio', { api: { submit: async args => {
    f.store.reset('B');
    return editReceipt(args);
  } } });
  await assert.rejects(f.submit(speed, source), { name: 'AbortError' });
  assert.deepEqual(f.changes, []);
});
