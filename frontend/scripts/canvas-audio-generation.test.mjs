import test from 'node:test';
import assert from 'node:assert/strict';
import { createCanvasNode } from '../src/components/canvas/canvasNodeUtils.js';
import { connectTextToAudio, isTextAudioConnection } from '../src/components/canvas/CanvasTextAudio.js';
import { buildCanvasExecution } from '../src/components/canvas/CanvasExecutionParams.js';
import { serializeCanvasDocument } from '../src/components/canvas/CanvasDocument.js';

function connected() {
  let nodes = ['text', 'text', 'audio', 'image', 'video'].map((type, index) => createCanvasNode(type, undefined, String(index)));
  nodes[0].data.content = '甲';
  nodes[1].data.content = '乙';
  for (const source of ['1', '0']) nodes = connectTextToAudio(nodes, { source, target: '2' });
  return nodes;
}

test('配音仅连接文本，显示上游原文，模型从直接连线冻结台词', () => {
  const nodes = connected();
  const target = nodes[2];
  assert.equal(target.data.prompt, '乙\n甲');
  for (const source of ['2', '3', '4']) assert.equal(isTextAudioConnection(nodes, { source, target: target.id }), false);
  assert.deepEqual(serializeCanvasDocument(nodes).businessBindings.map((edge) => [edge.fromId, edge.toId, edge.order]), [['1', '2', 0], ['0', '2', 1]]);
  const execution = buildCanvasExecution(target, nodes, { model: 'dubbing', prompt: target.data.prompt, params: { voiceRef: 'voice' } });
  assert.deepEqual(execution, { operation: 'audio.generate', modelRef: 'dubbing', parameters: { voiceRef: 'voice' } });
});

test('保留配音独立原文字节与合法零参数，拒绝没有台词及上游的生成', () => {
  const nodes = connected();
  const target = nodes[2];
  const request = buildCanvasExecution(target, nodes, { model: 'dubbing', prompt: ' 手工台词 \n' + target.data.prompt,
    params: { voiceRef: 'voice', pitch: 0 }, capabilities: { pitch: { min: -2, max: 2 } } });
  assert.equal(request.parameters.text, ' 手工台词 ');
  assert.equal(request.parameters.parameters.pitch, 0);
  const standalone = createCanvasNode('audio', undefined, 'standalone');
  assert.throws(() => buildCanvasExecution(standalone, [standalone], { model: 'dubbing', prompt: '', params: { voiceRef: 'voice' } }), /台词|输入/);
});
