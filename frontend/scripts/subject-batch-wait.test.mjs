import test from 'node:test';
import assert from 'node:assert/strict';
import { followDramaWork } from '../src/api/dramaRequest.js';

const id = '33333333-3333-4333-8333-333333333333';
const pending = { id, state: 'pending' };
const temporary = Object.assign(new Error('不可查询'), { status: 503 });

test('连续三次 503 暂停等待原任务编号，无成功回执', async () => {
  const reads = [];
  await assert.rejects(followDramaWork(pending, async got => { reads.push(got); throw temporary; }, { interval: 0 }), temporary);
  assert.deepEqual(reads, [id, id, id]);
});

test('短暂失败后读取同一个 DRAMA_TASK，保留批量中部分成功', async () => {
  const output = [{ subjectId: 'first', candidateIds: ['one'], errorCode: null },
    { subjectId: 'second', candidateIds: [], errorCode: 'IMAGE_UNAVAILABLE' }];
  let attempts = 0;
  const result = await followDramaWork(pending, async got => {
    assert.equal(got, id);
    if (attempts++ === 0) throw temporary;
    return { id, state: 'succeeded', output };
  }, { interval: 0 });
  assert.deepEqual(result.output, output);
});

test('取消读取后不查询新编号，也不把未知状态判为成功', async () => {
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(followDramaWork(pending, () => assert.fail(), { signal: controller.signal }), { name: 'AbortError' });
  await assert.rejects(followDramaWork({ id, state: 'unknown' }, () => assert.fail()), { state: 'unknown' });
});

test('结束条件只取领域 state，查询错位与超时不算完成', async () => {
  await assert.rejects(followDramaWork(pending, () => assert.fail(), { timeout: 0 }), /仍在处理/);
  await assert.rejects(followDramaWork(pending, async () => ({ id: 'other', state: 'succeeded' }), { interval: 0 }), /原编号/);
  await assert.rejects(followDramaWork({ id, state: 'conflicted', errorCode: 'REVISION_CONFLICT' }, () => assert.fail()),
    { state: 'conflicted', code: 'REVISION_CONFLICT' });
});
