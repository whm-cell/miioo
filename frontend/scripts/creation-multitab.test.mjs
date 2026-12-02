import assert from 'node:assert/strict';
import test from 'node:test';
import { deferred, mockFetch, request, storage } from './lib/mio-contract-harness.mjs';
import { flush, hookFixture } from './lib/workbench-hook-harness.mjs';

const api = await import('../src/api/creation.js');
const pending = await import('../src/utils/CreationPendingStore.js');
const uuid = n => 'a0000000-0000-4000-8000-' + String(n).padStart(12, '0');
const response = (id, state = 'accepted') => api.readWorkbenchJob('image', { jobId: id, status: state });

test('两个标签页独立保存、更新和结束，不覆盖彼此记录', () => {
  const disk = storage();
  pending.writeWorkbenchPending('a', response(uuid(1)), disk);
  pending.writeWorkbenchPending('a', response(uuid(2)), disk);
  pending.writeWorkbenchPending('a', response(uuid(1), 'submitted'), disk);
  pending.writeWorkbenchPending('a', response(uuid(2), 'completed'), disk);
  assert.deepEqual(pending.readWorkbenchPending('a', disk).map(job => [job.id, job.hasAsyncIdentity]), [[uuid(1), true]]);
  assert.deepEqual(pending.readWorkbenchPending('b', disk), []);
});

test('迟到任务编号触发 GET，重复通知不重复查询，移除本地记录也不取消已发查询', async () => {
  globalThis.localStorage = storage();
  request.setAuthSession({ userId: 'owner-a', sessionId: 'one' });
  const wait = deferred();
  const calls = mockFetch([() => wait.promise]);
  const hook = await hookFixture('../../src/components/creation/useCreationGeneration.js', 'useCreationGeneration', { ...api, ...pending, ...request });
  let published;
  const props = { userId: 'owner-a', onPublished: job => { published = job; }, onReport: () => {} };
  hook.render(props);
  assert.equal(calls.length, 0);
  const entry = response(uuid(8));
  pending.writeWorkbenchPending('owner-a', entry);
  const storageEvent = () => Object.assign(new Event('storage'), { key: pending.workbenchPendingPrefix('owner-a') + 'image:' + entry.id });
  window.dispatchEvent(storageEvent());
  window.dispatchEvent(storageEvent());
  await flush();
  assert.equal(calls.length, 1);
  pending.writeWorkbenchPending('owner-a', { ...entry, status: 'completed', active: false });
  window.dispatchEvent(storageEvent());
  assert.equal(calls[0].options.signal.aborted, false);
  wait.resolve(Response.json({ jobId: entry.id, status: 'completed', outputs: [{ index: 0, assetId: uuid(2) }] }));
  await flush();
  assert.equal(published.id, entry.id);
  assert.equal(calls[0].options.method, undefined);
  hook.unmount();
  assert.deepEqual(pending.readWorkbenchPending('owner-a'), []);
});

test('多次暂时性 GET 失败后仍沿原任务读取，不发生成 POST', async () => {
  const retry = () => Response.json({ error: { code: 'TEMPORARY', message: '暂时不可用' } }, { status: 503 });
  const calls = mockFetch([...Array(7).fill(retry), { jobId: uuid(2), status: 'completed', outputs: [{ index: 0, assetId: uuid(3) }] }]);
  const job = await api.waitForWorkbenchJob('image', { jobId: uuid(2), status: 'accepted' }, { intervalMs: 0 });
  assert.equal(job.outputs[0].index, 0);
  assert.equal(calls.length, 8);
  assert.ok(calls.every(call => call.options.method === undefined));
});
