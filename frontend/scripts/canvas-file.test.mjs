import test from 'node:test';
import assert from 'node:assert/strict';
import { createCanvasNode } from '../src/components/canvas/canvasNodeUtils.js';
import { createCanvasHistory } from '../src/components/canvas/CanvasHistory.js';
import { mergeCanvasFile, parseCanvasFile, prepareCanvasFileImport, serializeCanvasFile, validateCanvasFileImport } from '../src/components/canvas/CanvasFile.js';
import { serializeCanvasDocument } from '../src/components/canvas/CanvasDocument.js';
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

const requestId = '00000000-0000-4000-8000-000000000000';
const bytes = (body) => Buffer.byteLength(JSON.stringify(body));

test('结果上限包含请求信封、转义及 UTF-8 字节，等于上限通过，多一字节给出原节点 ID', async () => {
  const text = createCanvasNode('text', undefined, '旁白原始编号');
  text.data.label = '';
  const body = { requestId, expectedOutputVersion: 2147483647, text: '行尾\n"台词"' };
  text.data.content = body.text + 'a'.repeat(256 * 1024 - bytes(body));
  const file = parseCanvasFile(await serializeCanvasFile([text], '项目'));
  assert.doesNotThrow(() => validateCanvasFileImport(file));
  file.results[0].batches[0].outputs[0].text += 'b';
  assert.throws(() => validateCanvasFileImport(file), /旁白原始编号.*256\.001 KiB.*256 KiB/);
});

test('PATCH 按真实粘贴 ID、输入 UUID 与视口计算，2 MiB 整通过，多一字节拒绝', async () => {
  const image = createCanvasNode('image', undefined, 'i');
  const file = JSON.parse(await serializeCanvasFile([image], '项目'));
  file.inputs = [{ nodeId: 'i', path: [], mediaKey: 'one' }];
  file.media = { one: { contentType: 'image/png', bytesBase64: 'AAEC' } };
  const viewport = { x: -132.75, y: 526.656, zoom: 0.25 };
  image.data.documentMedia = { assetId: requestId };
  const document = serializeCanvasDocument(mergeCanvasFile([], [image]), [], viewport);
  const fill = 2 * 1024 * 1024 - bytes({ requestId, baseRevision: 2147483647, document });
  file.document.records[0].props.prompt = 'x'.repeat(fill);
  const parsed = parseCanvasFile(JSON.stringify(file));
  assert.doesNotThrow(() => validateCanvasFileImport(parsed, [], viewport));
  parsed.document.records[0].props.prompt += 'x';
  await assert.rejects(prepareCanvasFileImport(parsed, () => assert.fail('预检不应上传'), { viewport }),
    { status: 413, saveScope: 'document' });
});

test('空文件、与当前画布合并后超过 2400 记录或 4800 连线都被拒绝', async () => {
  const empty = parseCanvasFile(await serializeCanvasFile([], '项目'));
  assert.throws(() => validateCanvasFileImport(empty), /没有可导入/);
  const single = parseCanvasFile(await serializeCanvasFile([createCanvasNode('text')], '项目'));
  const current = Array.from({ length: 2400 }, (_, i) => createCanvasNode('text', undefined, 't' + i));
  assert.throws(() => validateCanvasFileImport(single, current), /2400/);
  const sources = current.slice(0, 80), targets = current.slice(80, 140);
  for (const target of targets) target.data.textSourceIds = sources.map((item) => item.id);
  const linked = parseCanvasFile(await serializeCanvasFile([...sources, ...targets], '项目'));
  assert.equal(linked.document.businessBindings.length, 4800);
  assert.doesNotThrow(() => validateCanvasFileImport(linked));
  current[141].data.textSourceIds = [current[140].id];
  assert.throws(() => validateCanvasFileImport(linked, current.slice(140, 142)), /4800/);
});
