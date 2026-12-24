import test from 'node:test';
import assert from 'node:assert/strict';
import { createCanvasNode } from '../src/components/canvas/canvasNodeUtils.js';
import { readCanvasDocument, serializeCanvasDocument } from '../src/components/canvas/CanvasDocument.js';
import { connectTextToAudio, disconnectTextAudio, getTextAudioEdges, syncCanvasAudioText } from '../src/components/canvas/CanvasTextAudio.js';
import { restoreExampleNode } from '../src/components/canvas/CanvasExample.js';

test('文本连音频按连接顺序写入文本来源，重开后仍能同步和逐个断开', () => {
  const first = createCanvasNode('text', undefined, 'first');
  const second = createCanvasNode('text', undefined, 'second');
  const audio = createCanvasNode('audio', undefined, 'audio');
  first.data.content = '甲';
  second.data.content = '乙';
  const connected = connectTextToAudio(
    connectTextToAudio([first, second, audio], { source: second.id, target: audio.id }),
    { source: first.id, target: audio.id },
  );
  const document = serializeCanvasDocument(connected, getTextAudioEdges(connected));
  const saved = document.records.find(record => record.id === audio.id).props;
  assert.deepEqual(saved.textSourceIds, ['second', 'first']);
  assert.deepEqual(saved.audioSourceIds, []);
  assert.deepEqual(connected[2].data.audioSourceIds, ['second', 'first']);
  assert.deepEqual(document.businessBindings.map(({ fromId, toId, role, order }) => [fromId, toId, role, order]), [
    ['second', 'audio', 'prompt', 0], ['first', 'audio', 'prompt', 1],
  ]);

  const { nodes } = readCanvasDocument({ document });
  assert.deepEqual(nodes[2].data.audioSourceIds, ['second', 'first']);
  assert.equal(Object.hasOwn(nodes[2].data, 'textSourceIds'), false);
  assert.deepEqual(serializeCanvasDocument(nodes), document);
  nodes[1].data.content = '更新乙';
  const synced = syncCanvasAudioText(nodes);
  assert.equal(synced[2].data.prompt, '更新乙\n甲');
  const disconnected = disconnectTextAudio(synced, audio.id, second.id);
  const remaining = serializeCanvasDocument(disconnected, getTextAudioEdges(synced));
  assert.deepEqual(remaining.records[2].props.textSourceIds, ['first']);
  assert.deepEqual(remaining.businessBindings.map(item => [item.fromId, item.order]), [['first', 0]]);
  const cleared = disconnectTextAudio(disconnected, audio.id, first.id);
  const reopened = readCanvasDocument(serializeCanvasDocument(cleared, getTextAudioEdges(synced)));
  assert.deepEqual(getTextAudioEdges(reopened.nodes), []);
  assert.equal(reopened.nodes[2].data.prompt, '更新乙\n甲');
});

test('游客示例从公开绑定恢复文本到音频连线，不覆盖冻结台词，也不复活已移除的连线', () => {
  const document = {
    schemaVersion: 1, engine: 'xyflow', engineVersion: '12.11.2',
    records: [
      { id: 'item-1', type: 'free-canvas-node', x: 0, y: 0, props: { nodeType: 'text' } },
      { id: 'item-2', type: 'free-canvas-node', x: 400, y: 0, props: { nodeType: 'audio', prompt: '冻结台词' } },
    ],
    businessBindings: [{ id: 'edge-1', fromId: 'item-1', toId: 'item-2', order: 0, role: 'prompt', enabled: true }],
  };
  const preview = () => readCanvasDocument({ document }).nodes.map(node => restoreExampleNode(node, undefined, new Map()));
  const nodes = preview();
  assert.deepEqual(getTextAudioEdges(nodes).map(edge => [edge.source, edge.target, edge.sourceHandle, edge.targetHandle]),
    [['item-1', 'item-2', 'text-output', 'audio-input']]);
  assert.equal(nodes[1].data.prompt, '冻结台词');
  assert.equal(nodes[1].connectable, false);
  document.records[1].props.textSourceIds = [];
  assert.deepEqual(getTextAudioEdges(preview()), []);
});
