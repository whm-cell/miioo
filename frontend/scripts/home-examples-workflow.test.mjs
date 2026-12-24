import { waitPendingProjectWrites } from '../src/api/projectWriteTracker.js';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { transformWithOxc } from 'vite';
import { hookFixture, flush } from './lib/workbench-hook-harness.mjs';
import { offlineSession } from './lib/mio-offline-session.mjs';
import * as request from '../src/api/request.js';
import * as api from '../src/api/homeExamples.js';
import * as model from '../src/components/home/HomeRecentProjects.js';
import { normalizeProjectList } from '../src/utils/projectAdapter.js';
import { invalidate } from '../src/utils/cache.js';
import { K } from '../src/utils/cacheKeys.js';

const source = path => readFile(new URL('../src/' + path, import.meta.url), 'utf8');
function evaluate(code, environment) {
  return new Function(...Object.keys(environment), code)(...Object.values(environment));
}

// Run the real project adapters without Vite asset imports. Only the HTTP boundary supplies responses.
const adapters = {};
for (const [path, names] of [
  ['api/project.js', 'apiGetProjects'],
  ['api/CanvasProjects.js', 'apiListCanvasProjects, apiGetCanvasProjectEntry'],
]) {
  const code = (await source(path)).replace(/^import .*;$/gm, '').replace(/^export /gm, '')
    .replaceAll('import.meta.env.VITE_API_BASE_URL', "''");
  Object.assign(adapters, evaluate(code + '\nreturn {' + names + '}', request));
}
const home = await source('pages/Home.jsx');
const claimHandler = home.slice(home.indexOf('  const exampleSession ='), home.indexOf('  const handleProjectCreated ='));
const element = (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat() });
const comparisonSource = (await source('components/home/HomeComparisonContent.jsx'))
  .replace(/^import .*;$/gm, '').replace('export default ', '');
const { code } = await transformWithOxc(comparisonSource, 'HomeComparisonContent.jsx', {
  jsx: { runtime: 'classic', pragma: 'element' },
});
const comparison = evaluate(code + '\nreturn HomeComparisonContent', {
  element, useRef: () => ({}), useLayoutEffect() {},
  HomeProjectCards: 'cards', HomeSloganText: 'slogan', HomeVideoComposer: 'composer',
});

const examples = {
  canvas: { slot: 'canvas', title: '水墨天空', coverUrl: '/sky.webp', revision: 1 },
  drama: { slot: 'drama', title: '山海', coverUrl: null, revision: 2 },
};
const ready = slot => Response.json({ status: 'ready', slot, projectId: 'copy-' + slot, reused: true });
const personal = { id: 'my-project', project_type: 'video', name: '个人', revision: 1 };
const root = '/api/v1/home-examples';

async function mount(t, { guest = false, publicSlots = examples, claim, list, entry } = {}) {
  const events = [], writes = [], messages = [];
  let claimedSlot;
  offlineSession(t, request.setAuthSession, async (url, options) => {
    const path = url.split('?')[0];
    if (path === root) return typeof publicSlots === 'function' ? publicSlots() : Response.json(publicSlots);
    if (options.method === 'POST') {
      writes.push(path);
      claimedSlot = path.split('/').at(-2);
      return claim();
    }
    if (path === root + '/claims/job') {
      events.push('poll');
      return Response.json({ jobId: 'job', slot: 'drama', status: 'succeeded', projectId: 'copy-drama' });
    }
    if (path === '/api/v1/drama-projects') {
      if (claimedSlot) events.push('dramas');
      return Response.json({ items: claimedSlot === 'drama' ? [{ ...personal, id: 'copy-drama' }] : [] });
    }
    if (path === '/api/v1/canvas-projects') {
      if (claimedSlot) events.push('canvases');
      if (claimedSlot && list) return list.promise;
      return Response.json({ items: claimedSlot === 'canvas'
        ? [{ id: 'copy-canvas', name: '水墨天空', updatedAt: '2026-12-21T00:00:00Z' }] : [] });
    }
    if (path === '/api/v1/canvas-projects/copy-canvas') {
      events.push('entry');
      return entry?.promise ?? Response.json({ id: 'copy-canvas', defaultCanvasId: 'child' });
    }
    assert.fail('未预期的请求 ' + url);
  });
  if (guest) request.clearAuthSession();
  const showToast = message => messages.push(message);
  const env = { ...request, ...adapters, waitPendingProjectWrites, normalizeProjectList, K, invalidate, showGlobalToast: showToast };
  const recent = await hookFixture('../../src/components/home/useHomeRecentProjects.js', 'useHomeRecentProjects', env);
  const canvas = await hookFixture('../../src/components/canvas/UseCanvasProjects.js', 'useCanvasProjects', env);
  const cards = await hookFixture('../../src/components/home/HomeProjectCards.jsx', 'HomeProjectCards', {
    ...env, ...api, ...model, element, Fragment: 'fragment', Button: 'create', useHomeCardTilt() {},
    canvasIcon: 'canvas-icon', storyboardIcon: 'drama-icon', defaultCover: 'default',
    normalizeImageUrl: value => value,
  });
  const unmount = () => { cards.unmount(); recent.unmount(); canvas.unmount(); };
  t.after(unmount);
  const isLoggedIn = !guest;
  const userId = request.getAuthSessionUserId();
  const recentProps = { active: true, ownerId: userId };
  const canvasProjects = canvas.render({ active: false, context: 'home', isLoggedIn,
    onOpen: id => events.push('open:' + id), onLogin: assert.fail });
  const homeRecentProjects = recent.render(recentProps);
  const onClaimExample = evaluate(claimHandler + '\nreturn claimHomeExample', {
    ...request, ...api, normalizeProjectList, canvasProjects, homeRecentProjects, showToast, isLoggedIn,
    currentUser: { id: userId }, setLoginOpen: value => events.push('login:' + value),
    setProjects: items => events.push('projects:' + items.map(item => item.id).join(',')),
    setActiveKey: key => events.push('navigate:' + key),
    loadProjectDetails: id => events.push('details:' + id),
  });
  function render() {
    const page = comparison({ recentProjects: recent.render(recentProps), onClaimExample,
      exampleSession: request.getAuthSessionGeneration(), onOpenProject: project => events.push('recent:' + project.id) });
    const props = page.children.find(child => child.type === 'cards').props;
    return cards.render(props).children.filter(child => child.type === 'button');
  }
  await flush();
  render();
  await flush();
  return { render, events, writes, messages, unmount };
}

test('四槽按个人项目数补齐，空槽保留禁用卡，未登录只拉起登录', async t => {
  const state = await mount(t, { guest: true, publicSlots: { ...examples, drama: null } });
  const [canvas, drama] = state.render();
  assert.equal(canvas.children[0].props.src, '/sky.webp');
  assert.equal(canvas.children[1].children[0].children[0], '水墨天空');
  assert.equal(drama.props.disabled, true);
  await canvas.props.onClick();
  assert.deepEqual(state.events, ['login:true']);
  assert.deepEqual(state.writes, []);
  const cards = model.homeExampleCards(examples);
  for (const count of [0, 1, 2, 3, 4]) {
    const input = Array.from({ length: count }, (_, i) => ({ ...personal, id: String(i) }));
    const visible = model.selectHomeCards(input, cards);
    assert.equal(visible.compact, count > 2);
    assert.equal(visible.cards.length, count > 2 ? 3 : 2);
    assert.deepEqual(visible.cards.filter(c => c.official).map(c => c.slot),
      ['canvas', 'drama'].slice(0, Math.max(0, 2-count)));
  }
});

test('连点画布只领取一次，单卡忙碌，刷新完成后按副本项目查询首张画布', async t => {
  const gate = Promise.withResolvers();
  const state = await mount(t, { claim: () => gate.promise });
  const click = state.render()[0].props.onClick;
  const result = click();
  await click();
  const [canvas, drama] = state.render();
  assert.equal(canvas.props.disabled, true);
  assert.equal(canvas.props['aria-busy'], true);
  assert.equal(drama.props.disabled, false);
  gate.resolve(ready('canvas'));
  await result;
  assert.deepEqual(state.writes, [root + '/canvas/claim']);
  assert.deepEqual(state.events, ['dramas', 'canvases', 'projects:', 'entry', 'open:child']);
  assert.deepEqual(state.messages, []);
  state.render()[0].props.onClick();
  assert.equal(state.events.at(-1), 'recent:copy-canvas');
});

test('漫剧等待任务终态和两个项目列表后切换到项目并读取副本', async t => {
  const state = await mount(t, { claim: () => Response.json({ slot: 'drama', status: 'pending', jobId: 'job' }, {status: 202}) });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const click = state.render()[1].props.onClick();
  await flush();
  assert.deepEqual(state.events, []);
  t.mock.timers.tick(1000);
  await click;
  assert.deepEqual(state.events, ['poll', 'dramas', 'canvases', 'projects:copy-drama', 'navigate:project', 'details:copy-drama']);
  assert.deepEqual(state.writes, [root + '/drama/claim']);
});

test('失败只提示一次，重试由用户点击，复用漫剧直接打开', async t => {
  let failed = false;
  const state = await mount(t, { claim() {
    if (failed) return ready('drama');
    failed = true;
    return Response.json({ error: { code: 'HOME_EXAMPLE_NOT_CONFIGURED' } }, { status: 404 });
  } });
  await state.render()[1].props.onClick();
  assert.equal(state.writes.length, 1);
  assert.equal(state.messages.length, 1);
  assert.equal(state.render()[1].props.disabled, false);
  await state.render()[1].props.onClick();
  assert.equal(state.writes.length, 2);
  assert.deepEqual(state.events.slice(-2), ['navigate:project', 'details:copy-drama']);
});

for (const phase of ['claim', 'list', 'entry']) {
  test('切号后丢弃旧画布的迟到结果 · ' + phase, async t => {
    const gate = Promise.withResolvers();
    const state = await mount(t, {
      claim: () => phase === 'claim' ? gate.promise : ready('canvas'),
      list: phase === 'list' ? gate : undefined, entry: phase === 'entry' ? gate : undefined,
    });
    const click = state.render()[0].props.onClick();
    await flush();
    assert.equal(state.writes.length, 1);
    const previous = [...state.events];
    if (phase === 'list') assert.equal(previous.at(-1), 'canvases');
    if (phase === 'entry') assert.equal(previous.at(-1), 'entry');
    request.setAuthSession({ userId: 'other', sessionId: 'new' });
    gate.resolve(phase === 'claim' ? ready('canvas') : Response.json(phase === 'list'
      ? { items: [] } : { id: 'copy-canvas', defaultCanvasId: 'stale' }));
    await click;
    assert.deepEqual(state.events, previous);
    assert.deepEqual(state.messages, []);
  });
}

test('离页后不再轮询或导航', async t => {
  const state = await mount(t, { claim: () => Response.json({slot:'drama',status:'pending',jobId:'job'},{status:202}) });
  t.mock.timers.enable({ apis:['setTimeout'] });
  const click = state.render()[1].props.onClick();
  await flush();
  state.unmount();
  t.mock.timers.tick(2000);
  await click;
  assert.equal(state.writes.length, 1);
  assert.deepEqual(state.events, []);
  assert.deepEqual(state.messages, []);
});

test('公开读取失败时卡片可重试，只重读公开数据，不发送领用', async t => {
  let reads = 0;
  const state = await mount(t, { guest: true, publicSlots: () => ++reads === 1
    ? Response.json({ error: { code: 'HOME_EXAMPLES_UNAVAILABLE' } }, { status: 503 })
    : Response.json(examples) });
  assert.equal(state.messages.length, 1);
  const retry = state.render()[0];
  assert.equal(retry.props.disabled, false);
  await retry.props.onClick();
  state.render();
  await flush();
  assert.equal(reads, 2);
  assert.equal(state.render()[0].children[0].props.src, '/sky.webp');
  assert.deepEqual(state.events, []);
  assert.deepEqual(state.writes, []);
});

test('副本已创建但最近列表请求失败时保留原卡片，不重复写入', async t => {
  const list = Promise.withResolvers();
  const state = await mount(t, { claim: () => ready('canvas'), list });
  const click = state.render()[0].props.onClick();
  await flush();
  assert.equal(state.render()[1].props.disabled, false);
  list.resolve(Response.json({ error: { code: 'LIST_FAILED' } }, { status: 503 }));
  await click;
  assert.deepEqual(state.events, ['dramas', 'canvases']);
  assert.equal(state.messages.length, 1);
  assert.equal(state.writes.length, 1);
  const restored = state.render()[0];
  assert.equal(restored.props.disabled, false);
  assert.equal(restored.children[0].props.src, '/sky.webp');
});
