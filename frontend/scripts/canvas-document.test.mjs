import assert from 'node:assert/strict';
import test from 'node:test';
import { readCanvasDocument, serializeCanvasDocument } from '../src/components/canvas/CanvasDocument.js';
import { createCanvasNode } from '../src/components/canvas/canvasNodeUtils.js';

const assetId = '71000000-0000-4000-8000-000000000002';
const materialId = '71000000-0000-4000-8000-000000000003';

test('四种节点、层级、分组尺寸、文本尺寸、业务参数与绑定形状从 xyflow 文档恢复', () => {
  const group = { id: 'g', type: 'canvasGroup', position: { x: 0, y: 20 }, style: { width: 400, height: 300 }, data: { label: '分组' } };
  const text = { ...createCanvasNode('text', { x: 0, y: 0 }, 't'), parentId: 'g', width: 320, height: 280 };
  const video = createCanvasNode('video', { x: 400, y: 0 }, 'v');
  video.data.referenceInputs = [{ sourceId: 'i', slot: 0 }];
  video.data.parameters = { ratio: '1:1', steps: 0 };
  const image = createCanvasNode('image', { x: 0, y: 350 }, 'i');
  image.data.documentMedia = { materialId };
  const audio = createCanvasNode('audio', { x: 350, y: 400 }, 'a');
  audio.data.documentMedia = { assetId };
  const document = serializeCanvasDocument([text, group, video, image, audio], [], { x: 30, y: 0, zoom: 0.8 });
  const restored = readCanvasDocument(document);
  assert.deepEqual(restored.nodes.map((node) => node.id), ['g', 't', 'v', 'i', 'a']);
  assert.deepEqual(restored.nodes[0].style, group.style);
  assert.equal(restored.nodes[1].parentId, group.id);
  assert.equal(restored.nodes[1].width, 320);
  assert.deepEqual(restored.nodes[2].data.referenceInputs, [{ sourceId: 'i', slot: 0 }]);
  assert.deepEqual(restored.nodes[2].data.parameters, { ratio: '1:1', steps: 0 });
  assert.deepEqual(restored.nodes[3].data.documentMedia, { materialId });
  assert.deepEqual(restored.nodes[4].data.documentMedia, { assetId });
  assert.deepEqual(restored.viewport, { x: 30, y: 0, zoom: 0.8 });
  assert.deepEqual(document.businessBindings.map(({ fromId, toId, order }) => [fromId, toId, order]), [['i', 'v', 0]]);
});

test('错误 schema、循环父组和双重身份不作为合法文档打开', () => {
  const document = serializeCanvasDocument([createCanvasNode('video', { x: 0, y: 0 }, 'v')]);
  assert.throws(() => readCanvasDocument({ ...document, schemaVersion: 0 }), /格式/);
  const row = document.records[0];
  assert.throws(() => readCanvasDocument({ ...document, records: [{ ...row, props: { ...row.props, assetId, materialId } }] }), /冲突/);
  assert.throws(() => readCanvasDocument({ ...document, records: [
    { id: 'g1', x: 0, y: 0, type: 'canvasGroup', props: { parentId: 'g2' } },
    { id: 'g2', x: 0, y: 0, type: 'canvasGroup', props: { parentId: 'g1' } },
  ] }), /组合/);
});

test('无当前结果且待提交队列为空时，旧画布的资产和认证素材编号可随文档往返', () => {
  for (const documentMedia of [{ assetId }, { materialId }]) {
    const node = createCanvasNode('image');
    node.data.documentMedia = { ...documentMedia };
    node.data.canvasNodeState = { currentResultId: null, currentResult: null };
    node.data.canvasPendingResult = [];
    const document = serializeCanvasDocument([node]);
    const { props } = document.records[0];
    assert.equal(props.assetId, documentMedia.assetId);
    assert.equal(props.materialId, documentMedia.materialId);
    assert.deepEqual(readCanvasDocument(document).nodes[0].data.documentMedia, documentMedia);
  }
});

const resultId = '71000000-0000-4000-8000-000000000004';
for (const [scenario, state] of [
  ['已有当前结果编号', { canvasNodeState: { currentResultId: resultId } }],
  ['仅有当前结果对象', { canvasNodeState: { currentResult: { resultId, assetId } } }],
  ['有待提交结果', { canvasPendingResult: [{ value: { assetId } }] }],
]) {
  test(`媒体节点${scenario}时，保存布局不再写入旧的顶层素材编号`, () => {
    for (const type of ['image', 'video', 'audio']) {
      const node = createCanvasNode(type);
      const documentMedia = type === 'video' ? { materialId } : { assetId };
      Object.assign(node.data, { documentMedia: { ...documentMedia } }, state);
      const { props } = serializeCanvasDocument([node]).records[0];
      assert.equal(Object.hasOwn(props, 'assetId'), false, type);
      assert.equal(Object.hasOwn(props, 'materialId'), false, type);
      assert.deepEqual(node.data.documentMedia, documentMedia);
    }
  });
}
