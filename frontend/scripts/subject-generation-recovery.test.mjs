import assert from 'node:assert/strict';
import test from 'node:test';
import { deferred } from './lib/mio-contract-harness.mjs';
import { flush } from './lib/workbench-hook-harness.mjs';
import { command, projectId, record, subjectId, subjectTaskHarness, taskId } from './lib/mio-subject-task-harness.mjs';

const selection = { type: 'subject-single', subjectId, tab: 'char' };

test('离页后回包迟到时保留原归属受理编号，不应用候选也不释放记录', async () => {
  const pending = deferred();
  const h = await subjectTaskHarness([], { apiGenerateSubjectImage: (_project, _subject, input) => {
    return pending.promise.then(() => ({ id: taskId, projectId, requestId: input.requestId, state: 'pending' }));
  } });
  const submitted = h.view().submit(selection, command);
  h.unmount();
  pending.resolve();
  await submitted;
  assert.equal([...h.rows.values()][0].taskId, taskId);
  assert.deepEqual(h.refreshes, []);
});

for (const failure of ['读写预检', '临时占位落盘']) {
  test(`${failure}失败时不创建任何付费请求`, async () => {
    const reject = () => { throw Error('存储不可用'); };
    const h = await subjectTaskHarness([], failure === '读写预检'
      ? { assertPendingTaskStorageReady: reject } : { addPendingTask: reject });
    try {
      assert.equal(await h.view().submit(selection, command), false);
      assert.deepEqual(h.posts, []);
      assert.match(h.feedback.at(-1)[0], /存储不可用/);
    } finally { h.unmount(); }
  });
}

test('原任务结果读取失败保留编号，确认冲突只补读当前候选不自动使用主图', async () => {
  const failed = await subjectTaskHarness([record()], { apiGetScriptTask: async () => { throw Error('查询失败'); } });
  try {
    failed.view();
    await flush();
    assert.equal(failed.rows.size, 1);
    assert.deepEqual(failed.refreshes, []);
  } finally { failed.unmount(); }

  const conflicted = await subjectTaskHarness([record()], { apiGetScriptTask: async () => ({ id: taskId, state: 'conflicted' }) });
  try {
    conflicted.view();
    await flush();
    assert.deepEqual(conflicted.refreshes, [{ id: taskId, state: 'conflicted' }]);
    assert.deepEqual(conflicted.removed, [taskId]);
    assert.deepEqual(conflicted.posts, []);
  } finally { conflicted.unmount(); }
});
