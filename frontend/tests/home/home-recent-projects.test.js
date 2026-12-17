import test from 'node:test';
import assert from 'node:assert/strict';
import { selectHomeCards, projectEditedTime } from '../../src/components/home/HomeRecentProjects.js';
const project = (id, day, type = 'canvas') => ({ id, name: '真实项目' + id, project_type: type, updated_at: '2026-12-' + day + 'T12:00:00+08:00', created_at: '2026-01-01T00:00:00Z' });
test('zero, one and two projects fill official slots in order', () => {
  assert.deepEqual(selectHomeCards([]).cards.map(p => p.id), ['official-canvas', 'official-storyboard']);
  assert.deepEqual(selectHomeCards([project(1, '01')]).cards.map(p => p.id), [1, 'official-canvas']);
  assert.deepEqual(selectHomeCards([project(1, '01'), project(2, '02', 'video')]).cards.map(p => p.id), [2, 1]);
});
test('more than two merges creation entries and shows newest three across types', () => {
  const result = selectHomeCards([project(1, '01'), project(2, '04', 'video'), project(3, '03'), project(4, '02')]);
  assert.equal(result.compact, true);
  assert.deepEqual(result.cards.map(p => p.id), [2, 3, 4]);
  assert.equal(result.cards[0].kind, 'storyboard');
});
test('uses edit timestamps, deduplicates and excludes templates', () => {
  const result = selectHomeCards([project(1, '01'), project(1, '03'), { ...project(2, '04'), is_template: true }, project(3, '02')]);
  assert.deepEqual(result.cards.map(p => p.id), [1, 3]);
  assert.equal(projectEditedTime({ created_at: '2026-12-01' }), null);
  assert.equal(projectEditedTime({ updated_at: 'bad' }), null);
});
test('official targets are unconfigured until real documents are provided', () => {
  assert.ok(selectHomeCards([]).cards.every(p => p.projectId === null));
});
