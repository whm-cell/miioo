import assert from 'node:assert/strict';
import test from 'node:test';
import { flush } from './lib/workbench-hook-harness.mjs';
import { command, ownerId, projectId, record, subjectId, subjectTaskHarness, taskId } from './lib/mio-subject-task-harness.mjs';

const batch = (values = {}) => record({
  type: 'batch-subject', subjectIds: [subjectId], command: { action: 'batch', input: {
    baseRevision: 3, modelRef: command.input.modelRef, subjectIds: [subjectId], onlyWithoutPrimary: true,
  } }, ...values,
});

test('刷新只接管本账号本项目的批量任务，其他账号与旧行为记录保留', async () => {
  const h = await subjectTaskHarness([batch(), batch({ ownerId: 'other' }), batch({ drama: false, taskId: 'old' })]);
  try {
    h.view();
    await flush();
    assert.deepEqual(h.reads, [taskId]);
    assert.deepEqual(h.removed, [taskId]);
    assert.deepEqual([...h.rows.values()].map(row => row.ownerId), ['other', ownerId]);
  } finally { h.unmount(); }
});

test('批量接收回包丢失时，刷新严格沿原 requestId、范围和定稿过滤条件恢复', async () => {
  const originalId = '77777777-7777-4777-8777-777777777777';
  const pending = batch({ taskId: originalId, submissionUnknown: true });
  const h = await subjectTaskHarness([pending]);
  try {
    h.view();
    await flush();
    assert.equal(h.posts.length, 1);
    assert.deepEqual({ ...h.posts[0], signal: undefined }, { ...pending.command.input, requestId: originalId, signal: undefined });
    assert.equal([...h.rows.values()][0].taskId, taskId);
    assert.equal([...h.rows.values()][0].submissionUnknown, false);
    h.prep.resolve({ id: taskId, projectId, state: 'succeeded', output: [
      { subjectId, status: 'succeeded', candidateIds: ['new-image'], errorCode: null },
    ] });
    await flush();
    assert.deepEqual(h.removed, [originalId, taskId]);
    assert.deepEqual(h.view().outcomes[subjectId].candidateIds, ['new-image']);
  } finally { h.unmount(); }
});

test('已知任务 unknown 只读取原编号，终态确认与预览读取分别处理', async () => {
  const h = await subjectTaskHarness([batch()], { apiGetScriptTask: async () => ({ id: taskId, state: 'unknown' }) });
  try {
    h.view();
    await flush();
    assert.equal(h.posts.length, 0);
    assert.equal(h.rows.size, 1);
    assert.equal(h.view().outcomes[subjectId].status, 'unknown');
  } finally { h.unmount(); }

  const resultPending = await subjectTaskHarness([batch()]);
  resultPending.args.refresh = async () => { throw Error('预览未刷新'); };
  try {
    resultPending.view();
    await flush();
    assert.deepEqual(resultPending.removed, [taskId]);
    assert.equal(resultPending.view().outcomes[subjectId].status, 'succeeded');
    assert.match(resultPending.feedback.at(-1)[0], /预览未刷新/);
  } finally { resultPending.unmount(); }
});
