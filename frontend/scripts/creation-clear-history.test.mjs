import assert from 'node:assert/strict';
import test from 'node:test';
import { mockFetch, request } from './lib/mio-contract-harness.mjs';

const { apiClearAssetHistory, apiListAssetHistory } = await import('../src/api/assets.js');
const requestId = 'a0000000-0000-4000-8000-000000000012';
test.before(() => request.setAuthSession({ userId: 'history-owner', sessionId: 'history-session' }));

test('清空只针对当前媒体类型的整页工作台历史，资产库仍能按自身来源查询', async () => {
  const calls = mockFetch([{ clearedCount: 2 }, { items: [], nextCursor: null }, { items: [{ historyId: 'another-source' }] }]);
  assert.deepEqual(await apiClearAssetHistory({ mediaType: 'video', requestId }), { clearedCount: 2 });
  assert.deepEqual(JSON.parse(calls[0].options.body), { requestId, source: 'workbench', mediaType: 'video' });
  await apiListAssetHistory({ mediaType: 'video', source: 'workbench', cursor: 'opaque' });
  const broader = await apiListAssetHistory({ mediaType: 'video' });
  assert.deepEqual(broader.items, [{ historyId: 'another-source' }]);
  assert.equal(calls[0].url, '/api/v1/asset-history/clear');
  assert.equal(calls[1].url, '/api/v1/asset-history?mediaType=video&source=workbench&cursor=opaque');
  assert.equal(calls[2].url, '/api/v1/asset-history?mediaType=video');
});
test('清空失败保留真实状态码和请求身份，合法 0 保持原值', async () => {
  const calls = mockFetch([() => Response.json({ error: { code: 'ASSET_UNAVAILABLE', message: '暂时不可用' } }, { status: 503 }), { clearedCount: 0 }]);
  await assert.rejects(apiClearAssetHistory({ mediaType: 'image', requestId }), { code: 'ASSET_UNAVAILABLE', status: 503 });
  assert.deepEqual(await apiClearAssetHistory({ mediaType: 'image', requestId }), { clearedCount: 0 });
  assert.equal(calls[0].options.body, calls[1].options.body);
});
