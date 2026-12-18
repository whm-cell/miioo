import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture, editReceipt } from './lib/creation-media-edits.mjs';
import { createConversationOutputActions } from '../src/components/creation/CreationConversationOutputActions.js';

const trim = { mode: 'audio_trim', start_time: 0.1, end_time: 3.2, duration: 10 };
const rate = { mode: 'audio_speed', speed: 0.5, preserve_pitch: true, duration: 600 };
test('双击仅追加一个截取轮次，不允许当作 TTS 取消', async () => {
  let body;
  const waiting = Promise.withResolvers();
  const f = fixture('audio', { api: {
    submit: async args => { body = args; return editReceipt(body, 'processing'); },
    getTurn: () => waiting.promise,
  } });
  const result = f.submit(trim);
  assert.equal(f.submit(trim), result);
  await new Promise(resolve => setImmediate(resolve));
  const target = { sessionId: 's', turnId: 'turn-' + body.requestId };
  const outputs = createConversationOutputActions(f.store, f.transport);
  assert.equal(await outputs.stopDubbing(null, target), false);
  assert.deepEqual(body.input.parameters, { startSeconds: 0.1, endSeconds: 3.2 });
  waiting.resolve(editReceipt(body).turn);
  assert.equal((await result).audioUrl, '/original');
  assert.equal(f.store.getState().turnPages.s.ids.length, 2);
});
for (const key of ['账号', '删除', '错配']) test(key + '发生后不写入音频回执', async () => {
  const f = fixture('audio', { api: { submit: async body => {
    const receipt = editReceipt(body);
    if (key === '账号') f.store.reset('B');
    if (key === '删除') f.store.removeSession('s');
    if (key === '错配') receipt.turn.input = { ...body.input, operation: 'audio.trim' };
    return receipt;
  } } });
  await assert.rejects(f.submit(rate));
  assert.deepEqual(f.changes, []);
});
for (const speed of [0.5, 1.15, 3]) test('变速保调 ' + speed, async () => {
  const f = fixture('audio');
  await f.submit({ ...rate, speed });
  assert.equal(f.calls[0].input.operation, 'audio.speed');
  assert.deepEqual(f.calls[0].input.parameters, { speed, preservePitch: true });
});
for (const opts of [
  ...[0.49, 3.01, 1, 1.111, NaN].map(speed => ({ ...rate, speed })),
  { ...rate, preserve_pitch: false }, { ...rate, duration: 601 },
  { ...trim, duration: 601 }, { ...trim, end_time: 0.1 }, { ...trim, start_time: 0.11 }, { ...trim, end_time: 11 },
]) test('拒绝越界的音频操作 ' + JSON.stringify(opts), async () => {
  const f = fixture('audio');
  await assert.rejects(f.submit(opts));
  assert.deepEqual(f.calls, []);
  assert.equal(f.storage.data.size, 0);
});
