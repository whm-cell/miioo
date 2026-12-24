import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { groupSubjects } from '../src/utils/subjectAdapter.js';

const page = readFileSync(new URL('../src/pages/SubjectPage.jsx', import.meta.url), 'utf8');
const counts = page.match(/const counts = (\{ char: .*?\});/)?.[1];
assert.ok(counts);
const readCounts = new Function('chars', 'scenes', 'props', 'return ' + counts);

test('全量按类型分组，标签显示超过原单页上限的实际数量', () => {
  const items = Array.from({ length: 75 }, (_, id) => ({ id, kind: ['character', 'scene', 'prop'][id % 3] }));
  const { chars, scenes, props } = groupSubjects(items);
  assert.deepEqual(readCounts(chars, scenes, props), { char: 25, scene: 25, prop: 25 });
});

test('新增和删除后标签立即按列表更新，无旧分页总数覆盖', () => {
  const chars = [{ id: 1 }];
  assert.deepEqual(readCounts(chars, [], []), { char: 1, scene: 0, prop: 0 });
  assert.deepEqual(readCounts([], [{ id: 2 }], []), { char: 0, scene: 1, prop: 0 });
});
