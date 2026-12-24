import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { subjectReaders } from './lib/subject-list-fixture.mjs';
import { resolveEpisodeSteps, isEpisodeEditingUnlocked } from '../src/utils/EpisodeEditingProgress.js';

const source = readFileSync(new URL('../src/pages/Home.jsx', import.meta.url), 'utf8');
const body = source.match(/const loadProjectDetails = async \(projectId, requestedStep = null\) => \{([\s\S]*?)\n  \};/)?.[1];
assert.ok(body);
const deferred = () => {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
};
function harness(overrides = {}) {
  const state = {};
  const deps = {
    projectRouteRestore: { cancel() {} }, projectDetailVersion: { current: 0 },
    projectDetailOwner: { current: null }, getAuthSessionGeneration: () => 1,
    scriptEditVersion: { current: 0 },
    invalidate() {}, K: new Proxy({}, { get: () => () => '' }), MEDIUM: {}, peekCache: () => null,
    generateErrorProjectId: null, readUnlockedSteps: () => new Set(['subject']),
    readScriptSubjectConfirmed: (_projectId, steps) => steps.has('subject'),
    localStorage: { getItem: () => null },
    buildEpisodeStatusMap: () => ({}), console: { error() {}, warn() {} },
    apiGetProject: async (id) => ({ id }), apiGetSubjects: async () => [],
    apiGetScriptWorkspace: async () => ({ content: 'new-script' }),
    apiGetEpisodes: async () => [], apiGetProjectOverview: async () => ({}),
    apiGetStoryboards: async () => [], ...overrides,
  };
  for (const name of new Set(body.match(/\bset[A-Z]\w*/g))) {
    deps[name] = (value) => { state[name] = typeof value === 'function' ? value(state[name]) : value; };
  }
  Object.assign(deps, subjectReaders(deps));
  const read = new Function(...Object.keys(deps), `return async (projectId, requestedStep = null) => {${body}}`)(...Object.values(deps));
  return { state, deps, read };
}

for (const order of ['先恢复剧本', '先读取分集']) {
  test(`${order}：剧本结构回调不覆盖剪辑进度，导航和草稿页仍只开放第一集`, async () => {
    const batch = deferred();
    const episodes = [{ id: 'a', status: 'editing' }, { id: 'b', status: 'storyboarded' }];
    const h = harness({ apiGetScriptWorkspace: () => batch.promise, apiGetEpisodes: async () => episodes });
    const callback = source.match(/const handleScriptEpisodesChange = useCallback\(\(value\) => \{([\s\S]*?)\n  \}, \[\]\);/)?.[1];
    assert.ok(callback);
    const restore = new Function('scriptEditVersion', 'setScriptEpisodes', 'value', callback);
    const restoreScript = () => restore(h.deps.scriptEditVersion, h.deps.setScriptEpisodes, [{ id: 'a', status: 'pending' }]);
    const pending = h.read('p');
    await new Promise(resolve => setImmediate(resolve));
    if (order === '先恢复剧本') restoreScript();
    batch.resolve({ content: 'script' });
    await pending;
    if (order === '先读取分集') restoreScript();
    assert.equal(h.state.setEpisodesReadProjectId, 'p');
    assert.deepEqual(h.state.setConfirmedEditingEpisodes, episodes);
    assert.equal(resolveEpisodeSteps([], h.state.setConfirmedEditingEpisodes).has('edit'), true);
    assert.deepEqual(h.state.setConfirmedEditingEpisodes.filter(isEpisodeEditingUnlocked).map(e => e.id), ['a']);
    assert.deepEqual(h.state.setScriptEpisodes, [{ id: 'a', status: 'pending' }]);
  });
}

test('刷新分集失败时清除先前确认的剪辑进度，不使用旧结果开放入口', async () => {
  let fail = false;
  const h = harness({ apiGetEpisodes: async () => {
    if (fail) throw Error('读取失败');
    return [{ id: 'a', status: 'editing' }];
  } });
  await h.read('p');
  fail = true;
  await h.read('p');
  assert.equal(h.state.setEpisodesReadProjectId, null);
  assert.deepEqual(h.state.setConfirmedEditingEpisodes, []);
});

test('甲详情迟到不覆盖乙，也不结束乙的加载', async () => {
  const a = deferred(); const b = deferred();
  const h = harness({ apiGetProject: (id) => id === 'a' ? a.promise : b.promise });
  const first = h.read('a'); const second = h.read('b');
  a.resolve({ id: 'a' }); await first;
  assert.equal(h.state.setActiveProject, null);
  assert.equal(h.state.setIsLoadingProject, true);
  b.resolve({ id: 'b' }); await second;
  assert.equal(h.state.setActiveProject.id, 'b');
  assert.equal(h.state.setProjectRead.loading, false);
});
test('同项目刷新失败保留内容及重试目标', async () => {
  let fail = false;
  const h = harness({ apiGetProject: async (id) => { if (fail) throw Error('offline'); return { id }; } });
  await h.read('a', 'storyboard'); fail = true;
  await h.read('a', 'storyboard');
  assert.equal(h.state.setActiveProject.id, 'a');
  assert.equal(h.state.setScriptContent, 'new-script');
  assert.equal(h.state.setProjectRead.requestedStep, 'storyboard');
  assert.ok(h.state.setProjectRead.error);
  fail = false; await h.read('a', 'storyboard');
  assert.equal(h.state.setProjectRead.error, '');
});
test('剧本分集失败不会把已有数据写空', async () => {
  let fail = false;
  const h = harness({
    apiGetScriptWorkspace: async () => { if (fail) throw Error(); return { content: 'old' }; },
    apiGetEpisodes: async () => { if (fail) throw Error(); return [{ id: 'episode' }]; },
  });
  await h.read('a'); fail = true; await h.read('a');
  assert.equal(h.state.setScriptContent, 'old');
  assert.equal(h.state.setScriptEpisodes.length, 1);
  assert.ok(h.state.setProjectRead.error);
});
test('详情等待期间页面更新剧本，旧响应不覆盖正文和分集', async () => {
  const batch = deferred();
  const h = harness({ apiGetScriptWorkspace: () => batch.promise });
  const pending = h.read('a');
  await new Promise((resolve) => setImmediate(resolve));
  h.deps.scriptEditVersion.current++;
  h.state.setScriptContent = 'edited';
  h.state.setScriptEpisodes = [{ id: 'edited-episode' }];
  batch.resolve({ content: 'stale' });
  await pending;
  assert.equal(h.state.setScriptContent, 'edited');
  assert.deepEqual(h.state.setScriptEpisodes, [{ id: 'edited-episode' }]);
});
for (const boundary of ['导航或卸载', '换号']) {
  test(`${boundary}后批量子请求不能回写`, async () => {
    const batch = deferred(); let session = 1;
    const h = harness({ apiGetScriptWorkspace: () => batch.promise, getAuthSessionGeneration: () => session });
    const pending = h.read('a');
    await new Promise((resolve) => setImmediate(resolve));
    if (boundary === '换号') session++; else h.deps.projectDetailVersion.current++;
    const before = { ...h.state };
    batch.resolve({ content: 'stale' }); await pending;
    assert.deepEqual(h.state, before);
  });
}

test('首次打开只读一次主体，不传分页与类型，场景也能解锁步骤', async () => {
  const calls = [];
  const h = harness({
    readUnlockedSteps: () => new Set(),
    apiGetSubjects: async (...args) => {
      calls.push(args);
      return [{ id: 'scene', kind: 'scene' }, { id: 'prop', kind: 'prop' }];
    },
  });
  await h.read('a');
  assert.deepEqual(calls, [['a']]);
  assert.ok(h.state.setUnlockedSteps.has('subject'));
  assert.deepEqual(h.state.setSharedChars, []);
  assert.deepEqual(h.state.setSharedScenes.map(item => item.id), ['scene']);
  assert.deepEqual(h.state.setSharedProps.map(item => item.id), ['prop']);
});

test('详情批量等待期间新主体刷新不被旧首屏覆盖', async () => {
  const batch = deferred();
  const latest = deferred();
  let reads = 0;
  const h = harness({ apiGetSubjects: () => ++reads === 1 ? batch.promise : latest.promise });
  const pending = h.read('a');
  await new Promise(resolve => setImmediate(resolve));
  const refresh = h.deps.refreshSubjects('a', 1);
  batch.resolve([{ id: 'old', kind: 'character' }]); await pending;
  assert.deepEqual(h.state.setSharedChars, []);
  assert.equal(h.state.setSubjectRead.loading, true);
  latest.resolve([{ id: 'new', kind: 'character' }]); await refresh;
  assert.deepEqual(h.state.setSharedChars.map(item => item.id), ['new']);
  assert.equal(h.state.setSubjectRead.loading, false);
});

test('首开封面签名失败时凭概览解锁重试入口，恢复后填入主体', async () => {
  let calls = 0;
  const h = harness({
    readUnlockedSteps: () => new Set(),
    apiGetProjectOverview: async () => ({ media: { subjects: [{ id: 'p' }] } }),
    apiGetSubjects: async () => {
      if (++calls === 1) throw Error('封面签名失败');
      return [{ id: 'p', kind: 'prop' }];
    },
  });
  await h.read('a');
  assert.equal(calls, 1);
  assert.ok(h.state.setUnlockedSteps.has('subject'));
  assert.equal(h.state.setSubjectRead.error, true);
  await h.deps.refreshSubjects('a', 1);
  assert.equal(calls, 2);
  assert.equal(h.state.setSubjectRead.error, false);
  assert.deepEqual(h.state.setSharedProps.map(s => s.id), ['p']);
});
