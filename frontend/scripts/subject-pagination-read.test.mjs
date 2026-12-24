import assert from 'node:assert/strict';
import test from 'node:test';
import { subjectListFixture } from './lib/subject-list-fixture.mjs';

const list = [
  { id: 'p', kind: 'prop' }, { id: 'c', kind: 'character' },
  ...Array.from({ length: 26 }, (_, i) => ({ id: i, name: String(i), kind: 'scene' })),
];

test('同帧重复重试只请求一次，全量分组不截断第 20 项后的场景', async () => {
  const h = subjectListFixture();
  const pending = h.retry();
  await h.retry();
  assert.equal(h.requests.length, 1);
  assert.deepEqual(h.requests[0].args, ['a']);
  h.requests[0].resolve(list);
  await pending;
  assert.equal(h.state.scenes.length, 26);
  assert.deepEqual(h.state.chars.map(s => s.id), ['c']);
  assert.deepEqual(h.state.props.map(s => s.id), ['p']);
  assert.deepEqual(h.state.steps, ['subject']);
  assert.equal(h.deps.subjectInFlight.current, false);
});

test('列表失败保留所有已编辑卡片，重试整表后按新结果替换', async () => {
  const h = subjectListFixture();
  const pending = h.retry();
  h.requests[0].reject(Error('offline'));
  await pending;
  assert.deepEqual(h.state.chars, [{ id: 'edited' }]);
  assert.deepEqual(h.state.scenes, [{ id: 'old' }]);
  assert.deepEqual(h.state.read, { error: true, loading: false });
  const retry = h.retry();
  assert.deepEqual(h.requests[1].args, ['a']);
  h.requests[1].resolve([{ id: 'new', kind: 'scene' }]);
  await retry;
  assert.deepEqual(h.state.chars, []);
  assert.deepEqual(h.state.scenes.map(s => s.id), ['new']);
  assert.deepEqual(h.state.read, { error: false, loading: false });
  assert.deepEqual(h.state.steps, ['subject']);
});

for (const boundary of ['project', 'session', 'unmount', 'logout']) {
  for (const outcome of ['resolve', 'reject']) {
    test(`${boundary} 变化后列表 ${outcome} 不回写`, async () => {
      const h = subjectListFixture();
      const pending = h.refresh();
      if (boundary === 'session') h.changeSession();
      if (boundary === 'logout') h.logout();
      if (boundary === 'unmount') h.leave();
      if (boundary === 'project') h.owner.current.id = 'b';
      const before = structuredClone(h.state);
      h.requests[0][outcome](list);
      await pending;
      assert.deepEqual(h.state, before);
    });
  }
}

for (const outcome of ['resolve', 'reject']) {
  test(`子页刷新取代旧读，旧读 ${outcome} 不能释放新锁或覆盖编辑`, async () => {
    const h = subjectListFixture();
    const old = h.refresh();
    const fresh = h.refresh();
    h.requests[0][outcome](list);
    await old;
    assert.equal(h.deps.subjectInFlight.current, true);
    assert.deepEqual(h.state.chars, [{ id: 'edited' }]);
    h.requests[1].resolve([{ id: 'new', kind: 'character' }]);
    await fresh;
    assert.equal(h.deps.subjectInFlight.current, false);
    assert.deepEqual(h.state.chars.map(s => s.id), ['new']);
    assert.deepEqual(h.state.scenes, []);
  });
}
