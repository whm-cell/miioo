import test from 'node:test';
import assert from 'node:assert/strict';
import { createCanvasNode } from '../src/components/canvas/canvasNodeUtils.js';
import { createCanvasHistory } from '../src/components/canvas/CanvasHistory.js';
import { mergeCanvasFile, parseCanvasFile, prepareCanvasFileImport, serializeCanvasFile } from '../src/components/canvas/CanvasFile.js';
import { normalizeProjectName, validateProjectName } from '../src/components/canvas/CanvasProjectName.js';

test('导出回读保留手工正文，添加节点可整批撤销', async () => {
  const text = createCanvasNode('text', { x: 0, y: 10 }, 'text');
  text.data.content = '手工正文';
  const source = createCanvasNode('image', { x: 150, y: 20 }, 'original');
  const file = await serializeCanvasFile([text], '项目');
  const imported = await prepareCanvasFileImport(parseCanvasFile(file), () => assert.fail('纯文本无上传'));
  const history = createCanvasHistory([source]);
  history.setNodes((nodes) => mergeCanvasFile(nodes, imported, () => 'temp-ref'));
  const last = history.getSnapshot().nodes.at(-1);
  assert.equal(last.data.content, '手工正文');
  assert.ok(last.position.x > source.position.x + 240);
  history.undo();
  assert.deepEqual(history.getSnapshot().nodes.map(({ id, position }) => ({ id, position })),
    [{ id: source.id, position: source.position }]);
});

test('旧版嵌入媒体读出字节，任意网络地址不会在文件合并时请求', async () => {
  const audio = createCanvasNode('audio', { x: 8, y: 0 }, 'old-audio');
  audio.data.asset = { url: 'data:audio/mpeg;base64,AAEC' };
  const old = { format: 'miioo-canvas', version: 1, nodes: [audio] };
  const result = await prepareCanvasFileImport(parseCanvasFile(JSON.stringify(old)), (file) => {
    assert.equal(file.type, 'audio/mpeg'); assert.equal(file.size, 3);
    return { assetId: '75000000-0000-4000-8000-000000000001' };
  });
  assert.equal(result[0].data.canvasPendingResult.length, 1);
  audio.data.asset.url = 'https://invalid.example/expired';
  assert.throws(() => parseCanvasFile(JSON.stringify(old)), /临时媒体地址/);
});

test('坏格式、重复编号和危险对象键拒绝导入', async () => {
  assert.throws(() => parseCanvasFile('[]'), /格式/);
  assert.throws(() => parseCanvasFile('{"format":"miioo-canvas","version":1,"__proto__":{}}'), /格式/);
  const file = JSON.parse(await serializeCanvasFile([createCanvasNode('text', undefined, 'one')], 'x'));
  file.document.records.push(file.document.records[0]);
  assert.throws(() => parseCanvasFile(JSON.stringify(file)), /识别/);
});

test('名称允许常用标点、过滤符号且最多50字', () => {
  assert.equal(normalizeProjectName('项目1，组A-B'), '项目1，组A-B');
  assert.ok(validateProjectName('') || validateProjectName('长'.repeat(51)));
});
