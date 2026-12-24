import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { subjectListFixture } from './lib/subject-list-fixture.mjs';

const source = readFileSync(new URL('../src/pages/Home.jsx', import.meta.url), 'utf8');
const start = source.indexOf('      const refreshed = await refreshSubjects(', source.indexOf('await pollScriptTask(subjectTaskResponse'));
const end = source.indexOf('\n    } catch (err)', start);
assert.ok(start > 0 && end > start);
const body = source.slice(start, end);
const subjects = [{ id: 'c', kind: 'character' }, { id: 's', kind: 'scene' }, { id: 'p', kind: 'prop' }];

function harness() {
  const h = subjectListFixture();
  const { state } = h;
  state.cleared = [];
  state.toasts = [];
  const deps = {
    ...h.deps, outcomeNotice: '', projectId: 'a', ownerId: 'user', projectName: '甲', extractionSession: 1,
    isCurrent: () => h.deps.getAuthSessionGeneration() === 1 && h.deps.getToken(),
    isActiveProject: () => h.owner.current?.id === 'a' && h.owner.current.session === 1,
    clearPendingSubjectExtraction: (...args) => state.cleared.push(args),
    showToast: (...args) => state.toasts.push(args),
  };
  const run = () => new Function(...Object.keys(deps), `return (async () => {${body}})()`)(...Object.values(deps));
  return { ...h, run };
}

test('抽取完成后一次读取更新三类列表，释放锁并清除本项目的任务记录', async () => {
  const h = harness(); const pending = h.run();
  assert.deepEqual(h.requests.map(r => r.args), [['a']]);
  assert.deepEqual(h.state.read, { loading: true, error: false });
  assert.equal(h.deps.subjectInFlight.current, true);
  assert.deepEqual(h.state.cleared, []);
  h.requests[0].resolve(subjects); await pending;
  assert.deepEqual(h.state.chars.map(s => s.id), ['c']);
  assert.deepEqual(h.state.scenes.map(s => s.id), ['s']);
  assert.deepEqual(h.state.props.map(s => s.id), ['p']);
  assert.deepEqual(h.state.steps, ['subject']);
  assert.deepEqual(h.state.read, { loading: false, error: false });
  assert.deepEqual(h.state.cleared, [['a', 'user']]);
  assert.deepEqual(h.state.toasts, [['「甲」主体抽取完成', 'success', { duration: 8000 }]]);
  assert.equal(h.deps.subjectInFlight.current, false);
});
for (const result of ['resolve', 'reject']) {
  for (const boundary of ['leave', 'changeSession', 'logout']) {
    test(`${boundary} 后迟到的 ${result} 不更新列表、读取状态、任务记录或提示`, async () => {
      const h = harness(); const pending = h.run(); h[boundary]();
      const before = structuredClone(h.state);
      h.requests[0][result](result === 'resolve' ? subjects : Error('断网'));
      await pending;
      assert.deepEqual(h.state, before);
      assert.equal(h.deps.subjectInFlight.current, false);
    });
  }
  test(`抽取刷新被更新的读取取代时，旧 ${result} 不回写，也不释放新锁`, async () => {
    const h = harness(); const pending = h.run();
    const next = h.refresh();
    const before = structuredClone(h.state);
    h.requests[0][result](result === 'resolve' ? subjects : Error('断网'));
    await pending;
    assert.deepEqual(h.state, before);
    assert.equal(h.deps.subjectInFlight.current, true);
    h.requests[1].resolve([{ id: 'new', kind: 'prop' }]); await next;
    assert.deepEqual(h.state.props.map(s => s.id), ['new']);
    assert.deepEqual(h.state.chars, []);
    assert.deepEqual(h.state.scenes, []);
    assert.equal(h.deps.subjectInFlight.current, false);
  });
}
for (const empty of [false, true]) {
  test(`完整抽取后${empty ? '列表为空' : '读取断网'}，保留原列表和任务并释放锁，不自动补读`, async () => {
    const h = harness(); const pending = h.run();
    const before = structuredClone(h.state);
    if (empty) h.requests[0].resolve([]); else h.requests[0].reject(Error('断网'));
    await assert.rejects(pending, empty ? /暂未读取到主体数据.*重试/ : /断网/);
    assert.deepEqual(h.state, { ...before, read: { loading: false, error: true } });
    assert.equal(h.requests.length, 1);
    assert.equal(h.deps.subjectInFlight.current, false);
  });
}
