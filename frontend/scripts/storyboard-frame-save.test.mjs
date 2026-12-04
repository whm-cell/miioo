import test from 'node:test';
import assert from 'node:assert/strict';
import { deferred, mockFetch, request } from './lib/mio-contract-harness.mjs';
import { flush, hookFixture } from './lib/workbench-hook-harness.mjs';

const tasks = await import('../src/utils/DramaShotMediaTasks.js');
const [projectId, episodeId, ownerId, shotId, candidateId, jobId, imageAssetId, imageCandidateId] =
  Array.from({ length: 8 }, () => crypto.randomUUID());
const target = { timestampSeconds: 0 };
const source = { baseRevision: 3, candidateId, target };
const frame = { jobId, state: 'succeeded', target, assetId: imageAssetId, candidateId: imageCandidateId, revision: 4, errorCode: null };

async function setup(apply) {
  const notices = [];
  const hook = await hookFixture('../../src/hooks/useDramaShotMedia.js', 'useDramaShotMedia', {
    ...tasks, getAuthRequestSignal: request.getAuthRequestSignal, showGlobalToast: (...args) => notices.push(args),
  });
  const view = hook.render({ projectId, episodeId, ownerId, apply });
  await flush();
  return { notices, run: (id = shotId) => view.run(id, 'frame', async () => source),
    dispose() { hook.unmount(); localStorage.removeItem('miioo:pending_tasks'); } };
}

test('选帧关联完成前不报成功，关联成功只新增候选', async () => {
  const registered = deferred(), reading = deferred();
  const calls = mockFetch([() => Response.json(frame, { status: 202 })]);
  const host = await setup(async task => {
    assert.deepEqual(task.output, { candidateId: imageCandidateId, assetId: imageAssetId });
    reading.resolve();
    return registered.promise;
  });
  try {
    const pending = host.run();
    await reading.promise;
    assert.deepEqual(host.notices, []);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, '/api/v1/drama-shots/' + shotId + '/frames');
    const body = JSON.parse(calls[0].options.body);
    assert.deepEqual(body, { ...source, requestId: body.requestId });
    registered.resolve({ id: imageCandidateId, is_finalized: false });
    assert.deepEqual((await pending).view, { id: imageCandidateId, is_finalized: false });
    assert.deepEqual(host.notices, [['选帧图片已添加到镜头候选', 'success']]);
  } finally { host.dispose(); }
});

test('候选保存失败返回失败信号，不报成功', async () => {
  mockFetch([() => Response.json({ ...frame, state: 'failed', candidateId: null, errorCode: 'FRAME_FAILED' }, { status: 202 })]);
  const host = await setup(async task => {
    assert.equal(task.state, 'failed');
    assert.equal(task.output, null);
  });
  try {
    assert.equal(await host.run(), null);
    assert.equal(host.notices.length, 1);
    assert.equal(host.notices[0][1], 'error');
  } finally { host.dispose(); }
});

test('缺少分镜归属时不提交候选', async () => {
  const calls = mockFetch([]);
  const host = await setup(() => { assert.fail('无分镜归属不能刷新候选'); });
  try {
    assert.equal(await host.run(''), null);
    assert.deepEqual(calls, []);
    assert.equal(host.notices[0][1], 'error');
  } finally { host.dispose(); }
});
