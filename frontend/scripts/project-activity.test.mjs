import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createStore } from 'zustand/vanilla';
import { hookFixture, flush } from './lib/workbench-hook-harness.mjs';
import { formatRelativeTime } from '../src/utils/formatTime.js';
import * as adapter from '../src/utils/projectAdapter.js';
import { createLatestPersistenceQueue } from '../src/utils/referenceMediaPersistence.js';
import {
  assertAuthSessionGeneration,
  getAuthSessionGeneration,
  requestJson,
  setAuthSession,
} from '../src/api/request.js';
import { trackProjectWrite, waitPendingProjectWrites } from '../src/api/projectWriteTracker.js';
import { runProjectWrite as journal } from '../src/api/projectWriteJournal.js';
import { createProjectSaveQueue } from '../src/utils/ProjectSaveQueue.js';
import { K, MEDIUM } from '../src/utils/cacheKeys.js';
import { offlineSession } from './lib/mio-offline-session.mjs';

const read = (path) => readFileSync(new URL('../src/' + path, import.meta.url), 'utf8');
const evaluate = (code, env) => new Function(...Object.keys(env), code)(...Object.values(env));
const element = (type, props, ...children) => ({ type, props, children: children.flat() });
const walk = (node) => (node?.children ? [node, ...node.children.flatMap(walk)] : []);
const projectList = (symbol) =>
  hookFixture('../../src/pages/ProjectList.jsx', symbol, {
    element,
    ...adapter,
    formatRelativeTime,
    normalizeImageUrl: (url) => url,
    defaultCover: '/cover',
    RemoteReadStatus: 'status',
    AssetFolderGrid: 'grid',
    TextButton: 'button',
  });

function api(path, names, env) {
  const code = read('api/' + path + '.js')
    .replace(/^import .*;$/gm, '')
    .replace(/^export /gm, '')
    .replaceAll('import.meta.env.VITE_API_BASE_URL', "''");
  return evaluate(code + '\nreturn {' + names + '}', {
    trackProjectWrite,
    getAuthSessionGeneration,
    assertAuthSessionGeneration,
    K,
    MEDIUM,
    invalidate() {},
    readStoryboardGenerationTask() {},
    isBackendStoryboardId: Boolean,
    ...env,
  });
}

const old = '2020-01-01T00:00:00.000Z';
const later = '2026-01-01T08:00:00.002+08:00';
const earlier = '2026-01-01T00:00:00.001Z';
const projects = [
  { id: 'new', name: '项目甲', createdAt: earlier, updatedAt: earlier, lastActivityAt: null },
  { id: 'bad', name: '项目乙', createdAt: later, updatedAt: later, lastActivityAt: 'invalid' },
  { id: 'old', name: '项目丙', createdAt: old, updatedAt: old, lastActivityAt: later },
  { id: 'tie', name: '另一个', createdAt: old, updatedAt: earlier },
].map((project) => ({ ...project, revision: 1 }));

for (const kind of ['drama', 'canvas'])
  for (const status of ['active', 'archived']) {
    test(kind + ' ' + status + ' 取齐分页后按实际毫秒稳定排序，卡片与搜索共用活动时间', async () => {
      const requests = [];
      const page = (url) => {
        const params = new URL(url, 'https://test.invalid').searchParams;
        assert.equal(params.get('status'), status);
        const cursor = params.get('cursor');
        requests.push(cursor);
        const group = cursor ? projects.slice(2) : projects.slice(0, 2);
        return {
          items: group.map((p) => ({ ...p, archivedAt: status === 'archived' ? old : null })),
          nextCursor: cursor ? null : 'second',
        };
      };
      const env = {
        getAuthSessionGeneration: () => 1,
        assertAuthSessionGeneration() {},
        requestJson: page,
        authFetch: (url) => Response.json(page(url)),
      };
      const items =
        kind === 'canvas'
          ? await api('CanvasProjects', 'apiListCanvasProjects', env).apiListCanvasProjects({ status })
          : await api('project', 'apiGetProjects', env).apiGetProjects({ status });
      assert.deepEqual(requests, [null, 'second']);
      assert.deepEqual(
        items.map((item) => item.id),
        projects.map((item) => item.id),
      );
      const input = Object.freeze(status === 'active' ? adapter.normalizeProjectList(items) : items);
      const list = await projectList('ProjectList');
      const render = () => walk(list.render({ projects: input, status }));
      const cards = (nodes) => nodes.filter((node) => node.props?.project);
      const nodes = render();
      const rows = cards(nodes);
      assert.deepEqual(
        rows.map((row) => row.props.project.id),
        ['old', 'new', 'tie', 'bad'],
      );
      const grid = nodes.find((node) => node.type === 'grid');
      assert.equal(grid.children.filter(Boolean).length, status === 'active' ? 5 : 4);
      const card = await projectList('ProjectCard');
      for (const [i, value] of [later, earlier, earlier, null].entries()) {
        const spans = walk(card.render(rows[i].props)).filter((node) => node.type === 'span');
        assert.equal(spans.at(-1).children[0], formatRelativeTime(value));
      }
      nodes.find((node) => node.type === 'input').props.onChange({ target: { value: '项目' } });
      assert.deepEqual(
        cards(render()).map((row) => row.props.project.id),
        ['old', 'new', 'bad'],
      );
    });
  }

test('画布重命名调用画布接口，保留封面并立即更新列表排序，故事板保留版本及更晚活动', async () => {
  const env = {
    getAuthSessionGeneration: () => 1,
    getToken: () => true,
    authFetch(url, options) {
      if (!options.method)
        return Response.json({
          items: [projects[0], { ...projects[2], lastActivityAt: old, coverUrl: 'https://image.test/a' }],
        });
      assert.equal(url, '/api/v1/canvas-projects/old');
      assert.equal(options.method, 'PATCH');
      return Response.json({ id: 'old', name: JSON.parse(options.body).name, updatedAt: later });
    },
  };
  const hook = await hookFixture('../../src/components/canvas/UseCanvasProjects.js', 'useCanvasProjects', {
    ...adapter,
    waitPendingProjectWrites,
    ...env,
    ...api('CanvasProjects', 'apiListCanvasProjects,apiRenameCanvasProject', env),
  });
  const render = () => hook.render({ active: true, isLoggedIn: true });
  render();
  await flush();
  await render().rename('old', '重命名');
  const list = await projectList('ProjectList');
  const first = walk(list.render({ projects: render().items })).find((n) => n.props?.project).props.project;
  assert.deepEqual(
    [first.id, first.name, first.cover, first.lastActivityAt],
    ['old', '重命名', 'https://image.test/a', later],
  );
  const renamed = adapter.projectAfterRename(projects[2], { name: '新故事板', updated_at: earlier, revision: 2 });
  assert.deepEqual(
    [renamed.name, renamed.revision, renamed.updated_at, renamed.lastActivityAt],
    ['新故事板', 2, earlier, later],
  );
  hook.unmount();
});

const ref = (current) => ({ current });
const home = read('pages/Home.jsx');
const board = read('pages/StoryboardPage.jsx');
const slice = (source, start, end) => source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)));
function projectReads(events) {
  return evaluate(
    slice(home, '  const readProjects =', '  useEffect(() => () => { projectListVersion') + 'return {readProjects}',
    {
      waitPendingProjectWrites,
      useCallback: (fn) => fn,
      projectListVersion: ref(0),
      getToken: () => true,
      getAuthSessionGeneration,
      setProjectsLoaded() {},
      setProjectsError() {},
      setProjectListSession() {},
      projectRouteRestore: { consume: () => null },
      ...adapter,
      apiGetProjects: () => {
        events.push('read');
        return [];
      },
      setProjects() {
        events.push('list');
      },
    },
  );
}

test('模块按会话并行跟踪写入，保留结果、拒绝和等待期间追加的请求', async (t) => {
  offlineSession(t, setAuthSession, () => assert.fail('不应联网'));
  const first = Promise.withResolvers();
  const later = Promise.withResolvers();
  const session = getAuthSessionGeneration();
  assert.equal(trackProjectWrite(first.promise), first.promise);
  const events = [];
  const waiting = waitPendingProjectWrites(session).then(() => events.push('done'));
  const failed = trackProjectWrite(Promise.reject(new Error('写入失败')));
  await assert.rejects(failed, /写入失败/);
  trackProjectWrite(later.promise);
  first.resolve('ok');
  assert.equal(await first.promise, 'ok');
  await flush();
  assert.deepEqual(events, []);
  setAuthSession({ userId: 'other', sessionId: 'other' });
  const current = waitPendingProjectWrites(getAuthSessionGeneration()).then(() => events.push('fresh'));
  await flush();
  assert.deepEqual(events, ['fresh']);
  later.resolve();
  await Promise.all([waiting, current]);
  assert.deepEqual(events, ['fresh', 'done']);
});

for (const [pending, label] of ['面板尾写', '分镜文字', '时长'].entries()) {
  test('卸载分镜后立即返回，单独等待' + label, async () => {
    const events = [];
    const api = projectReads(events);
    const jobs = Array.from({ length: 3 }, () => Promise.withResolvers());
    const form = createLatestPersistenceQueue(() => jobs[0].promise);
    const shot = createLatestPersistenceQueue(() => jobs[1].promise);
    void shot.enqueue('text');
    const map = (value) => ref(new Map([['shot', value]]));
    evaluate(
      slice(board, '  useEffect(() => () => {\n    const current = saveSession', 'function fallbackCandidates'),
      {
        useEffect: (effect) => effect()(),
        creationFormSaveTimersRef: map(1),
        clearTimeout() {},
        imageFormStateRef: ref({ shot: {} }),
        videoFormStateRef: ref({ shot: { refSubjects: [] } }),
        enqueueCreationFormSave: () => {
          events.push('form');
          void form.enqueue('image');
        },
        creationFormSaveQueuesRef: map(form),
        storyboardSaveQueuesRef: map(shot),
        durationWritesRef: map(jobs[2].promise),
        saveSession: getAuthSessionGeneration(),
        getAuthSessionGeneration,
        trackProjectWrite,
      },
    );
    const wasProjectListVisible = ref(false);
    const enter = () =>
      evaluate(
        slice(home, '  useEffect(() => {\n    const entering = projectListVisible', '  const archivedProjects ='),
        {
          projectListVisible: true,
          wasProjectListVisible,
          useEffect: (effect) => effect(),
          setArchives() {},
          readProjects: api.readProjects,
        },
      );
    enter();
    enter();
    jobs.forEach((job, index) => {
      if (index !== pending) job.resolve();
    });
    await flush();
    assert.deepEqual(events, ['form']);
    jobs[pending].resolve();
    await flush();
    assert.deepEqual(events, ['form', 'read', 'list']);
  });
}

test('失败不阻塞读取，切号取消旧请求', async (t) => {
  offlineSession(t, setAuthSession, () => assert.fail('不应联网'));
  const events = [];
  const api = projectReads(events);
  trackProjectWrite(Promise.reject(new Error('保存失败')));
  await api.readProjects();
  assert.deepEqual(events, ['read', 'list']);
  const next = Promise.withResolvers();
  trackProjectWrite(next.promise);
  const stale = api.readProjects();
  setAuthSession({ userId: 'new', sessionId: 'new' });
  const fresh = api.readProjects();
  await flush();
  assert.deepEqual(events, ['read', 'list', 'read', 'list']);
  next.resolve();
  assert.equal(await stale, null);
  assert.deepEqual(await fresh, []);
  assert.deepEqual(events, ['read', 'list', 'read', 'list']);
});

const runProjectWrite = (_, input, write) => write({ requestId: 'request' }, () => {});
test('分镜定稿和删除先读候选再提交，立即返回会等到写入完成', async () => {
  for (const action of ['final', 'delete']) {
    const events = [];
    const { readProjects } = projectReads(events);
    const preflight = Promise.withResolvers();
    const gate = Promise.withResolvers();
    const media = { id: 'candidate', mediaType: 'image' };
    const adapter = api('StoryboardV1Adapter', 'finalStoryboardV1,deleteCandidateStoryboardV1', {
      runProjectWrite,
      getAuthSessionGeneration: () => 1,
      assertAuthSessionGeneration() {},
      readShotCandidates: () => preflight.promise,
      requestJson: async (url, options) => {
        events.push(options.method);
        await gate.promise;
        return {
          shotId: 'shot',
          mediaType: 'image',
          revision: 2,
          candidateId: 'candidate',
          id: 'candidate',
          deleted: true,
        };
      },
    });
    const actions = api('storyboard', 'apiFinalizeStoryboardCandidate,apiDeleteStoryboardMediaCandidate', adapter);
    const write =
      action === 'final'
        ? actions.apiFinalizeStoryboardCandidate('p', 'shot', media, true)
        : actions.apiDeleteStoryboardMediaCandidate('p', 'shot', media.id);
    const returning = readProjects();
    await flush();
    assert.deepEqual(events, []);
    preflight.resolve({ revision: 1, items: [media] });
    await flush();
    const method = action === 'final' ? 'PUT' : 'DELETE';
    assert.deepEqual(events, [method]);
    gate.resolve();
    await Promise.all([write, returning]);
    assert.deepEqual(events, [method, 'read', 'list']);
  }
});

test('分集标题失焦开始预读时离开，项目列表排在剧本结构 PATCH 之后', async () => {
  const events = [];
  const { readProjects } = projectReads(events);
  const preflight = Promise.withResolvers();
  const { apiPatchScriptStructure } = api('subject', 'apiPatchScriptStructure', {
    runProjectWrite,
    readScriptWorkspace: () => preflight.promise,
    requestJson(url, options) {
      events.push(options.method);
      return { revision: 2, structure: {} };
    },
  });
  const write = apiPatchScriptStructure('p', {
    operations: [{ type: 'replace_field', target: 'episode_plots', item_id: 'e', field: 'title', value: '新标题' }],
  });
  const returning = readProjects();
  await flush();
  assert.deepEqual(events, []);
  preflight.resolve({ revision: 1 });
  await Promise.all([write, returning]);
  assert.deepEqual(events, ['PATCH', 'read', 'list']);
});

function compositionStore(apiUpdateComposition) {
  return evaluate(
    read('stores/compositionEditorStore.js')
      .replace(/^import[\s\S]*? from ['"][^'"]+['"];\n/gm, '')
      .replace(/^export /gm, '') + '\nreturn useCompositionEditorStore;',
    {
      create: createStore,
      getAuthSessionGeneration,
      assertAuthSessionGeneration,
      getErrorMessage: (error) => error.message,
      apiUpdateComposition,
    },
  );
}

test('切换会话后旧草稿的 1200ms 定时器不写入新会话，新编辑照常保存', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  offlineSession(t, setAuthSession, () => assert.fail('不应联网'));
  const writes = [];
  const store = compositionStore(async (p, id, payload) => {
    writes.push([p, id, payload.name]);
    return { id, revision: 2, name: payload.name };
  });
  store.setState({
    loaded: true,
    projectId: 'p',
    compositionId: 'c',
    segments: [],
    dirty: true,
    dirtyRev: 1,
    name: '旧草稿',
  });
  t.mock.timers.tick(1199);
  setAuthSession({ userId: 'other', sessionId: 'other' });
  t.mock.timers.tick(1);
  await flush();
  assert.deepEqual(writes, []);
  store.setState({ projectId: 'next', compositionId: 'new', dirty: true, dirtyRev: 2, name: '新草稿' });
  t.mock.timers.tick(1200);
  await flush();
  assert.deepEqual(writes, [['next', 'new', '新草稿']]);
});

test('剪辑从侧栏离开会提前提交 1200ms 防抖草稿，等待在途保存且不重复写', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const events = [];
  const { readProjects } = projectReads(events);
  const writes = [Promise.withResolvers(), Promise.withResolvers()];
  let count = 0;
  const store = compositionStore(async (p, id, payload) => {
    events.push(payload.name);
    const revision = ++count;
    await writes[revision - 1].promise;
    return { id, name: payload.name, revision };
  });
  const leave = () =>
    evaluate(
      slice(
        read('pages/CompositionEditorPage.jsx'),
        '  useEffect(() => {\n    if (!initialized || !loadedCompositionId',
        '  useStartupLoading(',
      ),
      {
        useEffect: (effect) => effect()(),
        initialized: true,
        loadedCompositionId: 'c',
        projectId: 'p',
        getAuthSessionGeneration,
        useCompositionEditorStore: store,
        trackProjectWrite,
      },
    );
  store.setState({
    loaded: true,
    projectId: 'p',
    compositionId: 'c',
    segments: [],
    dirty: true,
    dirtyRev: 1,
    name: '草稿一',
  });
  t.mock.timers.tick(1199);
  assert.deepEqual(events, []);
  leave();
  const returning = readProjects();
  await flush();
  assert.deepEqual(events, ['草稿一']);
  t.mock.timers.tick(1200);
  writes[0].resolve();
  await returning;
  assert.deepEqual(events, ['草稿一', 'read', 'list']);
  store.setState({ dirty: true, dirtyRev: 2, name: '草稿二' });
  t.mock.timers.tick(1200);
  await flush();
  leave();
  const next = readProjects();
  await flush();
  assert.deepEqual(events.slice(3), ['草稿二']);
  writes[1].resolve();
  await next;
  t.mock.timers.tick(1200);
  await flush();
  assert.deepEqual(events.slice(3), ['草稿二', 'read', 'list']);
});

test('画布详情改名后立即返回，等原 PATCH 完成再发列表 GET', async () => {
  const gate = Promise.withResolvers();
  const events = [];
  const env = {
    getAuthSessionGeneration: () => 1,
    getToken: () => true,
    authFetch: async (url, options) => {
      if (options.method === 'PATCH') {
        events.push('rename');
        await gate.promise;
        return Response.json({ id: 'p', name: '新名', updatedAt: later });
      }
      events.push('list');
      return Response.json({ items: [{ id: 'p', name: '新名', lastActivityAt: later }] });
    },
  };
  const endpoints = api('CanvasProjects', 'apiRenameCanvasProject,apiListCanvasProjects', env);
  const hook = await hookFixture('../../src/components/canvas/UseCanvasProjects.js', 'useCanvasProjects', {
    ...env,
    ...adapter,
    ...endpoints,
    waitPendingProjectWrites,
    getAuthSessionGeneration,
  });
  const render = (active) => hook.render({ active, context: active ? 'canvas' : 'detail', isLoggedIn: true });
  render(false);
  const renameProject = evaluate(
    slice(read('pages/CanvasPage.jsx'), '  const renameProject = async', '  useEffect(() => () =>') +
      'return renameProject;',
    { project: { id: 'p' }, getAuthSessionGeneration, ...endpoints, setProject() {} },
  );
  const writing = renameProject('新名');
  render(true);
  await flush();
  assert.deepEqual(events, ['rename']);
  gate.resolve();
  await writing;
  await flush();
  assert.deepEqual(events, ['rename', 'list']);
  assert.equal(render(true).items[0].lastActivityAt, later);
  hook.unmount();
});

test('主体面板卸载等待参考图绑定，切号卸载不将旧队列登记到新会话', async () => {
  const leave = (saveSession, wait) =>
    evaluate(
      slice(
        read('pages/SubjectPage.jsx'),
        '  useEffect(() => () => {\n    clearTimeout(saveTimerRef.current);',
        '  const markDraftDirty',
      ),
      {
        useEffect: (effect) => effect()(),
        saveTimerRef: ref(null),
        referencePersistenceRef: ref(wait),
        saveSession,
        getAuthSessionGeneration,
        trackProjectWrite,
      },
    );
  const events = [];
  const gate = Promise.withResolvers();
  const queue = createLatestPersistenceQueue(() => gate.promise);
  void queue.enqueue('bind');
  leave(getAuthSessionGeneration() - 1, () => assert.fail('已切号'));
  leave(getAuthSessionGeneration(), () => queue.wait());
  const returning = projectReads(events).readProjects();
  await flush();
  assert.deepEqual(events, []);
  gate.resolve();
  await returning;
  assert.deepEqual(events, ['read', 'list']);
});

for (const [label, write] of [
  [
    '分集切换前的排序',
    (gate) =>
      api('storyboard', 'apiReorderStoryboards', {
        reorderStoryboardV1: () => gate,
      }).apiReorderStoryboards('p', ['b', 'a'], 'e'),
  ],
  [
    '主体候选上传',
    (gate) =>
      api('subject', 'apiUploadSubjectCandidateImage', {
        uploadSubjectMedia: () => gate,
      }).apiUploadSubjectCandidateImage('p', 's', {}),
  ],
  [
    '主体候选定稿',
    (gate) =>
      api('subject', 'apiSetPrimarySubjectImage', {
        writeSubjectMedia: () => gate,
      }).apiSetPrimarySubjectImage('p', 's', 'c'),
  ],
  [
    '剪辑草稿复制',
    (gate) =>
      api('compositions', 'apiCopyComposition', {
        copyCompositionV1: () => gate,
      }).apiCopyComposition('p', 'c', '副本'),
  ],
  [
    '画布文档保存',
    (gate) =>
      api('canvas', 'apiUpdateCanvasDocument', {
        authFetch: async () => {
          await gate;
          return Response.json({ id: 'c', projectId: 'p', revision: 2 });
        },
      }).apiUpdateCanvasDocument('c', { baseRevision: 1, title: '新名称' }),
  ],
]) {
  test(label + '在 API 层登记，无组件传参也能等待回执', async () => {
    const gate = Promise.withResolvers();
    const events = [];
    const writing = write(gate.promise);
    const returning = projectReads(events).readProjects();
    await flush();
    assert.deepEqual(events, []);
    gate.resolve({ id: 'ok' });
    await Promise.all([writing, returning]);
    assert.deepEqual(events, ['read', 'list']);
  });
}

test('项目设置入队即登记，版本预读和排队的第二次保存都结束后才读列表', async () => {
  const events = [];
  const preflight = Promise.withResolvers();
  const last = Promise.withResolvers();
  const { apiSaveProjectSettings } = api('project', 'apiSaveProjectSettings', {
    assertAuthSessionGeneration,
    setCache() {},
    requestJson: async (url, options) => {
      if (!options?.method) return preflight.promise;
      const { baseRevision, name } = options.body;
      events.push([options.method, name, baseRevision]);
      if (baseRevision === 2) await last.promise;
      return { id: 'p', revision: baseRevision + 1, name };
    },
  });
  const queue = createProjectSaveQueue();
  const a = apiSaveProjectSettings(queue, 'p', { name: 'A' });
  const b = apiSaveProjectSettings(queue, 'p', { name: 'B' });
  const returning = projectReads(events).readProjects();
  await flush();
  assert.deepEqual(events, []);
  preflight.resolve({ id: 'p', revision: 1 });
  await flush();
  assert.deepEqual(events, [
    ['PATCH', 'A', 1],
    ['PATCH', 'B', 2],
  ]);
  last.resolve();
  await Promise.all([a, b, returning]);
  assert.deepEqual(events.slice(2), ['read', 'list']);
});

test('已有剧本先预读再重开，首页最近项目等保存后才发两种列表请求', async () => {
  const events = [];
  const preflight = Promise.withResolvers();
  const reopen = Promise.withResolvers();
  const { apiReopenPublishedScript } = api('subject', 'apiReopenPublishedScript', {
    readScriptWorkspace: () => preflight.promise,
    writeScriptOperation(projectId, path, fields, options) {
      events.push([projectId, path, options.baseRevision]);
      return reopen.promise;
    },
  });
  const writing = apiReopenPublishedScript('p');
  const recent = await hookFixture('../../src/components/home/useHomeRecentProjects.js', 'useHomeRecentProjects', {
    getAuthSessionGeneration,
    waitPendingProjectWrites,
    K,
    invalidate() {},
    apiGetProjects: async () => {
      events.push('drama');
      return [];
    },
    apiListCanvasProjects: async () => {
      events.push('canvas');
      return [];
    },
  });
  const render = () => recent.render({ active: true, ownerId: 'user' });
  render();
  await flush();
  assert.deepEqual(events, []);
  preflight.resolve({ stage: 'published', revision: 3 });
  await flush();
  assert.deepEqual(events, [['p', '/reopen', 3]]);
  reopen.resolve({ script: { project_id: 'p' }, stage: 'dialogue' });
  await writing;
  await flush();
  assert.deepEqual(events.slice(1), ['drama', 'canvas']);
  assert.equal(render().loading, false);
  recent.unmount();
});

test('新建剪辑从查询旧草稿开始等待，覆盖初始化素材和最终写入', async () => {
  const events = [];
  const query = Promise.withResolvers();
  const save = Promise.withResolvers();
  const { prepareOnlineEditing } = api('CompositionDraftCreation', 'prepareOnlineEditing', {
    apiGetCompositions: () => query.promise,
    prepareInitialStoryboardTimeline: async () => ({ timeline: [], skipped: 0 }),
    apiCreateComposition: () => {
      events.push('create');
      return save.promise;
    },
  });
  const writing = prepareOnlineEditing('p', 'e');
  const returning = projectReads(events).readProjects();
  await flush();
  assert.deepEqual(events, []);
  query.resolve([]);
  await flush();
  assert.deepEqual(events, ['create']);
  save.resolve({ id: 'draft' });
  await Promise.all([writing, returning]);
  assert.deepEqual(events, ['create', 'read', 'list']);
});

test('剧本对话和只读 POST 在途时，列表仍可读取', async (t) => {
  const gate = Promise.withResolvers();
  const paths = [];
  offlineSession(t, setAuthSession, async (url, options) => {
    assert.equal(options.method, 'POST');
    paths.push(url.split('/').at(-1));
    await gate.promise;
    return Response.json({});
  });
  const { streamScriptDialogue } = api('ScriptDialogue', 'streamScriptDialogue', {
    requestJson,
    assertAuthSessionGeneration,
    runProjectWrite: journal,
  });
  const { apiChatScriptWorkspaceStream } = api('subject', 'apiChatScriptWorkspaceStream', { streamScriptDialogue });
  const dialogue = assert.rejects(apiChatScriptWorkspaceStream('p', { message: '测试' }), /会话绑定响应异常/);
  const batch = ['media-waveforms', 'shot-candidates-batch'].map((name) =>
    requestJson('/api/v1/drama-projects/p/' + name, { method: 'POST', body: {} }),
  );
  await flush();
  assert.deepEqual(paths.sort(), ['dialogue', 'media-waveforms', 'shot-candidates-batch']);
  const events = [];
  const returning = projectReads(events).readProjects();
  await flush();
  assert.deepEqual(events, ['read', 'list']);
  gate.resolve();
  await Promise.all([returning, dialogue, ...batch]);
});

test('临时分镜候选先登记再定稿，不能在两次写入之间读到项目时间', async () => {
  const events = [];
  const registration = Promise.withResolvers();
  const final = Promise.withResolvers();
  const saved = { id: 'saved', mediaType: 'image', url: '/a' };
  const actions = api('storyboard', 'apiCreateStoryboardMediaCandidate,apiFinalizeStoryboardCandidate', {
    registerStoryboardV1: () => registration.promise,
    finalStoryboardV1: () => {
      events.push('final');
      return final.promise;
    },
  });
  const toggle = evaluate(
    slice(board, '  async function saveCandidateMedia(', '  async function saveExtractedFrame(') +
      slice(board, '  async function handleFinalizeToggle(', '  function openCreationPanel(') +
      'return handleFinalizeToggle;',
    {
      projectId: 'p',
      ...actions,
      finalizationPendingRef: ref(new Set()),
      mediaRequestVersionRef: ref(new Map()),
      isBackendStoryboardId: (id) => id === saved.id,
      isGenerating: false,
      homeIsGenerating: false,
      candidateMediaMap: {},
      finalizedMediaMap: {},
      setShots() {},
      setCandidateMediaMap() {},
      setTimelinePreviewMedia() {},
      setFinalizedMediaMap() {},
      refreshCandidateForShot() {},
      buildStoryboardCandidatePayload: (media) => ({ payload: media, mediaUrl: media.url }),
      normalizeSavedStoryboardCandidate: (_, result) => result,
      showToast: (message) => assert.fail(message),
    },
  );
  const writing = toggle({ id: 'shot' }, { url: '/a' }, true);
  const returning = projectReads(events).readProjects();
  await flush();
  assert.deepEqual(events, []);
  registration.resolve(saved);
  await flush();
  assert.deepEqual(events, ['final']);
  final.resolve(saved);
  await Promise.all([writing, returning]);
  assert.deepEqual(events, ['final', 'read', 'list']);
});

for (const mode of ['留在原分集', '离开项目', '切换分集']) {
  test('新建剪辑回执只在原工作区打开草稿 · ' + mode, async () => {
    const events = [];
    const create = Promise.withResolvers();
    const drafts = api('CompositionDraftCreation', 'createStoryboardDraft', {
      prepareInitialStoryboardTimeline: async () => ({ timeline: [], skipped: 0 }),
      apiCreateComposition: () => create.promise,
    });
    const workspace = await hookFixture('../../src/components/edit/EditWorkspace.jsx', 'EditWorkspace', {
      ...drafts,
      element,
      window: Object.assign(new EventTarget(), { location: { search: '' } }),
      getEpisodeId: (episode) => episode.id,
      apiGetCompositions: async () => [],
      apiGetStoryboards: async () => [],
      EditExportProgress: 'export',
      DotsLoading: 'loading',
      EpisodeSelector: 'episodes',
      EditDraftManager: 'drafts',
    });
    const render = (id) =>
      workspace.render({
        projectId: 'p',
        episodes: [{ id }],
        onOpenEditor: (draft, episode) => events.push([draft, episode.id]),
        showToast: (message) => assert.fail(message),
      });
    render('first');
    await flush();
    const writing = walk(render('first'))
      .find((node) => node.type === 'drafts')
      .props.onCreate();
    if (mode === '离开项目') workspace.unmount();
    if (mode === '切换分集') render('next');
    const returning = projectReads(events).readProjects();
    await flush();
    assert.deepEqual(events, []);
    create.resolve({ id: 'new' });
    await Promise.all([writing, returning]);
    assert.deepEqual(events.filter(Array.isArray), mode === '留在原分集' ? [['new', 'first']] : []);
    assert.deepEqual(
      events.filter((value) => typeof value === 'string'),
      ['read', 'list'],
    );
    if (mode !== '离开项目') workspace.unmount();
  });
}

test('指定分集之后新增只提交一次带位置的 PATCH，延迟回读不再重排', async () => {
  const events = [];
  const script = read('pages/ScriptPage.jsx');
  const query = Promise.withResolvers();
  const patch = Promise.withResolvers();
  const items = [{ itemId: 'a' }, { itemId: 'b' }];
  const initial = { revision: 2, episodes: [{ id: 'a' }, { id: 'b' }] };
  let outline = initial;
  const writes = [];
  const endpoints = api('subject', 'apiPatchScriptStructure,normalizeScriptStructure', {
    runProjectWrite,
    readScriptWorkspace: async () => ({ revision: 4, structure: { revision: 2, data: { items } } }),
    requestJson: async (url, options) => {
      writes.push(options.body.operations);
      return patch.promise;
    },
  });
  const add = evaluate(
    slice(script, '  const refreshScriptOutline =', '  const runEpisodeOperation =') +
      slice(script, '  const runStructurePatch =', '  const handleResplitEpisodes =') +
      slice(script, '  const handleAddEpisode =', '  const handleDeleteEpisode =') +
      'return handleAddEpisode;',
    {
      ...endpoints,
      useCallback: (fn) => fn,
      projectId: 'p',
      scriptOutlineData: initial,
      episodeActionLoading: false,
      setEpisodeActionLoading() {},
      setEpisodeActionError() {},
      setScriptOutlineData: (update) => {
        outline = typeof update === 'function' ? update(outline) : update;
      },
      apiGetScriptStructure: () => query.promise,
    },
  );
  const temporary = add('a');
  assert.deepEqual(
    outline.episodes.map((item) => item.id),
    ['a', temporary, 'b'],
  );
  const returning = projectReads(events).readProjects();
  await flush();
  assert.deepEqual(events, []);
  const [operation] = writes[0];
  assert.equal(operation.op, 'add');
  assert.equal(operation.index, 1);
  const updated = { items: [items[0], operation.item, items[1]] };
  patch.resolve({ revision: 5, structure: updated });
  await flush();
  query.resolve({ revision: 3, data: updated });
  await returning;
  await flush();
  assert.equal(writes.length, 1);
  assert.deepEqual(
    outline.episodes.map((item) => item.id),
    ['a', operation.item.itemId, 'b'],
  );
  assert.deepEqual(events, ['read', 'list']);
});

for (const switchSession of [false, true]) {
  test('自动定稿后删除主体候选 · ' + (switchSession ? '切号取消旧写入' : '等删除回执后读取列表'), async (t) => {
    offlineSession(t, setAuthSession, () => assert.fail('不应联网'));
    const events = [];
    const primary = Promise.withResolvers();
    const deletion = Promise.withResolvers();
    const { beginManualPrimary, saveAutomaticPrimary } =
      await import('../src/components/subject/SubjectPrimaryCoordinator.js');
    const projectId = t.name;
    const automatic = saveAutomaticPrimary(projectId, 's', 0, () => primary.promise);
    const { apiDeleteSubjectImage } = api('subject', 'apiDeleteSubjectImage', {
      writeSubjectMedia: (project, subject, suffix, method) => {
        events.push([project, subject, suffix, method]);
        return deletion.promise;
      },
    });
    let mounted = true;
    const remove = evaluate(
      slice(read('pages/SubjectPage.jsx'), '  const handleCandidateDelete = async', '  if (!char) return null;') +
        'return handleCandidateDelete;',
      {
        projectId,
        beginManualPrimary,
        apiDeleteSubjectImage,
        candidateDeleteRef: ref(false),
        isSaveCurrent: () => mounted,
        char: { id: 's' },
        generatedImages: [{ id: 'c' }],
      },
    );
    const writing = remove('c');
    mounted = false;
    if (switchSession) setAuthSession({ userId: 'other', sessionId: 'other' });
    const returning = projectReads(events).readProjects();
    await flush();
    const readEvents = ['read', 'list'];
    assert.deepEqual(events, switchSession ? readEvents : []);
    primary.resolve();
    await automatic;
    await flush();
    const deleted = [projectId, 's', '/candidates/c', 'DELETE'];
    assert.deepEqual(events, switchSession ? readEvents : [deleted]);
    deletion.resolve({});
    await Promise.all([writing, returning]);
    assert.deepEqual(events, switchSession ? readEvents : [deleted, ...readEvents]);
  });
}
