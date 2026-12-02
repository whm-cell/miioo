import test from 'node:test';
import assert from 'node:assert/strict';
import { createCanvasNode } from '../src/components/canvas/canvasNodeUtils.js';
import { mergeCanvasFile, parseCanvasFile, prepareCanvasFileImport, serializeCanvasFile } from '../src/components/canvas/CanvasFile.js';
import { applyCanvasNodeState } from '../src/components/canvas/CanvasServerResults.js';
import { copyCanvasNodes, duplicateCanvasNodes, pasteCanvasNodes } from '../src/components/canvas/CanvasNodeActions.js';
import { commitCanvasResultBatch, createCanvasNodeResults, selectCanvasNodeResult } from '../src/components/canvas/CanvasNodeResults.js';

const uuid = (n) => `77000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
function assetResult(n, index = 0) { return { resultId: uuid(n + 10), index, assetId: uuid(n) }; }

function fixture() {
  const group = { id: 'group', type: 'canvasGroup', position: { x: 200, y: 100 },
    style: { width: 500, height: 280 }, data: { label: '组' } };
  const image = { ...createCanvasNode('image', { x: 8, y: 12 }, 'image'), parentId: group.id };
  const text = createCanvasNode('text', { x: 800, y: 0 }, 'text');
  image.data.textSourceIds = [text.id];
  image.data.secondary = { assetId: uuid(4) };
  text.data.content = '保留正文';
  const images = [assetResult(1, 0), assetResult(2, 1), assetResult(3, 2), assetResult(4, 3)];
  const chosen = images[1];
  const result = applyCanvasNodeState(image, { nodeId: image.id, currentResultId: chosen.resultId,
    currentResult: chosen, outputVersion: 2, usedInputs: [],
  }, { batches: [{ batchId: uuid(20), usedInputs: [], outputs: images, createdAt: '2026-01-01T00:00:00.000Z' }] });
  return [group, text, result];
}
const encode = async () => ({ contentType: 'image/png', bytesBase64: 'AAEC' });
const fetchMedia = async () => new Response(new Uint8Array([0, 1, 2]));
const signAsset = async () => 'https://cos.example/temporary-signature';
const exportFile = () => serializeCanvasFile(fixture(), '文件', { encode, fetchMedia, signAsset });

test('四图、当前第 2 张、父组、独立位置与连线均可往返，重复合并重映射身份', async () => {
  const raw = await exportFile();
  assert.doesNotMatch(raw, /https?:|blob:|data:|temporary-signature/);
  const parsed = parseCanvasFile(raw);
  const stored = parsed.results.find((row) => row.nodeId === 'image');
  assert.deepEqual(stored.current, [0, 1]);
  assert.deepEqual(stored.batches[0].outputs.map((value) => value.index), [0, 1, 2, 3]);
  let id = 30;
  const uploaded = await prepareCanvasFileImport(parsed, async () => ({ assetId: uuid(id++), asset_type: 'image' }));
  const imports = uploaded.find((item) => item.id === 'image');
  const selectedKey = stored.batches[0].outputs[1].mediaKey;
  const expectedSelectedAssetId = uuid(30 + Object.keys(parsed.media).indexOf(selectedKey));
  assert.equal(imports.data.canvasPendingResult.at(-1).value.assetId, expectedSelectedAssetId);
  assert.equal(imports.data.canvasPendingResult.length, 4);
  assert.ok(imports.data.secondary.assetId);
  let copyId = 70;
  const first = mergeCanvasFile([], uploaded, () => uuid(copyId++));
  const merged = mergeCanvasFile(first, uploaded, () => uuid(copyId++));
  const [group, text, image] = merged.slice(3);
  assert.equal(image.parentId, group.id);
  assert.deepEqual(image.data.textSourceIds, [text.id]);
  assert.equal(new Set(merged.map((item) => item.id)).size, 6);
  assert.deepEqual(group.style, fixture()[0].style);
});

test('文件拒绝错误选中索引或非当前候选损坏，上传前验证', async () => {
  const input = JSON.parse(await exportFile());
  const row = input.results.find((result) => result.nodeId === 'image');
  row.batches[0].outputs[0].mediaKey = 'missing';
  assert.throws(() => parseCanvasFile(JSON.stringify(input)), /格式/);
  row.batches[0].outputs[0].mediaKey = Object.keys(input.media)[0];
  row.current = [0, 8];
  assert.throws(() => parseCanvasFile(JSON.stringify(input)), /格式/);
});

test('W4 v1 的两稿保留历史和已选择的第一稿，媒体独立位置使用嵌入字节或稳定身份', async () => {
  const text = createCanvasNode('text', { x: 0, y: 0 }, 'legacy-text');
  text.data.content = '第一稿';
  const draft = (id, content) => ({ id, source: 'edit', requestedCount: 1, submittedAt: 0, completedAt: 0,
    results: [{ id: `${id}-result`, type: 'text', index: 0, content }] });
  const first = commitCanvasResultBatch(createCanvasNodeResults(), draft('first', text.data.content));
  const both = commitCanvasResultBatch(first, draft('second', '第二稿'));
  text.data.nodeResults = selectCanvasNodeResult(both, 'first-result');
  const image = createCanvasNode('image', { x: 400, y: 0 }, 'legacy-image');
  image.data.imageSourceIds = [text.id];
  image.data.secondary = { image: { assetId: uuid(2) } };
  image.data.independent = { url: 'data:image/png;base64,AAEC' };
  const legacy = parseCanvasFile(JSON.stringify({ format: 'miioo-canvas', version: 1, nodes: [text, image] }));
  assert.deepEqual(legacy.results[0].current, [0, 0]);
  assert.deepEqual(legacy.results[0].batches.map((batch) => batch.outputs[0].text), ['第一稿', '第二稿']);
  const imported = await prepareCanvasFileImport(legacy, async () => ({ assetId: uuid(8) }));
  assert.deepEqual(imported[0].data.canvasPendingResult.map(({ value }) => value.text), ['第二稿', '第一稿']);
  assert.equal(imported[1].data.secondary.image.assetId, uuid(2));
  assert.equal(imported[1].data.independent.assetId, uuid(8));
  assert.deepEqual(imported[1].data.textSourceIds, [text.id]);
});

test('复制粘贴及原位副本保留四图和当前第 2 张，重建请求身份且保留分组和连线', () => {
  const source = fixture().map((node) => ({ ...node, selected: true }));
  const clipboard = copyCanvasNodes(source);
  let id = 90;
  const makeId = () => uuid(id++);
  const paste = pasteCanvasNodes(source, clipboard, { x: 200, y: 200 }, makeId);
  const duplicate = duplicateCanvasNodes(source, makeId);
  const intentIds = [];
  for (const copies of [paste.slice(source.length), duplicate.slice(source.length)]) {
    const group = copies.find(({ type }) => type === 'canvasGroup');
    const text = copies.find(({ type }) => type === 'text');
    const image = copies.find(({ type }) => type === 'image');
    const pending = image.data.canvasPendingResult;
    assert.deepEqual(pending.map(({ value }) => value.assetId), [uuid(1), uuid(3), uuid(4), uuid(2)]);
    assert.equal(image.data.canvasNodeState, undefined);
    assert.equal(image.parentId, group.id);
    assert.deepEqual(image.data.textSourceIds, [text.id]);
    intentIds.push(...pending.map(({ requestId }) => requestId));
  }
  assert.equal(new Set(intentIds).size, 8);
});
