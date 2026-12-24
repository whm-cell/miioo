import { waitPendingProjectWrites } from '../src/api/projectWriteTracker.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createProjectRouteRestore } from '../src/utils/ProjectRouteRestore.js';

const storage = { getItem: (key) => ({ miioo_active_key: 'project', miioo_active_project_id: 'cached' })[key] ?? null };
const route = { key: 'project', projectId: 'linked', step: 'storyboard' };

test('链接优先缓存，成功后只恢复一次且保留步骤', () => {
  const restore = createProjectRouteRestore(route, storage, 1);
  assert.deepEqual(restore.consume([{ id: 'linked' }], 1), {
    projectId: 'linked', step: 'storyboard', session: 1, exists: true,
  });
  assert.equal(restore.consume([{ id: 'linked' }], 1), null);
});
test('读取失败未消费目标，稍后成功仍可恢复', async () => {
  const restore = createProjectRouteRestore(route, storage, 1);
  await assert.rejects(Promise.reject(new Error('断网')));
  assert.equal(restore.consume([{ id: 'linked' }], 1).exists, true);
});
test('主动导航或退出后取消待恢复目标', () => {
  const restore = createProjectRouteRestore(route, storage, 1);
  restore.cancel();
  assert.equal(restore.consume([{ id: 'linked' }], 1), null);
});
test('跨会话不恢复，目标不带入新账号', () => {
  const restore = createProjectRouteRestore(route, storage, 1);
  assert.equal(restore.consume([{ id: 'linked' }], 2), null);
  assert.equal(restore.consume([{ id: 'linked' }], 1), null);
});
test('认证恢复推进会话后，刷新前的项目详情仍可恢复', () => {
  const restore = createProjectRouteRestore(route, storage, 1);
  assert.equal(restore.adoptSession(2, 'user'), true);
  assert.deepEqual(restore.consume([{ id: 'linked' }], 2), {
    projectId: 'linked', step: 'storyboard', session: 2, exists: true,
  });
});
test('应用内切换账号时不采用新会话恢复旧账号项目', () => {
  const restore = createProjectRouteRestore(route, storage, 1, 'user-a');
  assert.equal(restore.adoptSession(2, 'user-b'), false);
  assert.equal(restore.consume([{ id: 'linked' }], 2), null);
});
test('项目不存在仅报告一次，不持续尝试跳转', () => {
  const restore = createProjectRouteRestore(route, storage, 1);
  assert.equal(restore.consume([], 1).exists, false);
  assert.equal(restore.consume([{ id: 'linked' }], 1), null);
});
test('首页沿用缓存目标，其他模块不恢复缓存项目', () => {
  assert.equal(createProjectRouteRestore({ key: 'home' }, storage, 1).consume([{ id: 'cached' }], 1).projectId, 'cached');
  assert.equal(createProjectRouteRestore({ key: 'assets' }, storage, 1).consume([{ id: 'cached' }], 1), null);
});

test('首页只用当前会话的成功列表恢复分镜，忽略失败、超时到达和重复响应', async () => {
  const source = readFileSync(new URL('../src/pages/Home.jsx', import.meta.url), 'utf8');
  const handler = source.slice(source.indexOf('  const readProjects ='), source.indexOf('  useEffect(() => () => { projectListVersion'));
  const targets = [];
  let session = 1;
  let getProjects;
  const env = {
    waitPendingProjectWrites,
    projectRouteRestore: createProjectRouteRestore(route, storage, session), projectListVersion: { current: 0 },
    getAuthSessionGeneration: () => session, getToken: () => true, useCallback: fn => fn,
    apiGetProjects: () => getProjects(), normalizeProjectList: list => list,
    restoreProjectDetail: { current: (...args) => targets.push(args) }, setProjects() {},
    setProjectListSession() {}, setProjectsError() {}, setProjectsLoaded() {},
  };
  const read = new Function(...Object.keys(env), handler + 'return readProjects;')(...Object.values(env));
  getProjects = () => Promise.reject(new Error('断网'));
  assert.equal(await read(), null);
  let delayed;
  getProjects = () => new Promise(resolve => { delayed = resolve; });
  const previous = read();
  await Promise.resolve();
  session++;
  delayed([{ id: 'linked' }]);
  assert.equal(await previous, null);
  assert.deepEqual(targets, []);
  env.projectRouteRestore.adoptSession(session, 'user');
  getProjects = () => [{ id: 'linked' }];
  await read();
  await read();
  assert.deepEqual(targets, [['linked', 'storyboard']]);
});
