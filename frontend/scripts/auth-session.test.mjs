import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createProjectRouteRestore } from '../src/utils/ProjectRouteRestore.js';
import { cache, deferred, request, storage } from './lib/mio-contract-harness.mjs';

const identity = { userId: 'account-a', sessionId: 'cookie-a' };
const startSession = () => {
  request.clearAuthSession();
  request.setAuthSession(identity);
  return request;
};

for (const medium of ['memory', 'local', 'session']) {
  test(`重新登录清理 ${medium} 缓存并隔离旧缓存通知`, async () => {
    const api = startSession();
    await cache.cached('saved', async () => 'account-a', { medium });
    const source = deferred();
    const updates = [];
    const unsubscribe = cache.subscribe('pending', (data) => updates.push(data));
    const pending = cache.cached('pending', () => source.promise, { medium });
    api.setAuthSession({ userId: 'account-b', sessionId: 'cookie-b' });
    assert.equal(cache.peekCache('saved', medium), undefined);
    source.resolve('stale');
    await pending;
    assert.equal(cache.peekCache('pending', medium), undefined);
    assert.deepEqual(updates, []);
    await cache.cached('pending', async () => 'account-b', { medium });
    assert.deepEqual(updates, ['account-b']);
    unsubscribe();
  });
}

// 执行首页实际读取回调，隔离 React 渲染；请求层仍使用真实实现与模拟网络。
const homeSource = await readFile(new URL('../src/pages/Home.jsx', import.meta.url), 'utf8');
const readProjectsBody = homeSource.match(/const readProjects = useCallback\(async \(\) => \{([\s\S]*?)\n  \}, \[\]\);/)?.[1];
const restoreProjectBody = homeSource.match(/restoreProjectRouteRef\.current = \(projects, session\) => \{([\s\S]*?)\n    \};/)?.[1];
assert.ok(readProjectsBody, '首页项目读取回调必须可定位');
assert.ok(restoreProjectBody, '首页项目恢复回调必须可定位');
function projectReader(api, fetchProjects, projectId) {
  const state = { projects: ['existing'], loaded: true, error: '', restored: [] };
  const localStorage = storage();
  const projectRouteRestore = createProjectRouteRestore({ key: 'project', projectId, step: 'subject' },
    localStorage, api.getAuthSessionGeneration());
  const loadProjectDetails = (id, step) => { state.restored.push({ id, step }); };
  const createRestoreCallback = new Function('projectRouteRestore', 'localStorage', 'loadProjectDetails',
    `return (projects, session) => {${restoreProjectBody}}`);
  const restoreProject = createRestoreCallback(projectRouteRestore, localStorage, loadProjectDetails);
  const deps = {
    hasAuthSession: api.hasAuthSession,
    getAuthSessionGeneration: api.getAuthSessionGeneration,
    projectListVersion: { current: 0 },
    restoreProjectRouteRef: { current: restoreProject },
    apiGetProjects: fetchProjects,
    normalizeProjectList: (data) => data,
    setProjects: (data) => { state.projects = data; },
    setProjectListSession: (value) => { state.session = value; },
    setProjectsLoaded: (value) => { state.loaded = value; },
    setProjectsError: (value) => { state.error = value; },
  };
  const read = new Function(...Object.keys(deps), `return async () => {${readProjectsBody}}`)(...Object.values(deps));
  return { state, read, cancelRestore: projectRouteRestore.cancel };
}

for (const failure of [false, true]) {
  test(`首页读取期间同一 Cookie 会话复核后${failure ? '失败可重试' : '成功结束加载'}`, async () => {
    const api = startSession();
    const generation = api.getAuthSessionGeneration();
    let finish;
    const reader = projectReader(api, () => new Promise((resolve, reject) => { finish = { resolve, reject }; }), 'fresh');
    const freshProjects = [{ id: 'fresh' }];
    const restored = [{ id: 'fresh', step: 'subject' }];
    const pending = reader.read();
    assert.equal(reader.state.loaded, false);
    api.setAuthSession(identity);
    assert.equal(api.getAuthSessionGeneration(), generation);
    if (failure) finish.reject(new Error('网络失败'));
    else finish.resolve(freshProjects);
    await pending;
    assert.equal(reader.state.loaded, true);
    assert.deepEqual(reader.state.projects, failure ? ['existing'] : freshProjects);
    assert.equal(Boolean(reader.state.error), failure);
    assert.deepEqual(reader.state.restored, failure ? [] : restored);
    if (failure) {
      const retry = reader.read();
      assert.equal(reader.state.error, '');
      finish.reject(new Error('仍不可用'));
      await retry;
      assert.equal(reader.state.loaded, true);
      assert.deepEqual(reader.state.restored, []);
    }
    const next = reader.read();
    finish.resolve(freshProjects);
    await next;
    assert.deepEqual(reader.state.projects, freshProjects);
    assert.deepEqual(reader.state.restored, restored);
  });
}

for (const change of ['退出', '重新登录', '新请求']) {
  test(`首页${change}后迟到结果不回写或结束当前加载`, async () => {
    const api = startSession();
    const pendingResponses = [];
    const reader = projectReader(api, () => new Promise((resolve) => pendingResponses.push(resolve)), 'current');
    const currentProjects = [{ id: 'current' }];
    const old = reader.read();
    const generation = api.getAuthSessionGeneration();
    if (change === '退出') api.clearAuthSession();
    if (change === '重新登录') api.setAuthSession({ ...identity, sessionId: 'new-cookie' });
    if (change !== '新请求') assert.notEqual(api.getAuthSessionGeneration(), generation);
    const current = change === '退出' ? null : reader.read();
    pendingResponses[0](currentProjects);
    assert.equal(await old, null);
    assert.deepEqual(reader.state.projects, ['existing']);
    assert.equal(reader.state.loaded, false);
    assert.equal(reader.state.error, '');
    assert.deepEqual(reader.state.restored, []);
    if (current) {
      pendingResponses[1](currentProjects);
      await current;
      assert.deepEqual(reader.state.projects, currentProjects);
      assert.equal(reader.state.loaded, true);
      assert.deepEqual(reader.state.restored, change === '新请求' ? [{ id: 'current', step: 'subject' }] : []);
    }
  });
}

test('首页读取项目列表期间主动导航后不恢复旧项目', async () => {
  const api = startSession();
  let finish;
  const reader = projectReader(api, () => new Promise((resolve) => { finish = resolve; }), 'archived-target');
  const pending = reader.read();
  reader.cancelRestore();
  const projects = [{ id: 'archived-target' }];
  finish(projects);
  await pending;
  assert.deepEqual(reader.state.projects, projects);
  assert.deepEqual(reader.state.restored, []);
});
