import assert from 'node:assert/strict';
import test from 'node:test';
import { mockFetch, deferred } from './lib/mio-contract-harness.mjs';
const { apiGetWorkflowProjects } = await import('../src/api/project.js');
import { normalizeProjectList } from '../src/utils/projectAdapter.js';

const one = { id: '11111111-1111-4111-8111-111111111111', createdAt: '2026-12-02T02:00:00Z' };
const two = { id: '22222222-2222-4222-8222-222222222222', createdAt: '2026-12-03T02:00:00Z' };
test('漫剧列表直接走独立路由并按创建时间展示', async () => {
  const calls = mockFetch([{ items: [one, two], nextCursor: null }]);
  assert.deepEqual(normalizeProjectList(await apiGetWorkflowProjects()), [two, one]);
  assert.equal(calls[0].url, '/api/v1/drama-projects?limit=100');
});
test('游标按服务原样传回，跨页项目去重', async () => {
  const calls = mockFetch([{ items: [one], nextCursor: 'page+/==' }, { items: [one, two], nextCursor: null }]);
  assert.deepEqual(await apiGetWorkflowProjects(), [one, two]);
  assert.equal(calls[1].url, '/api/v1/drama-projects?limit=100&cursor=page%2B%2F%3D%3D');
});
test('退出后不再继续游标读取，接口失败不当作空列表', async () => {
  const pending = deferred();
  let current = true;
  const calls = mockFetch([() => pending.promise]);
  const read = apiGetWorkflowProjects({ isCurrent: () => current });
  current = false;
  pending.resolve(Response.json({ items: [one], nextCursor: 'next' }));
  assert.deepEqual(await read, []);
  assert.equal(calls.length, 1);
  mockFetch([() => Response.json({ error: { code: 'DRAMA_UNAVAILABLE', message: '不可读', requestId: 'r1' } }, { status: 503 })]);
  await assert.rejects(apiGetWorkflowProjects(), { code: 'DRAMA_UNAVAILABLE', requestId: 'r1' });
});
