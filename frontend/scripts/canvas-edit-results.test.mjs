import test from 'node:test';
import assert from 'node:assert/strict';
import { applyCanvasAsset, finishCanvasPendingUpload } from '../src/components/canvas/CanvasAssets.js';
import { applyCanvasNodeState } from '../src/components/canvas/CanvasServerResults.js';
import { serializeCanvasDocument } from '../src/components/canvas/CanvasDocument.js';

const original = { asset_id: '10000000-0000-4000-8000-000000000001', asset_type: 'image', url: '/original' };
const edited = { asset_id: '20000000-0000-4000-8000-000000000001', asset_type: 'image', url: '/edited' };
const current = (asset, resultId = 'result-1') => ({ resultId, assetId: asset.asset_id, index: 0 });
const originalState = { nodeId: 'source', outputVersion: 0, currentResult: current(original), currentResultId: 'result-1', usedInputs: [] };
function source() {
  return applyCanvasNodeState({ id: 'source', type: 'image', position: { x: 0, y: 0 }, data: { prompt: '保留提示词', label: '图片' } },
    originalState, { asset: original });
}

test('替换暂存稳定的新结果，服务端确认前保留既有批次、版本和媒体视图', () => {
  const node = source();
  const next = applyCanvasAsset([node], node.id, edited)[0];
  assert.equal(next.data.nodeResults.batches.length, 1);
  assert.equal(next.data.nodeResults.currentResultId, 'result-1');
  assert.equal(next.data.resultAssetViews[original.asset_id].url, original.url);
  assert.equal(next.data.prompt, node.data.prompt);
  assert.deepEqual(next.data.canvasPendingResult[0].value, { assetId: edited.asset_id });
  assert.doesNotMatch(JSON.stringify(serializeCanvasDocument([next])), /edited|original/);
  const state = { ...originalState, currentResult: current(edited, 'result-2'), currentResultId: 'result-2', outputVersion: 1 };
  const done = applyCanvasNodeState(next, state, { acknowledged: next.data.canvasPendingResult[0].requestId,
    asset: edited, batches: [{ batchId: 'b1', createdAt: '2026-01-01T00:00:00Z', outputs: [current(original)], usedInputs: [] },
      { batchId: 'b2', createdAt: '2026-01-01T00:00:00Z', outputs: [state.currentResult], usedInputs: [] }] });
  assert.equal(done.data.canvasPendingResult.length, 0);
  assert.equal(done.data.nodeResults.batches.length, 2);
  assert.equal(done.data.asset.url, edited.url);
});

test('本地预览不建批次，正式匹配资产才建立待提交结果', () => {
  const preview = { asset_type: 'image', url: 'blob:preview', source: 'local-preview' };
  const empty = { id: 'empty', type: 'image', data: {} };
  const first = applyCanvasAsset([empty], empty.id, preview)[0];
  assert.equal(first.data.nodeResults, undefined);
  assert.equal(first.data.canvasPendingResult, undefined);
  const done = applyCanvasAsset([first], first.id, edited)[0];
  assert.equal(done.data.asset.asset_id, edited.asset_id);
  assert.equal(done.data.canvasPendingResult.length, 1);
  assert.equal(done.data.canvasPendingResult[0].asset.url, edited.url);
});

test('运行保护拒绝替换写回，非稳定身份不登记', () => {
  for (const flag of ['generating', 'generationPending', 'editing', 'submissionLocked', 'upstreamProtected', 'outputLocked']) {
    const node = source();
    node.data[flag] = true;
    const nodes = [node];
    assert.equal(applyCanvasAsset(nodes, node.id, edited), nodes);
  }
  const node = source();
  assert.equal(applyCanvasAsset([node], node.id, { ...edited, asset_id: undefined, id: 'pending-edit:record' })[0], node);
});

test('同一替换成功才暂存；失败、源变化、较晚的文件和删除均不覆盖原结果', () => {
  const node = source();
  const preview = { asset_type: 'image', url: 'blob:replace', source: 'local-upload',
    file: new File(['图片'], '替换.png'), uploadStatus: 'uploading' };
  const pendingNode = applyCanvasAsset([node], node.id, preview)[0];
  const pending = pendingNode.data.pendingCanvasUpload;
  assert.equal(pendingNode.data.asset, node.data.asset);
  assert.equal(pendingNode.data.nodeResults, node.data.nodeResults);
  assert.equal(pending.asset.file, preview.file);
  const success = finishCanvasPendingUpload([pendingNode], node.id, pending, edited)[0];
  assert.equal(success.data.pendingCanvasUpload, undefined);
  assert.equal(success.data.canvasPendingResult[0].value.assetId, edited.asset_id);
  const failure = finishCanvasPendingUpload([pendingNode], node.id, pending, null, new Error('上传失败'))[0];
  assert.equal(failure.data.asset, node.data.asset);
  assert.equal(failure.data.pendingCanvasUpload.asset.uploadStatus, 'error');
  assert.equal(failure.data.pendingCanvasUpload.asset.file, preview.file);
  const retry = applyCanvasAsset([failure], node.id, preview)[0];
  assert.notEqual(pending, retry.data.pendingCanvasUpload);
  const retried = finishCanvasPendingUpload([retry], node.id, retry.data.pendingCanvasUpload, edited)[0];
  assert.equal(retried.data.canvasPendingResult[0].value.assetId, edited.asset_id);
  for (const data of [{ ...pendingNode.data, asset: edited }, { ...pendingNode.data, upstreamProtected: true }]) {
    const next = finishCanvasPendingUpload([{ ...pendingNode, data }], node.id, pending, edited)[0];
    assert.equal(next.data.asset, data.asset);
    assert.equal(next.data.canvasPendingResult.length, 0);
  }
  assert.equal(finishCanvasPendingUpload([retry], node.id, pending, edited)[0], retry);
  assert.deepEqual(finishCanvasPendingUpload([], node.id, pending, edited), []);
});
