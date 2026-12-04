import assert from 'node:assert/strict';
import test from 'node:test';
import { deferred } from './lib/mio-contract-harness.mjs';
import { flush } from './lib/workbench-hook-harness.mjs';
import { editHarness } from './lib/mio-subject-edit-harness.mjs';

test('旧保存请求处理期间的新字段由下一次写确认，版本串行递增', async () => {
  const responses = [], fields = [];
  const h = editHarness({ apiUpdateSubject: (_p, _id, body) => {
    const next = deferred();
    fields.push({ name: body.name, baseRevision: body.baseRevision });
    responses.push(next);
    return next.promise;
  } });
  h.changesRef.current.name = '旧输入';
  const first = h.save();
  await flush();
  h.changesRef.current.name = '新输入';
  const second = h.save();
  responses[0].resolve({ id: 's', revision: 4, name: '旧输入' });
  await first;
  await flush();
  assert.equal(h.changesRef.current.name, '新输入');
  responses[1].resolve({ id: 's', revision: 5, name: '新输入' });
  await second;
  assert.deepEqual(fields, [{ name: '旧输入', baseRevision: 3 }, { name: '新输入', baseRevision: 4 }]);
  assert.deepEqual(h.changesRef.current, {});
});

test('账号切换或面板卸载后，队列停止处理等待中的草稿', async () => {
  const h = editHarness();
  h.changesRef.current.description = '待写';
  h.abort();
  await assert.rejects(h.save(), { name: 'AbortError' });
  assert.equal(h.state.updated, undefined);
});

test('保存原版表单的描述时只写描述和当前主体版本', async () => {
  const h = editHarness();
  h.changesRef.current.description = '黑发';
  await h.close();
  assert.deepEqual(Object.keys(h.state.updated).sort(), ['baseRevision', 'description', 'revision', 'signal']);
  assert.equal(h.state.updated.description, '黑发');
  assert.equal(h.state.updated.baseRevision, 3);
  assert.equal(h.state.closed, true);
});

test('剧本主体专用字段与最近一次读取的完整属性一起保存', async () => {
  const saved = { role: '主角', age: '30', other: '用户原有的扩展属性' };
  const h = editHarness({ apiGetSubjectDetail: async () => ({ revision: 7, displayPrompt: '保持图像词', attributes: saved }) });
  await h.load(h.signal);
  assert.deepEqual(h.state.draft.attributes, saved);
  h.changesRef.current.attributes = { age: '', appearance: '红衣' };
  await h.load(h.signal);
  assert.deepEqual(h.state.draft.attributes, { ...saved, age: '', appearance: '红衣' });
  await h.save();
  assert.deepEqual(h.state.updated.attributes, { ...saved, age: '', appearance: '红衣' });
  assert.equal(h.state.updated.displayPrompt, undefined);
  assert.equal(h.state.updated.baseRevision, 7);
  assert.deepEqual(h.changesRef.current, {});
});
