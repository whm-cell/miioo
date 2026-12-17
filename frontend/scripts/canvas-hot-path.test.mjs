import assert from 'node:assert/strict';
import test from 'node:test';
import { createCanvasHistory } from '../src/components/canvas/CanvasHistory.js';
import { guardCanvasNodeChanges, guardCanvasNodeUpdate } from '../src/components/canvas/CanvasOperationGuards.js';
import { affectedCanvasGroups, fitCanvasGroups } from '../src/components/canvas/CanvasGroups.js';

test('2400 节点批量变更、锁校验和历史往返的 ID 读取量线性受限', t => {
  const count = 2400;
  let reads = 0;
  const nodes = Array.from({ length: count }, (_, i) => ({
    get id() { reads++; return String(i); },
    type: 'text', position: { x: i, y: 0 }, data: {},
  }));
  const changes = nodes.map(n => ({ id: n.id, type: 'position', position: { x: 0, y: 1 } }));
  const moved = nodes.map((n, i) => ({ ...n, position: changes[i].position }));
  reads = 0;
  const start = performance.now();
  assert.equal(guardCanvasNodeChanges(nodes, changes).length, count);
  assert.equal(guardCanvasNodeUpdate(nodes, moved, { origin: 'system' }), moved);
  const locked = nodes.slice();
  locked[0] = { ...nodes[0], data: { submissionLocked: true } };
  assert.equal(guardCanvasNodeUpdate(locked, [locked[0], ...moved.slice(1)]).length, count);
  const elapsed = performance.now() - start;
  assert.ok(reads < count * 20, '批量守卫不应为每个变更再遍历整图');
  t.diagnostic(`2400 节点三次守卫合计 ${elapsed.toFixed(2)} ms，原节点 ID 读取 ${reads} 次`);

  const history = createCanvasHistory(moved);
  history.setNodes(nodes);
  reads = 0;
  const undoStart = performance.now();
  history.undo();
  assert.ok(reads < count * 20, '撤销不应为每个字段补丁重扫原节点');
  assert.deepEqual(history.getSnapshot().nodes.map(n => n.position), moved.map(n => n.position));
  t.diagnostic(`2400 节点整批撤销及结果校验 ${(performance.now() - undoStart).toFixed(2)} ms`);
  history.redo();
  assert.deepEqual(history.getSnapshot().nodes.map(n => n.position), nodes.map(n => n.position));
});

test('2400 节点分组批量定位与调整不会逐组重扫节点', () => {
  let reads = 0;
  const nodes = Array.from({ length: 800 }, (_, i) => {
    const parentId = 'g' + i;
    return [
      { id: parentId, type: 'canvasGroup', position: { x: 0, y: 0 }, data: {}, style: {} },
      ...[0, 1].map(x => ({ id: parentId + '-' + x, get parentId() { reads++; return parentId; },
        type: 'image', position: { x: x * 300, y: 0 }, data: {} })),
    ];
  }).flat();
  const ids = affectedCanvasGroups(new Map(nodes.map(n => [n.id, n])), nodes.map(n => ({ type: 'dimensions', id: n.id })));
  const next = fitCanvasGroups(nodes, ids);
  assert.equal(ids.size, 800);
  assert.equal(next.at(-1).position.x, 320);
  assert.ok(reads < nodes.length * 10);
});

test('没有提交锁和临时预览时不读取出边、不递归扫描预览', () => {
  const node = { id: 'a', type: 'text', data: {
    get textSourceIds() { assert.fail('无锁无需读取出边'); },
    nested: { get url() { assert.fail('无本地预览无需读取嵌套 URL'); } },
  } };
  const selected = { ...node, selected: true };
  const next = [selected];
  assert.equal(guardCanvasNodeUpdate([node], next), next);
  const history = createCanvasHistory([node]);
  history.setNodes(next, { record: false });
  assert.equal(history.getSnapshot().nodes[0], selected);
});
