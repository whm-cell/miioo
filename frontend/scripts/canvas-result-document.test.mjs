import test from 'node:test';
import assert from 'node:assert/strict';
import { createCanvasNode } from '../src/components/canvas/canvasNodeUtils.js';
import { readCanvasDocument, serializeCanvasDocument } from '../src/components/canvas/CanvasDocument.js';
import { canvasNodeStateFromBatches, restoreCanvasNodeStates, stageCanvasResult } from '../src/components/canvas/CanvasServerResults.js';
import { mergeResolvedCanvasNodes, resolveCanvasDocumentAssets } from '../src/components/canvas/CanvasAssetResolver.js';

const uuid = (n) => `33000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const result = (n, index) => ({ resultId: uuid(10 + n), index, assetId: uuid(n) });
const batches = [{ batchId: uuid(100), createdAt: '2026-01-01T00:00:00Z', outputs: [result(1, 0), result(2, 2)], usedInputs: [] }];

test('批次与布局保持独立，原结果带稳定空位和当前选择，临时链接不会进布局', () => {
  const created = createCanvasNode('image', { x: 0, y: -100 }, 'image');
  const versioned = canvasNodeStateFromBatches(created, { nodeId: created.id, outputVersion: 7, currentResultId: uuid(12), batches });
  const running = stageCanvasResult(versioned, { assetId: uuid(8) }, { asset_id: uuid(8), url: 'blob:temporary' });
  const document = serializeCanvasDocument([running]);
  assert.doesNotMatch(JSON.stringify(document), /nodeResults|batches|currentResultId|outputVersion|blob:/);
  assert.equal(readCanvasDocument(document).nodes[0].data.asset, null);
  const [restored] = restoreCanvasNodeStates(readCanvasDocument(document).nodes,
    [{ nodeId: created.id, currentResultId: uuid(12), currentResult: result(2, 2), outputVersion: 7, usedInputs: [] }]);
  const reopened = canvasNodeStateFromBatches(restored, { nodeId: created.id, outputVersion: 7, currentResultId: uuid(12), batches });
  assert.deepEqual(reopened.data.nodeResults.batches[0].results.map(({ index }) => index), [0, 2]);
  assert.equal(reopened.data.nodeResults.currentResultId, uuid(12));
  assert.deepEqual(reopened.position, running.position);
});

test('解析包括非当前历史和独立位置，失效签名只隐藏媒体而不删除持久候选', async () => {
  const created = createCanvasNode('image', { x: 0, y: 0 }, 'image');
  created.data.documentMedia = { assetId: uuid(3) };
  const versioned = canvasNodeStateFromBatches(created, { nodeId: created.id, outputVersion: 7, currentResultId: uuid(12), batches });
  const [resolved] = await resolveCanvasDocumentAssets(uuid(101), [versioned], async ({ canvasId, assetIds, materialIds }) => {
    assert.equal(canvasId, uuid(101));
    assert.deepEqual(new Set(assetIds), new Set([uuid(1), uuid(2), uuid(3)]));
    assert.deepEqual(materialIds, []);
    return { assets: assetIds.map((assetId) => ({ assetId, available: assetId === uuid(1), originalUrl: '/signed' })), materials: [] };
  }, { includeHistory: true });
  assert.equal(resolved.data.assetUnavailable, true);
  assert.equal(resolved.data.asset.url, undefined);
  assert.equal(resolved.data.canvasNodeState.currentResultId, uuid(12));
  assert.deepEqual(resolved.data.canvasNodeState.batches, batches);
  assert.deepEqual(resolved.data.documentMedia, { assetId: uuid(3) });
});

test('媒体重签成功以完整新视图清除旧错误和缺失状态', async () => {
  const materialId = uuid(4), unrelatedId = uuid(5);
  const image = createCanvasNode('image', { x: 0, y: 0 }, 'image');
  const unrelated = { url: '/other-signed' };
  image.data.documentMedia = { materialId };
  image.data.asset = { liveMaterialAssetId: materialId, asset_id: uuid(6), availability: 'missing' };
  image.data.assetUnavailable = true;
  image.data.resultAssetViews = {
    [materialId]: { status: 'error', message: '旧签名错误', availability: 'missing' },
    [unrelatedId]: unrelated,
  };
  const resolved = await resolveCanvasDocumentAssets(uuid(101), [image], async ({ materialIds, assetIds }) => {
    assert.deepEqual(materialIds, [materialId]);
    assert.deepEqual(assetIds, []);
    return { assets: [], materials: [{ materialId, available: true, originalUrl: '/fresh-signed' }] };
  });
  assert.equal(resolved[0].data.asset.url, '/fresh-signed');

  const [updated] = mergeResolvedCanvasNodes([image], resolved);
  const view = updated.data.resultAssetViews[materialId];
  assert.strictEqual(view, resolved[0].data.resultAssetViews[materialId]);
  assert.equal(view.availability, 'ready');
  assert.equal(view.status, undefined);
  assert.equal(view.message, undefined);
  assert.equal(view.url, '/fresh-signed');
  assert.equal(updated.data.asset.url, view.url);
  assert.equal(updated.data.assetUnavailable, false);
  assert.strictEqual(updated.data.resultAssetViews[unrelatedId], unrelated);
});

test('文本原文可以含地址样式，保存正文由 POST results 承担', () => {
  const text = createCanvasNode('text', { x: 0, y: 0 }, 'text');
  const original = '保留 https://example.test/link 文字';
  const draft = stageCanvasResult(text, { text: original });
  assert.equal(draft.data.canvasPendingResult[0].value.text, original);
  assert.equal(draft.data.content, original);
  assert.doesNotMatch(JSON.stringify(serializeCanvasDocument([draft])), /https/);
});
