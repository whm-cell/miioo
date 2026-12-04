import assert from 'node:assert/strict';
import test from 'node:test';
import { subjectExtractionHarness } from './lib/mio-subject-extraction-harness.mjs';

test('已知提取任务受理后暂停时只查询原 taskId，结果待读时只刷新项目和三类主体', async () => {
  const accepted = subjectExtractionHarness({ pending: { taskId: 'task', phase: 'subject', status: 'paused' } });
  await accepted.run();
  assert.deepEqual(accepted.calls[0], ['task', 'task']);
  assert.ok(!accepted.calls.some(([name]) => name === 'extract'));
  const results = subjectExtractionHarness({ pending: { taskId: 'task', phase: 'results', status: 'paused' } });
  await results.run();
  assert.deepEqual(results.calls.slice(0, 3).map(([name]) => name), ['overview', 'episodes', 'subjects']);
  assert.equal(results.pending(), null);
});

test('提取回包丢失时保留完整冻结参数，重取原请求不得重新挑选正式分集', async () => {
  const requests = [];
  const h = subjectExtractionHarness({
    apiExtractSubjectsByEpisodes: async (_projectId, input) => {
      requests.push({ ...input, signal: undefined });
      if (requests.length === 1) throw Object.assign(new Error('丢失 202'), { isNetworkError: true });
      return { id: 'task', state: 'pending' };
    },
  });
  await h.run();
  assert.equal(h.pending().status, 'unknown');
  assert.equal(h.pending().input.sourceRevision, 9);
  assert.deepEqual(h.pending().input.episodeIds, ['episode']);
  await h.run();
  assert.deepEqual(requests[0], requests[1]);
  assert.equal(h.pending(), null);
});

test('无冻结原请求的历史异常提示待核对，不自动二次提交', async () => {
  const h = subjectExtractionHarness({ pending: { status: 'unknown', error: '旧记录不明确' } });
  await h.run();
  assert.ok(!h.calls.some(([name]) => name === 'extract'));
  assert.match(h.calls.at(-1)[1], /旧记录不明确/);
});

test('已知任务返回 unknown 后保留原 taskId，后续继续 GET 不新建同类请求', async () => {
  const h = subjectExtractionHarness({
    pending: { taskId: 'task', phase: 'subject', status: 'paused' },
    followDramaWork: async () => { throw Object.assign(new Error('执行未知'), { state: 'unknown' }); },
  });
  await h.run();
  await h.run();
  assert.equal(h.pending().taskId, 'task');
  assert.equal(h.pending().status, 'unknown');
  assert.deepEqual(h.calls.filter(([name]) => name === 'task'), [['task', 'task'], ['task', 'task']]);
  assert.ok(!h.calls.some(([name]) => name === 'extract'));
});

test('原请求编号写入失败时阻止生成', async () => {
  const h = subjectExtractionHarness({ writePendingSubjectExtraction: () => { throw Error('本地日志不可写'); } });
  await h.run();
  assert.ok(!h.calls.some(([name]) => name === 'extract'));
  assert.match(h.calls.at(-1)[1], /不可写/);
});
