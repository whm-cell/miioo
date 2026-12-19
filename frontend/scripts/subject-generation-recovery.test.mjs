import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const storeSource = readFileSync(new URL('../src/utils/subjectPendingGenerationStore.js', import.meta.url), 'utf8');
function store(saved = []) {
  let data = JSON.stringify(saved);
  return new Function('localStorage', storeSource.replace('export { pendingGenerations };', '').replaceAll('export function ', 'function ') + '\nreturn { pendingGenerations, getSubjectGenerationScope, saved: () => JSON.parse(localStorage.getItem()) };')({
    getItem: () => data, setItem: (_key, value) => { data = value; },
  });
}
test('同主体编号按账号和项目隔离，旧记录保留但不自动恢复', () => {
  const api = store([['subject', { status: 'pending' }]]);
  const a = api.getSubjectGenerationScope('p', 'a');
  a.set('subject', { status: 'pending' });
  assert.equal(a.get('subject').ownerId, 'a');
  assert.equal(api.getSubjectGenerationScope('p', 'b').get('subject'), undefined);
  assert.equal(api.getSubjectGenerationScope('q', 'a').entries().length, 0);
  assert.equal(api.getSubjectGenerationScope('p', null).entries().length, 0);
  assert.equal(api.pendingGenerations.has('subject'), true);
  const restored = store(api.saved());
  assert.equal(restored.getSubjectGenerationScope('p', 'a').get('subject').status, 'pending');
  a.delete('subject');
  assert.equal(api.pendingGenerations.has('subject'), true);
});

import { after } from 'node:test';
import { createTestViteServer } from './lib/create-test-vite-server.mjs';
import { offlineSession } from './lib/mio-offline-session.mjs';

const server = await createTestViteServer({ server: { middlewareMode: true, hmr: false, ws: false, watch: null },
  optimizeDeps: { noDiscovery: true, include: [] }, appType: 'custom' });
after(() => server.close());
const modules = Object.assign({}, ...await Promise.all([
  'api/request.js', 'api/SubjectGeneration.js', 'api/SubjectBatchGeneration.js', 'api/subject.js',
  'api/projectWriteJournal.js', 'utils/taskPersistence.js', 'utils/subjectPendingGenerationStore.js',
  'utils/subjectPendingGenerationAdapter.js', 'utils/imageUrl.js',
  'components/subject/SubjectTaskPolling.js', 'components/subject/SubjectPrimaryCoordinator.js',
].map(path => server.ssrLoadModule('/src/' + path))));
const page = readFileSync(new URL('../src/pages/SubjectPage.jsx', import.meta.url), 'utf8');
const coordination = page.slice(page.indexOf('  function readGenerationRecords'), page.indexOf('  // 日志、待办'));
const taskUrl = '/api/v1/drama-projects/p/tasks/task';
const ready = { id: 'task', state: 'succeeded', projectId: 'p', output: [{ subjectId: 's', candidateIds: ['c'] }] };
const input = { model: 'm', prompt: '提示', resolution: 'auto' };
const recovery = { subjectId: 's', tab: 'char', placeholderId: 'slot', primaryVersion: 0 };

function setup(t, { post, query, leave, failStorage, invalidModel } = {}) {
  const state = { posts: [], calls: 0, images: [], notices: [], loading: {}, writes: [], subjects: [{ id: 's' }] };
  const projectId = 'p', ownerId = t.name;
  offlineSession(t, modules.setAuthSession, async (url, options) => {
    if (url.endsWith('/models?category=image')) return Response.json({ items: invalidModel ? [] : [{ modelRef: 'm', image: { enabled: true, runnable: true,
        parameters: { allowedSizes: ['auto'], allowedAspectRatios: [] } } }] });
    if (url === '/api/v1/drama-subjects/s') return Response.json({ projectId, id: 's', revision: 1, displayPrompt: '提示' });
    if (url.endsWith('/generations')) {
      state.posts.push(JSON.parse(options.body));
      if (leave === '离页') batchScopeRef.current = null;
      if (failStorage) {
        const write = localStorage.setItem;
        localStorage.setItem = (key, value) => {
          if (key === 'miioo:pending_tasks') throw new Error('磁盘已满');
          write(key, value);
        };
      }
      return post ? post(state.posts.length) : Response.json({ projectId, id: 'task', state: 'pending' });
    }
    if (url === taskUrl) {
      state.calls++;
      if (leave === '账号切换') modules.setAuthSession({ userId: 'next', sessionId: 'next' });
      return Response.json(query ? query(state.calls, batchScopeRef) : ready);
    }
    if (url.endsWith('/candidates')) return Response.json({ revision: 1, items: [{ id: 'c', assetId: 'a', taskId: 'task' }] });
    if (url === '/api/v1/assets/resolve') return Response.json({ assets: [{ assetId: 'a', available: true, originalUrl: '/image' }] });
    if (url.endsWith('/primary')) {
      state.writes.push(JSON.parse(options.body));
      return Response.json({ revision: 2, primaryCandidateId: 'c' });
    }
    assert.fail(url);
  });
  const pendingGenerations = modules.getSubjectGenerationScope(projectId, ownerId);
  pendingGenerations.set('s', { ...recovery, status: 'pending' });
  const batchScopeRef = { current: { active: new Set(), tracking: new Map(), uncleared: new Map(), polling: new Set(), session: modules.getAuthSessionGeneration() } };
  const bindings = { ...modules, ownerId, projectId, pendingGenerations, batchScopeRef,
    setBatchLoadingSubjects: loading => { state.loading = loading; },
    setConfirmation: saved => { state.confirmation = saved; },
    setChars: update => { state.subjects = update(state.subjects); }, setScenes: assert.fail, setProps: assert.fail,
    appendBatchGeneratedImage: (...args) => state.images.push(args), showGlobalToast: (...args) => state.notices.push(args),
    sleep: async () => {}, PENDING_GEN_POLL_MS: 3000, PENDING_GEN_STALE_MS: 900000 };
  const actions = new Function(...Object.keys(bindings), coordination +
    ';return { startSingle, restoreGeneration, readGenerationRecords, checkSubjects };')(...Object.values(bindings));
  const task = { ownerId, projectId, episodeId: '', ...recovery, taskId: 'task', type: 'subject-single' };
  return {
    state, task, pendingGenerations, actions,
    records: () => modules.getPendingTasks('p', '').filter(item => item.ownerId === ownerId),
    submit: saved => actions.startSingle('s', () => ({ input, recovery }), saved),
    recover: async () => {
      modules.addPendingTask(projectId, task);
      await actions.restoreGeneration(actions.readGenerationRecords().tasks.get('task'));
    },
  };
}

for (const leave of ['离页', '账号切换']) {
  test('单主体受理后' + leave + '仍保留原归属，迟到结果不写回', async t => {
    const h = setup(t, { leave });
    await h.submit();
    assert.equal(h.records().length, 1);
    assert.equal(h.records()[0].taskId, 'task');
    assert.equal(h.records()[0].projectId, 'p');
    assert.equal(h.pendingGenerations.get('s').status, 'pending');
    assert.deepEqual(h.state.images, []);
    assert.deepEqual(h.state.notices, []);
  });
}
test('编号保存失败仍保留原任务和占位并继续当前页查询', async t => {
  const h = setup(t, { failStorage: true, query: () => ({ ...ready, state: 'unknown', output: [] }) });
  await h.submit();
  assert.equal(h.records()[0].taskId, 'task');
  assert.equal(h.pendingGenerations.get('s').taskId, 'task');
  assert.equal(h.state.calls, 1);
  assert.equal(h.state.notices.filter(([text]) => text.includes('保存或清理失败')).length, 1);
  assert.equal(modules.recoverSubjectSubmission('p', 's').taskId, 'task');
  assert.deepEqual(h.state.loading, {});
});

test('任务查询短暂失败后成功，按候选编号定稿并清理对应记录', async t => {
  const h = setup(t, { query: n => { if (n === 1) throw new Error('网络中断'); return ready; } });
  await h.recover();
  assert.equal(h.state.calls, 2);
  assert.equal(h.state.subjects[0].imageUrl, '/image');
  assert.deepEqual(h.state.writes, [{ candidateId: 'c', baseRevision: 1 }]);
  assert.deepEqual(h.records(), []);
  assert.equal(h.pendingGenerations.get('s'), undefined);
});
for (const mode of ['连续查询失败', '任务终态但无原任务候选']) {
  test(mode + '三次暂停，保留记录并提示，不永久加载', async t => {
    const h = setup(t, { query: () => {
      if (mode === '连续查询失败') throw new Error('断网');
      return { ...ready, output: [{ subjectId: 's', candidateIds: ['absent'] }] };
    } });
    await h.recover();
    assert.equal(h.state.calls, 3);
    assert.equal(h.pendingGenerations.get('s').status, 'pending');
    assert.equal(h.records()[0].taskId, 'task');
    assert.deepEqual(h.state.writes, []);
    assert.equal(h.state.notices.length, 1);
    assert.deepEqual(h.state.loading, {});
  });
}
test('中间结果尚无图片时继续查询，而非提前完成', async t => {
  const h = setup(t, { query: n => n === 1 ? { ...ready, state: 'running', output: [] } : ready });
  await h.recover();
  assert.equal(h.state.calls, 2);
  assert.equal(h.state.images.length, 1);
});
test('请求期间离开页面，迟到结果不写回也不清记录', async t => {
  const h = setup(t, { query: (_n, scope) => { scope.current = null; return ready; } });
  await h.recover();
  assert.equal(h.state.calls, 1);
  assert.deepEqual(h.state.images, []);
  assert.deepEqual(h.state.writes, []);
  assert.equal(h.records()[0].taskId, 'task');
  assert.equal(h.pendingGenerations.get('s').status, 'pending');
});
test('受理前本地校验失败不创建付费确认', async t => {
  const h = setup(t, { invalidModel: true });
  await h.submit();
  assert.equal(h.state.posts.length, 0);
  assert.equal(h.state.confirmation, undefined);
  assert.equal(modules.recoverSubjectSubmission('p', 's'), null);
  assert.equal(h.pendingGenerations.get('s'), undefined);
  assert.match(h.state.notices[0][0], /模型不可用/);
});
test('明确拒单释放占位和原请求', async t => {
  const h = setup(t, { post: () => Response.json({ error: { code: 'RATE_LIMITED' } }, { status: 429 }) });
  await h.submit();
  assert.equal(h.pendingGenerations.get('s'), undefined);
  assert.equal(modules.recoverSubjectSubmission('p', 's'), null);
  assert.equal(h.state.confirmation, undefined);
  assert.equal(h.state.posts.length, 1);
});
for (const status of [408, 429, 503]) {
  test('无编号 ' + status + ' 仅确认后允许沿原请求续办', async t => {
    const h = setup(t, { post: n => n === 1 ? Response.json({}, { status }) : Response.json({ id: 'task', projectId: 'p', state: 'pending' }) });
    await h.submit();
    const saved = modules.recoverSubjectSubmission('p', 's');
    assert.equal(saved.requestId, h.state.confirmation.requestId);
    assert.equal(modules.recoverSubjectSubmission('other', 's'), null);
    await h.submit();
    assert.equal(h.state.posts.length, 1);
    await h.submit(saved);
    assert.deepEqual(h.state.posts, [saved.body, saved.body]);
    assert.equal(h.state.calls, 1);
    assert.equal(modules.recoverSubjectSubmission('p', 's'), null);
  });
}

test('旧版无项目单次日志独立报告，不吞其他主体的有效恢复', async t => {
  const h = setup(t);
  const key = 'mio:project-write:' + encodeURIComponent(t.name) + ':subject-generation:other';
  const legacy = JSON.stringify({ fingerprint: JSON.stringify(input), requestId: 'original',
    body: { requestId: 'original', modelRef: 'ref', baseRevision: 1, parameters: {} } });
  sessionStorage.setItem(key, legacy);
  await h.recover();
  assert.equal(h.state.calls, 1);
  assert.equal(h.state.writes.length, 1);
  assert.deepEqual(h.records(), []);
  assert.throws(() => h.actions.checkSubjects(['other']), /无法核验原生成请求/);
  h.actions.checkSubjects(['s']);
  assert.equal(sessionStorage.getItem(key), legacy);
  assert.equal(h.state.posts.length, 0);
});

test('确证终态后清理落盘失败不形成锁，存储恢复后可补清且不重复定稿', async t => {
  const h = setup(t);
  const write = localStorage.setItem;
  const failures = new Set(['miioo:pending_tasks', 'miioo:pending_subject_gens']);
  localStorage.setItem = (key, value) => {
    if (failures.has(key) && value === '[]') throw new Error('暂不可写');
    write(key, value);
  };
  await h.submit();
  assert.equal(h.records()[0].taskId, 'task');
  assert.equal(h.pendingGenerations.get('s').taskId, 'task');
  h.actions.checkSubjects(['s']);
  assert.equal(h.actions.readGenerationRecords().tasks.size, 0);
  failures.clear();
  h.actions.checkSubjects(['s']);
  assert.deepEqual(h.records(), []);
  assert.equal(h.pendingGenerations.get('s'), undefined);
  assert.equal(h.state.calls, 1);
  assert.equal(h.state.writes.length, 1);
});

test('旧批量无编号但两处主体顺序可核验，仅阻止重叠主体且不续发旧批', async t => {
  const h = setup(t);
  const key = 'mio:project-write:' + encodeURIComponent(t.name) + ':subject-batch:p';
  const old = JSON.stringify({ fingerprint: JSON.stringify({ model: 'm', subject_ids: ['s0'], subjectTab: 'char', only_undrafted: true }),
    requestId: 'old', body: { requestId: 'old', baseRevision: 2, modelRef: 'm', subjectIds: ['s0'], onlyWithoutPrimary: true, parameters: {} } });
  sessionStorage.setItem(key, old);
  assert.throws(() => h.actions.checkSubjects(['s0']), /无法核验原生成请求/);
  h.actions.checkSubjects(['s1']);
  await h.submit();
  assert.equal(h.state.posts.length, 1);
  assert.equal(h.state.writes.length, 1);
  assert.equal(h.actions.readGenerationRecords().unknown.length, 0);
  assert.equal(sessionStorage.getItem(key), old);
});
