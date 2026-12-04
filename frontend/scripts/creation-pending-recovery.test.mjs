import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { deferred, mockFetch, request, storage } from './lib/mio-contract-harness.mjs';
import { flush, hookFixture } from './lib/workbench-hook-harness.mjs';
import { mergeCreationRecoveryResults } from '../src/utils/CreationRecoveryResults.js';

test('多任务恢复：部分明确失败可保留其他成功媒体及编号', () => {
  const result = mergeCreationRecoveryResults([{ failed: true }, { images: ['a'], cardIds: ['1'] }, { images: ['b'], cardIds: ['2'] }]);
  assert.deepEqual(result.images, ['a', 'b']);
  assert.deepEqual(result.cardIds, ['1', '2']);
});
test('多任务恢复：任一结果未完整时不能消费整组快照', () => {
  assert.throws(() => mergeCreationRecoveryResults([{ images: ['a'] }, { images: [] }]), error => !error.taskFailed);
  assert.throws(() => mergeCreationRecoveryResults([{ failed: true }, { failed: true }]), error => error.taskFailed);
});
const storeSource = readFileSync(new URL('../src/utils/CreationPendingStore.js', import.meta.url), 'utf8');
function fixture(raw = '[]') {
  const state = { raw, fail: false, silent: false };
  const entries = new Map();
  const storage = {
    get length() { return entries.size; },
    key: index => [...entries.keys()][index],
    getItem: key => key === 'miioo_pending_tasks' ? state.raw : entries.get(key) ?? null,
    setItem: (key, value) => { if (state.fail) throw new Error('空间不足'); if (!state.silent) entries.set(key, value); },
  };
  const factory = new Function('localStorage', storeSource.replaceAll('export ', '') + '\nreturn createCreationPendingStore;')(storage);
  return { state, store: factory(() => storage) };
}
const record = (extra = {}) => ({ ownerId: 'a', genId: 'g', genType: 'image', tab: 'image', count: 1, ...extra });
for (const raw of ['{', '{}', '[null]', '[{"genId":"g","genType":"image","count":-1}]']) {
  test(`损坏记录不覆盖：${raw}`, () => {
    const { state, store } = fixture(raw);
    assert.doesNotThrow(() => store.assertReady('a'));
    assert.doesNotThrow(() => store.save(record()));
    assert.equal(state.raw, raw);
  });
}
test('未知提交允许独立新任务，账号记录仍隔离', () => {
  const { store } = fixture();
  store.save(record());
  assert.doesNotThrow(() => store.assertReady('a'));
  store.assertReady('b');
  assert.deepEqual(store.list('b'), []);
  store.save(record({ taskId: 't', taskIds: ['t', 't2'] }));
  store.assertReady('a');
  assert.deepEqual(store.list('a')[0].taskIds, ['t', 't2']);
});
test('旧记录无归属保留但不认领', () => {
  const { state, store } = fixture(JSON.stringify([record({ ownerId: undefined, taskId: 'old' })]));
  const raw = state.raw;
  assert.doesNotThrow(() => store.assertReady('a'));
  assert.deepEqual(store.list('a'), []);
  assert.equal(state.raw, raw);
});
test('迟到编号写入失败驻留会话，清理失败不丢磁盘记录', () => {
  const { state, store } = fixture();
  store.save(record());
  state.fail = true;
  assert.doesNotThrow(() => store.save(record({ taskId: 'late' })));
  assert.equal(store.list('a')[0].taskId, 'late');
  assert.doesNotThrow(() => store.assertReady('a'));
  assert.doesNotThrow(() => store.remove('a', 'g'));
  state.fail = false;
  store.save(record({ taskId: 'late' }));
  store.assertReady('a');
  store.remove('a', 'g');
  assert.deepEqual(store.list('a'), []);
});

const api = await import('../src/api/creation.js');
const pending = await import('../src/utils/CreationPendingStore.js');
const id = (n) => 'a0000000-0000-4000-8000-' + String(n).padStart(12, '0');
async function setup(props = {}) {
  globalThis.localStorage = storage();
  request.setAuthSession({ userId: 'a', sessionId: crypto.randomUUID() });
  const reports = [];
  const hook = await hookFixture('../../src/components/creation/useCreationGeneration.js', 'useCreationGeneration', { ...api, ...pending, ...request });
  const parameters = { userId: 'a', onReport: (...values) => reports.push(values), onPublished: () => {}, ...props };
  return { hook, parameters, reports };
}

test('生成受理后按同一编号 GET，关闭页面不发 POST 或取消且保留账号记录', async () => {
  const { hook, parameters } = await setup();
  const wait = deferred();
  const calls = mockFetch([{ jobId: id(1), status: 'accepted' }, () => wait.promise]);
  await hook.render(parameters).submit('image', async () => ({ modelRef: 'one', parameters: { prompt: '创作' } }));
  await flush();
  assert.deepEqual(calls.map(call => call.options.method ?? 'GET'), ['POST', 'GET']);
  hook.unmount();
  assert.equal(calls[1].options.signal.aborted, true);
  assert.equal(pending.readWorkbenchPending('a')[0].id, id(1));
  assert.deepEqual(pending.readWorkbenchPending('b'), []);
  wait.resolve(Response.json({ jobId: id(1), status: 'completed', outputs: [{ index: 0, assetId: id(2) }] }));
  await flush();
  assert.equal(pending.readWorkbenchPending('a').length, 1);
});

test('有编号的编辑刷新仅 GET 接续，相同用途元数据恢复且不持久化临时地址', async () => {
  const results = [];
  const { hook, parameters } = await setup({ onEdited: job => { results.push(job); return { originalUrl: 'https://cos.test/fresh' }; } });
  pending.writeWorkbenchPending('a', { id: id(2), type: 'media', active: true, status: 'queued',
    edit: { kind: 'video', mode: 'trim', sourceId: id(3), preview: 'blob:discard' } });
  assert.doesNotMatch(localStorage.getItem(localStorage.key(0)), /blob:/);
  const calls = mockFetch([{ jobId: id(2), status: 'succeeded', outputs: [{ assetId: id(4), role: 'primary' }] }]);
  hook.render(parameters);
  await flush();
  assert.deepEqual(calls.map(call => [call.options.method ?? 'GET', call.url]), [['GET', '/api/v1/compute/media/' + id(2)]]);
  assert.equal(results[0].edit.mode, 'trim');
  assert.deepEqual(pending.readWorkbenchPending('a'), []);
  hook.unmount();
});

test('存储失败不使已受理任务重发，历史仍发布；未知登记保留用于同编号查询', async () => {
  const published = [];
  const { hook, parameters, reports } = await setup({ onPublished: job => published.push(job) });
  const disk = globalThis.localStorage;
  disk.setItem = () => { throw new Error('已满'); };
  const calls = mockFetch([{ id: id(6), state: 'accepted' },
    { id: id(6), state: 'completed', outputs: [{ index: 0, assetId: id(7) }] }]);
  await hook.render(parameters).submit('video', async () => ({ modelRef: 'x', expectedCapabilitiesVersion: '1', parameters: { mode: 'text_to_video', prompt: '画面' } }));
  await flush();
  assert.equal(published[0].id, id(6));
  assert.equal(calls.filter(call => call.options.method === 'POST').length, 1);
  assert.ok(reports.some(([level]) => level === 'warning'));
  hook.unmount();
});
