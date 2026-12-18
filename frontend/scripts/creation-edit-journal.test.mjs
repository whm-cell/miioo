import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createEditJournal } from '../src/components/creation/CreationEditJournal.js';
import { tabStorage, fixture } from './lib/creation-media-edits.mjs';

const source = { type: 'creation_turn', turnId: 'origin', cardIndex: 0, assetId: 'asset' };
test('标签页只保存原请求身份，相同来源按账号与操作隔离', () => {
  const disk = tabStorage();
  const a = createEditJournal('a', disk);
  const b = createEditJournal('b', disk);
  a.save(source, 'audio.trim', { requestId: 'r' });
  assert.deepEqual(a.read(source, 'audio.trim'), { requestId: 'r' });
  assert.equal(b.read(source, 'audio.trim'), null);
  assert.equal(a.read(source, 'audio.speed'), null);
  a.remove(source, 'audio.trim', 'old');
  assert.equal(a.read(source, 'audio.trim').requestId, 'r');
  a.remove(source, 'audio.trim', 'r');
  assert.equal(disk.data.size, 0);
});
test('查回暂无记录不得重新提交', async () => {
  let count = 0;
  const f = fixture('video', { api: { submit: async () => { count++; throw Error('offline'); }, findSubmission: async () => null } });
  await assert.rejects(f.submit({ mode: 'upscale', resolution: '4K' }));
  await assert.rejects(f.submit({ mode: 'upscale', resolution: '1080P' }), /尚未确认/);
  assert.equal(count, 1);
  assert.equal(f.storage.data.size, 1);
});
for (const status of [409, 503]) test('仅客户端明确拒绝释放待确认身份 ' + status, async () => {
  const f = fixture('image', { api: { submit: async () => { throw Object.assign(Error('failure'), { status, code: 'SESSION_DELETED' }); } } });
  await assert.rejects(f.submit({ mode: 'upscale', target_resolution: '2K' }));
  assert.equal(f.storage.data.size, status === 409 ? 0 : 1);
});
