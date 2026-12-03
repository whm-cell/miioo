import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { resolveEpisodeSteps, isEpisodeEditingUnlocked } from '../src/utils/EpisodeEditingProgress.js';

const source = readFileSync(new URL('../src/pages/Home.jsx', import.meta.url), 'utf8');
const body = source.match(/const loadProjectDetails = async \(projectId, requestedStep = null\) => \{([\s\S]*?)\n  \};/)?.[1];
assert.ok(body);
const deferred = () => {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
};
const overview = id => ({
  project: { id, revision: 1 }, script: { stage: 'draft' }, subjects: {}, media: { shots: [] }, episodes: [],
});
function harness(overrides = {}) {
  const state = {};
  const deps = {
    projectRouteRestore: { cancel() {} }, projectDetailVersion: { current: 0 },
    projectDetailOwner: { current: null }, getAuthSessionGeneration: () => 1,
    episodesEditVersion: { current: 0 },
    extractionModelRef: { current: null },
    subjectRequestVersions: { current: { chars: 0, scenes: 0, props: 0 } },
    subjectInFlight: { current: {} },
    invalidate() {}, K: new Proxy({}, { get: () => () => '' }), MEDIUM: {}, peekCache: () => null,
    generateErrorProjectId: null, readUnlockedSteps: () => new Set(['subject']),
    localStorage: { getItem: () => null }, normalizeSubjects: (value) => value,
    buildEpisodeStatusMap: () => ({}), console: { error() {}, warn() {} },
    apiGetSubjects: async () => [], withSubjectPreviews: async (_id, items) => items,
    resolveProjectCover: async (project) => project, apiGetEpisodes: async () => [],
    apiGetProjectOverview: async id => overview(id), ...overrides,
  };
  deps.bumpSubjectRequest = (key) => ++deps.subjectRequestVersions.current[key];
  deps.isCurrentSubjectRequest = (key, version, projectId, session) => (
    deps.subjectRequestVersions.current[key] === version
    && deps.getAuthSessionGeneration() === session
    && deps.projectDetailOwner.current?.id === projectId
    && deps.projectDetailOwner.current?.session === session
  );
  for (const name of new Set(body.match(/\bset[A-Z]\w*/g))) {
    deps[name] = (value) => { state[name] = typeof value === 'function' ? value(state[name]) : value; };
  }
  const read = new Function(...Object.keys(deps), `return async (projectId, requestedStep = null) => {${body}}`)(...Object.values(deps));
  return { state, deps, read };
}

test('已确认分集读取直接控制剪辑解锁，有正文手工集独立开放主体', async () => {
  const episodes = [{ id: 'a', status: 'editing' }, { id: 'b', status: 'scripted' }];
  const h = harness({ apiGetEpisodes: async () => episodes });
  await h.read('p');
  assert.equal(h.state.setEpisodesReadProjectId, 'p');
  assert.deepEqual(h.state.setConfirmedEditingEpisodes, episodes);
  assert.deepEqual(h.state.setScriptEpisodes, episodes);
  assert.equal(resolveEpisodeSteps([], h.state.setConfirmedEditingEpisodes).has('edit'), true);
  assert.equal(resolveEpisodeSteps([], [episodes[1]]).has('subject'), true);
  assert.deepEqual(h.state.setConfirmedEditingEpisodes.filter(isEpisodeEditingUnlocked).map(e => e.id), ['a']);
});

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
  const h = harness({ apiGetProjectOverview: (id) => id === 'a' ? a.promise : b.promise });
  const first = h.read('a'); const second = h.read('b');
  a.resolve(overview('a')); await first;
  assert.equal(h.state.setActiveProject, null);
  assert.equal(h.state.setIsLoadingProject, true);
  b.resolve(overview('b')); await second;
  assert.equal(h.state.setActiveProject.id, 'b');
  assert.equal(h.state.setProjectRead.loading, false);
});
test('同项目刷新失败保留内容及重试目标', async () => {
  let fail = false;
  const h = harness({ apiGetProjectOverview: async (id) => { if (fail) throw Error('offline'); return overview(id); } });
  await h.read('a', 'storyboard'); fail = true;
  await h.read('a', 'storyboard');
  assert.equal(h.state.setActiveProject.id, 'a');
  assert.equal(h.state.setProjectRead.requestedStep, 'storyboard');
  assert.ok(h.state.setProjectRead.error);
  fail = false; await h.read('a', 'storyboard');
  assert.equal(h.state.setProjectRead.error, '');
});
test('剧本分集失败不会把已有数据写空', async () => {
  let fail = false;
  const h = harness({
    apiGetEpisodes: async () => { if (fail) throw Error(); return [{ id: 'episode' }]; },
  });
  await h.read('a'); fail = true; await h.read('a');
  assert.equal(h.state.setScriptEpisodes.length, 1);
  assert.ok(h.state.setProjectRead.error);
});
test('详情等待期间写入新分集列表，旧读取不覆盖新版本', async () => {
  const batch = deferred();
  const h = harness({ apiGetEpisodes: () => batch.promise });
  const pending = h.read('a');
  await new Promise((resolve) => setImmediate(resolve));
  h.deps.episodesEditVersion.current++;
  h.state.setScriptEpisodes = [{ id: 'edited-episode' }];
  batch.resolve([{ id: 'stale' }]);
  await pending;
  assert.deepEqual(h.state.setScriptEpisodes, [{ id: 'edited-episode' }]);
});
for (const boundary of ['导航或卸载', '换号']) {
  test(`${boundary}后批量子请求不能回写`, async () => {
    const batch = deferred(); let session = 1;
    const h = harness({ apiGetEpisodes: () => batch.promise, getAuthSessionGeneration: () => session });
    const pending = h.read('a');
    await new Promise((resolve) => setImmediate(resolve));
    if (boundary === '换号') session++; else h.deps.projectDetailVersion.current++;
    const before = { ...h.state };
    batch.resolve([{ id: 'stale' }]); await pending;
    assert.deepEqual(h.state, before);
  });
}

test('详情批量等待期间新主体刷新不被旧首屏覆盖', async () => {
  const batch = deferred();
  const h = harness({ apiGetEpisodes: () => batch.promise });
  const pending = h.read('a');
  await new Promise((resolve) => setImmediate(resolve));
  h.deps.bumpSubjectRequest('chars');
  h.state.setSharedChars = [{ id: 'new' }];
  h.state.setSubjectPageMeta.chars = { loading: true, rawList: [{ id: 'new' }] };
  batch.resolve([]); await pending;
  assert.deepEqual(h.state.setSharedChars, [{ id: 'new' }]);
  assert.equal(h.state.setSubjectPageMeta.chars.loading, true);
});

test('切项目后手工分集旧回执无法写入当前列表', () => {
  const match = source.match(/const handleScriptEpisodesChange = useCallback\(\(projectId, value\) => \{([\s\S]*?)\n  \}, \[\]\);/);
  assert.ok(match);
  const state = { current: [{ id: 'b-1' }] };
  const owner = { current: { id: 'b', session: 1 } };
  const version = { current: 0 };
  const apply = new Function('projectDetailOwner', 'getAuthSessionGeneration', 'episodesEditVersion', 'setScriptEpisodes',
    `return (projectId, value) => {${match[1]}};`)(owner, () => 1, version, value => { state.current = value; });
  apply('a', [{ id: 'a-2' }]);
  assert.deepEqual(state.current, [{ id: 'b-1' }]);
  assert.equal(version.current, 0);
  apply('b', [{ id: 'b-2' }]);
  assert.deepEqual(state.current, [{ id: 'b-2' }]);
  assert.equal(version.current, 1);
});
