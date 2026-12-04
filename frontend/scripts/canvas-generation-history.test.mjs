import assert from 'node:assert/strict';
import test from 'node:test';
import { mockFetch } from './lib/mio-contract-harness.mjs';
import { filterCanvasGenerationSources, groupCanvasGenerationRecords, mergeCanvasGenerationRecords, mergeCanvasHistoryPreview } from '../src/utils/canvasGenerationHistoryAdapter.js';

const { apiListCanvasGenerationHistory, apiDeleteCanvasGenerationHistory } = await import('../src/api/canvas.js');
const id = (n) => `73000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

test('生成历史沿用精确输出顺序、游标及同媒体的不同历史身份', () => {
  const item = { assetId: id(1), mediaType: 'image', available: true, completedAt: '2026-01-01T00:00:00.123456Z' };
  const rows = mergeCanvasGenerationRecords([{ ...item, historyId: id(4) }, { ...item, historyId: id(2) }],
    [{ ...item, completedAt: null, historyId: id(3) }]);
  assert.deepEqual(rows.map((row) => row.historyId), [id(4), id(2), id(3)]);
  assert.equal(groupCanvasGenerationRecords(rows).at(-1)[0], '未知时间');
  assert.throws(() => mergeCanvasHistoryPreview(rows[0], { available: true, assetId: id(8) }), /不可用/);
});

test('画布历史回收使用全局 U1 删除，筛选同项目时保留当前归档画布', async () => {
  const canvases = [{ id: id(1), projectId: id(5), archivedAt: 'now' }, { id: id(2), projectId: id(6) }, { id: id(3), projectId: id(5) }];
  assert.deepEqual(filterCanvasGenerationSources(canvases, id(1), id(5)).map((row) => row.id), [id(1), id(3)]);
  const calls = mockFetch([{ items: [], nextCursor: 'page2' }, { items: [{ historyId: id(4), recycleBatchId: id(8) }] }]);
  assert.equal((await apiListCanvasGenerationHistory(id(1), { limit: 50, mediaType: 'audio' })).nextCursor, 'page2');
  await apiDeleteCanvasGenerationHistory(id(4), { requestId: id(7) });
  assert.match(calls[0].url, /generation-history\?mediaType=audio&limit=50$/);
  assert.equal(calls[1].url, '/api/v1/asset-history/deletions');
  assert.deepEqual(JSON.parse(calls[1].options.body), { requestId: id(7), historyIds: [id(4)] });
});
