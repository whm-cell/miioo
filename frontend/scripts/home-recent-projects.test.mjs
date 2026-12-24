import { waitPendingProjectWrites } from '../src/api/projectWriteTracker.js';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { homeExampleCards, projectEditedTime, selectHomeCards } from '../src/components/home/HomeRecentProjects.js';
import { projectActivityTime } from '../src/utils/projectAdapter.js';
import { hookFixture } from './lib/workbench-hook-harness.mjs';

test('漫剧和画布按活动时间混排，卡片时间按东八区跨日显示', () => {
  const { cards } = selectHomeCards([
    { id: 'canvas', project_type: 'canvas', updated_at: '2026-12-16T10:00:00Z', lastActivityAt: '2026-12-16T15:00:00Z' },
    { id: 'drama', project_type: 'video', updated_at: '2026-01-01T00:00:00Z', lastActivityAt: '2026-12-16T16:02:03.456Z' },
    { id: 'old', updated_at: '2026-12-16T23:30:00+08:00' },
  ]);
  assert.deepEqual(cards.map(card => card.id), ['drama', 'old', 'canvas']);
  assert.equal(projectEditedTime(cards[0]), '2026-12-17 00:02:03');
  assert.equal(projectEditedTime(cards[1]), '2026-12-16 23:30:00');
});

test('仅活动时间缺失或为 null 时回退到 updated_at', () => {
  const old = { updated_at: '2026-12-16T08:00:00Z' };
  assert.equal(projectEditedTime(old), '2026-12-16 16:00:00');
  assert.equal(projectEditedTime({ ...old, lastActivityAt: null }), '2026-12-16 16:00:00');
  assert.equal(projectEditedTime({ ...old, lastActivityAt: 'invalid' }), null);
  assert.equal(projectEditedTime({}), null);
});

// 和 canvas-projects.test.mjs 一样，在 Node 中执行真实适配器，替换请求和 React 生命周期。
const source = ['api/project.js', 'api/CanvasProjects.js', 'components/home/useHomeRecentProjects.js']
  .map(path => readFileSync(new URL('../src/' + path, import.meta.url), 'utf8')
    .replace(/^import .*;$/gm, '').replace(/^export (default )?/gm, '')
    .replaceAll('import.meta.env.VITE_API_BASE_URL', "''"))
  .join('\n');
const flush = () => new Promise(resolve => setImmediate(resolve));

function mountHome(drama, canvas) {
  const paths = [], states = [];
  let generation = 1, cleanup;
  const useHomeRecentProjects = runInNewContext(source + '\nuseHomeRecentProjects', {
    waitPendingProjectWrites, URL, URLSearchParams,
    useCallback: fn => fn,
    useRef: current => ({ current }),
    useEffect: fn => { cleanup = fn(); },
    useState: initial => [initial, value => states.push(value)],
    getAuthSessionGeneration: () => generation,
    assertAuthSessionGeneration: value => assert.equal(value, generation),
    invalidate() {},
    K: { projectsPrefix: () => 'projects' },
    requestJson: async url => {
      paths.push(url.split('?')[0]);
      const query = new URLSearchParams(url.split('?')[1]);
      const start = Number(query.get('cursor') ?? 0);
      const end = start + Number(query.get('limit'));
      return { items: drama.slice(start, end), nextCursor: end < drama.length ? String(end) : null };
    },
    authFetch: async url => {
      paths.push(url.split('?')[0]);
      return { ok: true, json: async () => ({ items: await canvas }) };
    },
  });
  const recent = useHomeRecentProjects({ active: true, ownerId: 'user' });
  return { recent, paths, states, cleanup, switchAccount: () => generation++ };
}

test('首页只读两个项目列表，透传活动时间和画布封面，不请求 /api/tasks 或资产历史', async () => {
  const drama = { id: 'd', revision: 1, lastActivityAt: '2026-12-15T00:00:00Z' };
  const canvas = { id: 'c', lastActivityAt: '2026-12-16T00:00:00Z', coverUrl: 'https://media.example/c.webp?sign=a%2Bb' };
  const { paths, states } = mountHome([drama], [canvas]);
  await flush();
  assert.deepEqual(paths, ['/api/v1/drama-projects', '/api/v1/canvas-projects']);
  const state = states.at(-1);
  assert.equal(state.error, '');
  assert.equal(state.loading, false);
  assert.equal(state.ownerId, 'user');
  assert.deepEqual(Array.from(state.items, p => p.lastActivityAt), [drama.lastActivityAt, canvas.lastActivityAt]);
  assert.equal(selectHomeCards(state.items).cards[0].cover, canvas.coverUrl);
});

test('列表和最近项目的画布封面加载失败只回退一次，新签名可重新加载', async t => {
  const defaultCover = '/default.png';
  const env = {
    defaultCover, normalizeImageUrl: value => value,
    element: (type, props, ...children) => ({ type, props, children: children.flat() }),
  };
  const list = await hookFixture('../../src/pages/ProjectList.jsx', 'ProjectCard', { ...env, projectActivityTime, formatRelativeTime: () => '' });
  const home = await hookFixture('../../src/components/home/HomeProjectCards.jsx', 'HomeProjectCards', {
    ...env, selectHomeCards, projectEditedTime, homeExampleCards, useHomeCardTilt() {},
    Fragment: 'fragment', Button: 'create', canvasIcon: 'canvas', storyboardIcon: 'storyboard',
    apiGetHomeExamples: async () => ({ canvas: { title: '官方', coverUrl: '/example.png', revision: 1 }, drama: null }),
  });
  t.after(() => { list.unmount(); home.unmount(); });
  const homeImages = project => home.render({ projects: [project] }).children
    .filter(child => child.type === 'button').map(card => card.children[0].props);
  const canvas = { id: 'c', project_type: 'canvas' };
  for (const render of [
    project => list.render({ project }).children[0].children[0].props,
    project => homeImages(project)[0],
  ]) {
    assert.equal(render(canvas).src, defaultCover);
    const expired = render({ ...canvas, cover: 'https://media.example/c?sign=old' });
    const writes = [];
    const image = { getAttribute: () => writes.at(-1) ?? expired.src, set src(value) { writes.push(value); } };
    expired.onError({ currentTarget: image });
    expired.onError({ currentTarget: image });
    assert.deepEqual(writes, [defaultCover]);
    const fresh = 'https://media.example/c?sign=new';
    assert.equal(render({ ...canvas, cover: fresh }).src, fresh);
    assert.equal(render({ id: 'd', project_type: 'video', cover: '/story.png' }).onError, undefined);
  }
  await flush();
  const official = homeImages(canvas)[1];
  assert.equal(official.src, '/example.png');
  assert.equal(official.onError, undefined);
});

test('画布列表异常时报告失败，不展示不完整的最近项目', async () => {
  const { states } = mountHome([{ id: 'd', revision: 1 }], null);
  await flush();
  assert.match(states.at(-1).error, /列表/);
  assert.equal(states.at(-1).items.length, 0);
});

test('离页或切换账号后丢弃迟到的画布响应', async () => {
  for (const action of ['cleanup', 'switchAccount']) {
    const pending = Promise.withResolvers();
    const home = mountHome([], pending.promise);
    await flush();
    assert.equal(home.paths.at(-1), '/api/v1/canvas-projects');
    home[action]();
    pending.resolve([{ id: 'late' }]);
    await flush();
    assert.deepEqual(home.states.map(state => state.loading), [true]);
  }
});

test('领用后刷新只遍历一次漫剧游标，保留原卡片直到得到两个完整列表', async () => {
  const dramas = Array.from({ length: 201 }, (_, i) => ({ id: 'd' + i, revision: 1 }));
  const { recent, paths, states } = mountHome(dramas, []);
  await flush();
  assert.equal(states.at(-1).items.length, 201);
  dramas.push({ id: 'new', revision: 1 });
  const refreshed = await recent.refreshAfterClaim();
  assert.equal(refreshed.length, 202);
  assert.equal(states.at(-1).items.at(-1).id, 'new');
  assert.deepEqual(states.map(state => state.loading), [true, false, false]);
  const read = [...Array(3).fill('/api/v1/drama-projects'), '/api/v1/canvas-projects'];
  assert.deepEqual(paths, [...read, ...read]);
});
