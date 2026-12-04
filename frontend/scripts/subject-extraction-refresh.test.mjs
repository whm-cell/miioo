import assert from 'node:assert/strict';
import test from 'node:test';
import { flush } from './lib/workbench-hook-harness.mjs';
import { subjectExtractionHarness } from './lib/mio-subject-extraction-harness.mjs';

test('提取已结算后同步角色、场景、道具、总览和正式分集，按原项目确认', async () => {
  const subjects = [{ id: '角色', kind: 'character' }, { id: '场景', kind: 'scene' }, { id: '道具', kind: 'prop' }];
  const h = subjectExtractionHarness({ pending: { taskId: 'task', phase: 'results' }, apiGetSubjects: async () => subjects });
  await h.run();
  assert.deepEqual(h.state.setSharedChars, [subjects[0]]);
  assert.deepEqual(h.state.setSharedScenes, [subjects[1]]);
  assert.deepEqual(h.state.setSharedProps, [subjects[2]]);
  assert.equal(h.state.setEpisodesReadProjectId, 'p');
  assert.equal(h.pending(), null);
});

for (const change of ['项目', '会话']) {
  test(`切换${change}时迟到结果不写入其他项目列表`, async () => {
    let resolve;
    let session = 1;
    const delay = new Promise(done => { resolve = done; });
    const h = subjectExtractionHarness({
      pending: { taskId: 'task', phase: 'results' }, apiGetSubjects: () => delay,
      getAuthSessionGeneration: () => session,
    });
    const running = h.run();
    await flush();
    if (change === '项目') h.deps.projectDetailOwner.current = { id: 'other', session };
    else session++;
    resolve([{ id: 'old', kind: 'character' }]);
    await running;
    assert.equal(h.state.setSharedChars, undefined);
    assert.equal(h.state.setEpisodesReadProjectId, undefined);
  });
}

test('结果读取失败仅保留已结算编号和重试入口，不清空已有卡片', async () => {
  const h = subjectExtractionHarness({
    pending: { taskId: 'task', phase: 'results' },
    apiGetSubjects: async () => { throw Error('列表暂不可读'); },
  });
  await h.run();
  assert.equal(h.pending().taskId, 'task');
  assert.equal(h.pending().phase, 'results');
  assert.equal(h.state.setSharedChars, undefined);
  assert.equal(h.state.setExtractErrorByProject.p, '列表暂不可读');
});
