import test from 'node:test';
import assert from 'node:assert/strict';
import { assertCanvasSharePrivacy } from '../src/components/canvas/CanvasSharePrivacy.js';
import { readCanvasShareDocument } from '../src/components/canvas/CanvasShareDocument.js';

function payload() {
  const id = '7c000000-0000-4000-8000-000000000001';
  return {
    title: '标题', document: { schemaVersion: 1, engine: 'xyflow', engineVersion: '12.11.2',
      records: [{ id: 'item-1', type: 'free-canvas-node', x: 0, y: 0, props: { nodeType: 'text' } }],
      businessBindings: [], viewport: { x: 0, y: 0, zoom: 1 },
    },
    nodeStates: [{ nodeId: 'item-1', currentResultId: id, outputs: [{ resultId: id, index: 0, text: '公开正文' }] }],
  };
}
test('公开快照可读当前结果，禁止兼容模拟草稿', () => {
  assert.equal(readCanvasShareDocument(payload()).nodes[0].data.content, '公开正文');
  const view = payload();
  view.document.nodes = [];
  assert.throws(() => readCanvasShareDocument(view), /格式/);
});
for (const privateKey of ['nodeResults', 'resultAssetViews', 'materialId', 'prompt', 'credentials', 'usedInputs']) {
  test(`公开快照拒绝 ${privateKey}，不改写输入`, () => {
    const view = payload();
    view.document.records[0].props[privateKey] = {};
    const initial = structuredClone(view);
    assert.throws(() => assertCanvasSharePrivacy(view), /未公开/);
    assert.deepEqual(view, initial);
  });
}
