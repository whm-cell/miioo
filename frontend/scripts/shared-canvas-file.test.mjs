import test from 'node:test';
import assert from 'node:assert/strict';
import { readCanvasShareDocument } from '../src/components/canvas/CanvasShareDocument.js';
import { serializeSharedCanvasFile } from '../src/components/canvas/SharedCanvasFile.js';
import { parseCanvasFile, prepareCanvasFileImport } from '../src/components/canvas/CanvasFile.js';

test('匿名文件只导出已公开结果，保留公开布局、选中内容和连线', async () => {
  const id = '7a000000-0000-4000-8000-000000000001';
  const snapshot = { title: '分享', document: { engine: 'xyflow', engineVersion: '12.11.2', schemaVersion: 1,
    viewport: { x: 0, y: 16, zoom: 1 }, records: [
      { id: 'group', type: 'canvasGroup', x: 12, y: 60, props: { groupWidth: 400, groupHeight: 300 } },
      { id: 'item-1', type: 'free-canvas-node', x: 0, y: 0, props: { nodeType: 'text', parentId: 'group' } },
      { id: 'item-2', type: 'free-canvas-node', x: 400, y: 0, props: { nodeType: 'image' } },
    ], businessBindings: [{ id: 'edge-1', fromId: 'item-1', toId: 'item-2', role: 'prompt', order: 0, enabled: true }],
  }, nodeStates: [
    { nodeId: 'item-1', currentResultId: id, outputs: [{ resultId: id, index: 0, text: '公开文本' }] },
    { nodeId: 'item-2', currentResultId: null, outputs: [] },
  ] };
  const graph = readCanvasShareDocument(snapshot);
  const json = await serializeSharedCanvasFile(snapshot, graph);
  const file = parseCanvasFile(json);
  assert.equal(file.document.viewport.y, 16);
  assert.equal(file.document.businessBindings[0].fromId, 'item-1');
  assert.equal(file.document.records[1].props.parentId, 'group');
  assert.doesNotMatch(json, /https?:|blob:|data:|7a000000/);
  const nodes = await prepareCanvasFileImport(file, () => assert.fail('当前没有公共媒体'));
  assert.equal(nodes.find((node) => node.id === 'item-1').data.content, '公开文本');
});
