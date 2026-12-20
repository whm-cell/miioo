import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createTestViteServer } from './lib/create-test-vite-server.mjs';
import { offlineSession } from './lib/mio-offline-session.mjs';
import { writeDramaPrompt } from '../src/utils/DramaSubjectMentions.js';

const server = await createTestViteServer({
  server: { middlewareMode: true, hmr: false, ws: false, watch: null },
  optimizeDeps: { noDiscovery: true, include: [] }, appType: 'custom',
});
after(() => server.close());
const { setAuthSession } = await server.ssrLoadModule('/src/api/request.js');
const { submitStoryboardGeneration, readStoryboardGenerationTask, projectStoryboardTask, recoverStoryboardGeneration,
  readStoryboardAnalysis, submitStoryboardRework } =
  await server.ssrLoadModule('/src/api/StoryboardGenerationV1.js');
const { apiReadStoryboardPage, apiReadStoryboardResult, apiUpdateStoryboardCreationForm } =
  await server.ssrLoadModule('/src/api/storyboard.js');

const expected = { projectId: 'p', episodeId: 'e', requestId: 'r', taskId: 't' };
const receipt = { modelRef: 'ref', id: 't', projectId: 'p', itemId: 'e', requestId: 'r', state: 'pending', action: 'storyboard_generate' };

const version = { id: 'set', revision: 7, projectId: 'p', episodeId: 'e' };
const row = { id: 's', setId: 'set', projectId: 'p', episodeId: 'e', revision: 1, durationSeconds: 5,
  imagePrompt: '生成画面', videoPrompt: '生成运镜' };

function setup(t, reply, shots = []) {
  const calls = [], saved = [];
  offlineSession(t, setAuthSession, async (url, options) => {
    const body = options.body && JSON.parse(options.body);
    calls.push({ url, body });
    if (url.startsWith('/api/v1/providers/')) return Response.json({
      items: [{ modelRef: 'ref', modelId: 'm', category: 'chat', enabled: true, runnable: true }],
      defaults: [{ usage: 'chat', effective: true, modelRef: 'ref' }],
    });
    if (url.endsWith('/storyboard')) return Response.json({ set: version, shots });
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

test('R2 历史详情仅转换精确唯一 @全名，不猜别名、前缀、同名或一致性标题', () => {
  const subjects = [{ id: 'a', name: '林青山' }, { id: 'b', name: '小桃' }, { id: 'c', name: '小桃' },
    { id: 'd', name: 'A.B' }];
  const raw = '远处青山连绵，@[a]，@青山 @林青山庄 @小桃 @A0B user@A.B\n角色一致性：青山，蓝衣';
  assert.equal(writeDramaPrompt(raw, subjects), raw);
  assert.equal(writeDramaPrompt('@林青山，@A.B。', subjects), '@[a]，@[d]。');
});

test('R4/R5 展示值不同也不推断编辑，主动输入相同文本和空串可保存并恢复编辑标志', async t => {
  const current = { ...row, creationForm: { videoFramePrompt: '独立帧词' } };
  const h = setup(t, body => {
    current.creationForm = body.creationForm;
    current.revision++;
    return Response.json(current);
  }, [current]);
  const read = async () => (await apiReadStoryboardPage('p', 'e', 1)).rows[0].gen_params.creation_form;
  const initial = await read();
  assert.equal(initial.image.prompt_user_edited, false);
  assert.equal(initial.video.prompt_user_edited, false);
  assert.equal(initial.video.frame_prompt_user_edited, true);
  await apiUpdateStoryboardCreationForm('p', 's', {
    image: { prompt: '不同展示值' }, video: { prompt: '展示运镜', prompt_user_edited: false, frame_prompt: '临时展示值' },
  });
  assert.ok(!Object.hasOwn(current.creationForm, 'imagePromptOverride'));
  assert.ok(!Object.hasOwn(current.creationForm, 'videoPromptOverride'));
  assert.equal(current.creationForm.videoFramePrompt, '独立帧词');
  await apiUpdateStoryboardCreationForm('p', 's', {
    image: { prompt: row.imagePrompt, prompt_user_edited: true },
    video: { prompt: '', prompt_user_edited: true, frame_prompt: '', frame_prompt_user_edited: true },
  });
  assert.equal(current.creationForm.imagePromptOverride, row.imagePrompt);
  assert.equal(current.creationForm.videoPromptOverride, '');
  assert.equal(current.creationForm.videoFramePrompt, '');
  const restored = await read();
  assert.equal(restored.image.prompt, row.imagePrompt);
  assert.equal(restored.video.prompt, '');
  assert.equal(restored.image.prompt_user_edited, true);
  assert.equal(restored.video.prompt_user_edited, true);
  assert.equal(restored.video.frame_prompt, '');
  assert.equal(restored.video.frame_prompt_user_edited, true);
  current.creationForm.videoFramePrompt = null;
  assert.equal((await read()).video.frame_prompt_user_edited, false);
  const writes = h.calls.filter(c => c.url === '/api/v1/drama-shots/s');
  assert.equal(writes.length, 2);
  assert.ok(writes.every(({ body }) => !('imagePrompt' in body || 'videoPrompt' in body)));
});

test('R6 分析恢复使用整版，加载条数小于确认数仍逐一核验，空页也按版本身份判断', async t => {
  const shots = Array.from({ length: 20 }, (_, i) => ({ ...row, id: 's' + (i + 1) }));
  shots.splice(14, 0, shots.splice(7, 1)[0]);
  const h = setup(t, () => assert.fail('只允许读取分镜'), shots);
  const page = await apiReadStoryboardPage('p', 'e', 10);
  assert.equal(page.rows.length, 10);
  assert.equal(page.shots.length, 20);
  const op = { projectId: 'p', episodeId: 'e', setId: 'set', baseSetRevision: 7, modelRef: 'ref',
    instruction: '改写', targetShotIds: ['s8', 's20'], loadedCount: 1 };
  const task = { settledRevision: 7, output: { mode: 'analyze', needsClarification: false,
    targets: op.targetShotIds.map(shotId => ({ shotId, fields: ['description'] })) } };
  const result = await readStoryboardAnalysis(op, task, page);
  assert.deepEqual(result.targets.map(item => item.number), [15, 20]);
  await assert.rejects(readStoryboardAnalysis(op, task, { ...page, set: { ...version, revision: 8 } }), /版本/);
  assert.equal(h.calls.length, 1);
  const identity = { projectId: 'p', itemId: 'e', resultSetId: 'set' };
  assert.deepEqual((await apiReadStoryboardResult(identity, 0)).rows, []);
  await assert.rejects(apiReadStoryboardResult({ ...identity, resultSetId: 'other' }, 0), /版本/);
});

test('R7 适配器 8001 码点在请求前拒绝，8000 码点原文提交', async t => {
  const h = setup(t, body => Response.json({ ...receipt, requestId: body.requestId, action: 'storyboard_rework', baseRevision: 7 }), [row]);
  const submit = instruction => submitStoryboardRework('p', { episodeId: 'e', ownerId: t.name, instruction,
    targetShotIds: ['s'], saved: { visible: [{ ...row, backendId: 's' }], revision: 7 }, persist: h.persist, isCurrent: () => true });
  const legal = '光'.repeat(7999) + '🎬';
  await assert.rejects(submit('光' + legal), /8000/);
  assert.deepEqual(h.calls, []);
  await submit(legal);
  assert.equal(h.calls.at(-1).body.instruction, legal);
});
