import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const source = readFileSync(new URL('../src/pages/SubjectPage.jsx', import.meta.url), 'utf8');
const start = source.indexOf('  const refreshShared = useCallback(');
const end = source.indexOf('  const refresh = useCallback(', start);
const shared = source.slice(start, end);

test('受控主体任务完成后调用父级当前项目读取，页签离开时不回写', async () => {
  const controller = new AbortController();
  const calls = [];
  const refresh = new Function('useCallback', 'lifetime', 'onRefreshSubjects', 'projectId',
    'getAuthSessionGeneration', shared + '; return refreshShared;')(
    callback => callback, { current: controller }, (...args) => calls.push(args), 'project', () => 1,
  );
  await refresh();
  controller.abort();
  await refresh();
  assert.deepEqual(calls, [['project', 1]]);
});

test('候选变更只通知父级按当前项目读取，不在主体页写入分镜缓存', () => {
  assert.match(source, /await onRefreshSubjects\?\.\(projectId, getAuthSessionGeneration\(\)\)/);
  assert.doesNotMatch(source, /apiGetSubjectAssets|apiDeleteSubjectAssets|apiGetStoryboards/);
});
