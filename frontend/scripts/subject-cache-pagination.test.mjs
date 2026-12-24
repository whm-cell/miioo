import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { subjectListFixture } from './lib/subject-list-fixture.mjs';

const source = readFileSync(new URL('../src/pages/Home.jsx', import.meta.url), 'utf8');
const start = source.indexOf('    const pid = activeProject.id;', source.indexOf('// 订阅主体缓存更新'));
const end = source.indexOf('\n  }, [activeProject?.id', start);
assert.ok(start > 0 && end > start);
function harness() {
  const h = subjectListFixture();
  const callbacks = {};
  const deps = {
    ...h.deps, K: { subjects: (id, type) => type },
    subscribe: (key, cb) => { callbacks[key] = cb; return () => delete callbacks[key]; },
  };
  const cleanup = new Function(...Object.keys(deps), source.slice(start, end))(...Object.values(deps));
  return { ...h, callbacks, cleanup };
}
const flush = () => new Promise(resolve => setImmediate(resolve));
const list = [{ id: 'new', kind: 'prop' }];

test('局部缓存只触发一次全量刷新，不直接回填可能残缺的内容', async () => {
  const h = harness();
  h.callbacks.character([{ id: 'partial' }]);
  assert.deepEqual(h.state.chars, [{ id: 'edited' }]);
  assert.equal(h.state.read.loading, true);
  assert.deepEqual(h.requests.map(r => r.args), [['a']]);
  h.requests[0].resolve(list); await flush();
  assert.deepEqual(h.state.props.map(s => s.id), ['new']);
  assert.deepEqual(h.state.chars, []);
  assert.deepEqual(h.state.scenes, []);
  assert.equal(h.deps.subjectInFlight.current, false);
});
test('空缓存只在服务端确认空列表后清空内容', async () => {
  const h = harness(); h.callbacks.scene([]);
  assert.equal(h.state.scenes.length, 1);
  h.requests[0].resolve([]); await flush();
  assert.deepEqual(h.state.scenes, []);
  assert.deepEqual(h.state.steps, []);
});
test('刷新失败保留旧卡片并允许整表重试', async () => {
  const h = harness(); h.callbacks.prop([]);
  h.requests[0].reject(Error()); await flush();
  assert.deepEqual(h.state.chars, [{ id: 'edited' }]);
  assert.deepEqual(h.state.read, { error: true, loading: false });
  assert.equal(h.deps.subjectInFlight.current, false);
});
for (const outcome of ['resolve', 'reject']) {
  test(`连续通知旧${outcome}不能回写或释放新锁`, async () => {
    const h = harness(); h.callbacks.character([]); h.callbacks.scene([]);
    const before = structuredClone(h.state);
    h.requests[0][outcome](list); await flush();
    assert.deepEqual(h.state, before);
    assert.equal(h.deps.subjectInFlight.current, true);
    h.requests[1].resolve(list); await flush();
    assert.equal(h.deps.subjectInFlight.current, false);
  });
  for (const boundary of ['project', 'session', 'logout']) {
    test(`${boundary}变化后${outcome}不回写也不接受新通知`, async () => {
      const h = harness(); h.callbacks.character([]);
      if (boundary === 'project') h.owner.current = { id: 'b', session: 1 };
      else if (boundary === 'session') h.changeSession();
      else h.logout();
      const before = structuredClone(h.state);
      h.requests[0][outcome](list); await flush(); h.callbacks.character([]);
      assert.deepEqual(h.state, before); assert.equal(h.requests.length, 1);
    });
  }
}
test('卸载时取消现有三类通知订阅', () => {
  const h = harness();
  assert.deepEqual(Object.keys(h.callbacks), ['character', 'scene', 'prop']);
  h.cleanup(); assert.deepEqual(Object.keys(h.callbacks), []);
});
