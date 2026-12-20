import test from 'node:test';
import assert from 'node:assert/strict';
import { createStoryboardGenerationPersistence } from '../src/utils/StoryboardGenerationPersistence.js';

const key = 'miioo:pending_storyboard_generation:u:p';
function setup() {
  const data = new Map();
  const storage = {
    getItem: (name) => data.get(name) ?? null,
    setItem: (name, value) => data.set(name, value),
    removeItem: (name) => data.delete(name),
  };
  return { data, storage, store: createStoryboardGenerationPersistence(() => storage) };
}

// Home 页的提交、查询及归档行为由 storyboard-workflow.test.mjs 经真实页面验证。
test('空存储可提交，正常任务写入、恢复、清理完整闭环', () => {
  const { store } = setup();
  assert.equal(store.read('p', 'u'), null);
  store.write('p', 'u', { status: 'submitting' });
  store.write('p', 'u', { status: 'running', taskId: 't' });
  assert.equal(store.read('p', 'u').taskId, 't');
  store.clear('p', 'u');
  assert.equal(store.read('p', 'u'), null);
});

for (const raw of ['{', 'null', '[]', 'false', '{}',
  JSON.stringify({ ownerId: 'other', status: 'failed' }),
  JSON.stringify({ ownerId: 'u', projectId: 'other', status: 'failed' }),
  JSON.stringify({ ownerId: 'u', status: 'running' }),
  JSON.stringify({ ownerId: 'u', status: 'failed', taskId: {} }),
  JSON.stringify({ ownerId: 'u', status: 'completed' })]) {
  test(`异常原文保留且禁止覆写和清理：${raw}`, () => {
    const { store, data } = setup();
    data.set(key, raw);
    assert.equal(store.read('p', 'u').blocked, true);
    assert.throws(() => store.write('p', 'u', { status: 'submitting' }));
    assert.throws(() => store.clear('p', 'u'));
    assert.equal(data.get(key), raw);
  });
}

test('旧无账号记录阻止新提交且不自动认领', () => {
  const { store, data } = setup();
  data.set('miioo:pending_storyboard_generation:p', '{}');
  assert.equal(store.read('p', 'u').blocked, true);
  assert.throws(() => store.write('p', 'u', { status: 'submitting' }));
  assert.equal(data.has(key), false);
});

test('兼容旧的有账号键和账号字段但无项目字段记录', () => {
  const { store, data } = setup();
  data.set(key, JSON.stringify({ ownerId: 'u', status: 'running', taskId: 'original' }));
  assert.equal(store.read('p', 'u').taskId, 'original');
  store.write('p', 'u', { status: 'running', taskId: 'original' });
  assert.equal(JSON.parse(data.get(key)).projectId, 'p');
});

test('归属缺失与读取抛错不能被当成没有任务', () => {
  const { store, storage } = setup();
  assert.equal(store.read('p', null).blocked, true);
  assert.throws(() => store.write('p', null, { status: 'submitting' }));
  storage.getItem = () => { throw new Error('denied'); };
  assert.equal(store.read('p', 'u').blocked, true);
  assert.throws(() => store.write('p', 'u', { status: 'submitting' }));
});

test('取得存储对象失败也保守锁定', () => {
  const store = createStoryboardGenerationPersistence(() => { throw new Error('denied'); });
  assert.equal(store.read('p', 'u').blocked, true);
});

for (const mode of ['throw', 'silent']) {
  test(`编号保存失败后会话保留原编号并隔离账号项目：${mode}`, () => {
    const { store, storage } = setup();
    store.write('p', 'u', { status: 'submitting' });
    const originalSet = storage.setItem;
    storage.setItem = () => { if (mode === 'throw') throw new Error('quota'); };
    assert.throws(() => store.write('p', 'u', { status: 'running', taskId: 'original' }));
    assert.equal(store.read('p', 'u').taskId, 'original');
    assert.equal(store.read('p', 'other'), null);
    assert.equal(store.read('other', 'u'), null);
    // 刷新后丢失内存时，磁盘占位仍阻止重复提交。
    assert.equal(createStoryboardGenerationPersistence(() => storage).read('p', 'u').status, 'submitting');
    storage.setItem = originalSet;
    store.write('p', 'u', { status: 'running', taskId: 'original' });
    assert.equal(createStoryboardGenerationPersistence(() => storage).read('p', 'u').taskId, 'original');
  });

  test(`清理失败保留任务，恢复存储后才能清理：${mode}`, () => {
    const { store, storage } = setup();
    store.write('p', 'u', { status: 'running', taskId: 'original' });
    const originalRemove = storage.removeItem;
    storage.removeItem = () => { if (mode === 'throw') throw new Error('denied'); };
    assert.throws(() => store.clear('p', 'u'));
    assert.equal(store.read('p', 'u').taskId, 'original');
    storage.removeItem = originalRemove;
    store.clear('p', 'u');
    assert.equal(store.read('p', 'u'), null);
  });
}

test('新版占位缺分集或请求号不能续办和清理', () => {
  for (const field of ['episodeId', 'requestId']) {
    const { data, store } = setup();
    const raw = JSON.stringify({ status: 'submitting', ownerId: 'u', submissionId: 's', episodeId: 'e', requestId: 'r', [field]: null });
    data.set(key, raw);
    assert.equal(store.read('p', 'u').blocked, true);
    assert.throws(() => store.clear('p', 'u'));
    assert.equal(data.get(key), raw);
  }
});

test('有请求号的待确认操作不能当成旧记录归档或被迟到的另一笔清理', () => {
  const { store } = setup();
  const op = { episodeId: 'e', requestId: 'new', submissionId: 's', status: 'submitting' };
  store.write('p', 'u', op);
  assert.throws(() => store.supersede('p', 'u'));
  assert.throws(() => store.write('p', 'u', { ...op, requestId: 'old' }));
  assert.throws(() => store.clear('p', 'u', 'old'));
  assert.equal(store.read('p', 'u').requestId, 'new');
});

test('归档写入失败不清旧记录', () => {
  const { store, storage } = setup();
  store.write('p', 'u', { status: 'unknown' });
  storage.setItem = () => { throw new Error('存储失败'); };
  assert.throws(() => store.supersede('p', 'u'));
  assert.equal(store.read('p', 'u').status, 'unknown');
});
