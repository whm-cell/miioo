import assert from 'node:assert/strict';
import test from 'node:test';
import { deferred } from './lib/mio-contract-harness.mjs';
import { editHarness } from './lib/mio-subject-edit-harness.mjs';

test('迟到详情只恢复未编辑字段且不能覆盖较新已确认 revision', async () => {
  const h = editHarness();
  h.changesRef.current.name = '本地名称';
  await h.load(h.signal);
  assert.equal(h.state.draft.name, '本地名称');
  assert.equal(h.state.draft.displayPrompt, '新提示词');
  await h.save();
  assert.equal(h.revisionRef.current, 5);
  await h.load(h.signal);
  assert.equal(h.revisionRef.current, 5);
  assert.equal(h.state.draft.name, '本地名称');
});

test('多个详情读取仅应用最后一个仍属当前页面的响应', async () => {
  const old = deferred();
  const latest = deferred();
  let calls = 0;
  const h = editHarness({ apiGetSubjectDetail: () => (++calls === 1 ? old.promise : latest.promise) });
  const a = h.load(h.signal), b = h.load(h.signal);
  latest.resolve({ id: 's', revision: 9, name: '新', attributes: {} });
  await b;
  old.resolve({ id: 's', revision: 8, name: '旧', attributes: {} });
  await a;
  assert.equal(h.state.draft.name, '新');
  assert.equal(h.revisionRef.current, 9);
});

test('关闭时必须先保存草稿；冲突留住原字段和面板', async () => {
  const h = editHarness({ apiUpdateSubject: async () => { throw Error('版本已更新'); } });
  h.changesRef.current.name = '修改';
  await h.close();
  assert.equal(h.state.closed, undefined);
  assert.equal(h.state.error, '版本已更新');
  assert.equal(h.changesRef.current.name, '修改');
});
