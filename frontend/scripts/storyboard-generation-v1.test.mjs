import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createTestViteServer } from './lib/create-test-vite-server.mjs';
import { offlineSession } from './lib/mio-offline-session.mjs';

const server = await createTestViteServer({
  server: { middlewareMode: true, hmr: false, ws: false, watch: null },
  optimizeDeps: { noDiscovery: true, include: [] }, appType: 'custom',
});
after(() => server.close());
const { setAuthSession } = await server.ssrLoadModule('/src/api/request.js');
const { submitStoryboardGeneration, readStoryboardGenerationTask, projectStoryboardTask, recoverStoryboardGeneration } =
  await server.ssrLoadModule('/src/api/StoryboardGenerationV1.js');

const expected = { projectId: 'p', episodeId: 'e', requestId: 'r', taskId: 't' };
const receipt = { modelRef: 'ref', id: 't', projectId: 'p', itemId: 'e', requestId: 'r', state: 'pending', action: 'storyboard_generate' };

function setup(t, reply) {
  const calls = [], saved = [];
  offlineSession(t, setAuthSession, async (url, options) => {
    const body = options.body && JSON.parse(options.body);
    calls.push({ url, body });
    if (url.startsWith('/api/v1/providers/')) return Response.json({
      items: [{ modelRef: 'ref', modelId: 'm', category: 'chat', enabled: true, runnable: true }],
      defaults: [{ usage: 'chat', effective: true, modelRef: 'ref' }],
    });
    if (url.endsWith('/storyboard')) return Response.json({ set: { id: 'set', revision: 7, projectId: 'p', episodeId: 'e' }, shots: [] });
    return reply(body);
  });
  const persist = record => saved.push(record);
  const submit = () => submitStoryboardGeneration('p', { ownerId: t.name, episode_id: 'e', persist, isCurrent: () => true });
  return { calls, saved, submit, persist };
}

test('真实目录、分镜修订和日志交接同一请求号', async t => {
  const h = setup(t, body => Response.json({ ...receipt, requestId: body.requestId }));
  await h.submit();
  assert.deepEqual(h.calls.at(-1), { url: '/api/v1/drama-episodes/e/storyboard/generations',
    body: { requestId: h.saved[0].requestId, modelRef: 'ref', baseSetRevision: 7 } });
  assert.deepEqual(h.saved[1], { ...h.saved[0], taskId: 't' });
  assert.equal(sessionStorage.length, 0);
});

test('项目任务查询严格核对所有身份与状态', async t => {
  const h = setup(t, () => Response.json(receipt));
  await readStoryboardGenerationTask({ ...expected, ownerId: t.name });
  assert.equal(h.calls[0].url, '/api/v1/drama-projects/p/tasks/t');
  assert.equal(projectStoryboardTask({ ...receipt, state: 'conflicted' }, expected).status, 'failed');
  for (const key of ['id', 'projectId', 'action', 'itemId', 'requestId', 'state']) {
    assert.throws(() => projectStoryboardTask({ ...receipt, [key]: 'other' }, expected), /身份/);
  }
});

test('unknown 回执在状态处理前交接编号', async t => {
  const h = setup(t, body => Response.json({ ...receipt, requestId: body.requestId, state: 'unknown' }));
  assert.equal((await h.submit()).status, 'unknown');
  assert.equal(h.saved.at(-1).taskId, 't');
});

test('不能认领另一集的唯一日志，缺失、损坏或换号不重发', async t => {
  const h = setup(t, () => { throw new Error('offline'); });
  await assert.rejects(h.submit(), /offline/);
  const [op] = h.saved;
  for (const changed of [{ episodeId: 'other' }, { requestId: 'another' }, { ownerId: 'other' }, { submissionId: null }]) {
    await assert.rejects(recoverStoryboardGeneration({ ...op, ...changed }, h.persist, () => true, op.requestId));
  }
  const key = sessionStorage.key(0);
  const journal = JSON.parse(sessionStorage.getItem(key));
  journal.body.modelRef = 'changed';
  sessionStorage.setItem(key, JSON.stringify(journal));
  await assert.rejects(recoverStoryboardGeneration(op, h.persist, () => true, op.requestId), /变化/);
  assert.equal(h.calls.filter(c => c.body).length, 1);
});
