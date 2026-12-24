import test from 'node:test';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { flush, hookFixture } from '../../scripts/lib/workbench-hook-harness.mjs';
import { createTestViteServer } from '../../scripts/lib/create-test-vite-server.mjs';
import { projectOverviewShots } from './projectOverviewShots.js';
import { latestEpisodeExports } from './latestEpisodeExports.js';
import { exampleOverviewPages } from './exampleOverviewPages.js';
import { projectOverviewMedia } from './projectOverviewMedia.js';

const episodes = [{ id: 'ep-1', title: '初见' }, { id: 'ep-2', episodeNumber: 3 }];
const media = [
  { id: 'old', type: 'video', url: '/old.mp4' },
  { id: 'new', type: 'video', url: '/new.mp4', posterUrl: '/cover.jpg' },
  { id: 'image', type: 'image', url: '/shot.jpg' },
];
const old = { episodeId: 'ep-1', mediaId: 'old', completedAt: '2026-12-23T09:00:00Z' };
const fresh = { ...old, mediaId: 'new', completedAt: '2026-12-23T10:00:00Z' };
function read(films, episode = 'ep-1') {
  const data = { episodes, films, shots: [{ id: 'shot', episodeId: 'ep-1', imageId: 'image' }] };
  return exampleOverviewPages({ revision: 7, data, media }, episode);
}

test('相同发布版本再次进入时使用新成片，详情播放器获得公开地址和海报', () => {
  assert.equal(read([old]).exports.items[0].url, '/old.mp4');
  const video = projectOverviewMedia(read([fresh]).exports.items[0], 'exports');
  assert.equal(video.url, '/new.mp4');
  assert.equal(video.type, 'video');
  assert.equal(video.poster_url, '/cover.jpg');
  assert.equal(video.resource, null);
});

test('按公开分集排序和去重，切换分镜不改变成片', () => {
  const films = [{ ...old, episodeId: 'ep-2' }, fresh, old];
  const rows = read(films).exports.items;
  assert.deepEqual(rows.map(row => [row.name, row.url]), [['第1集 初见', '/new.mp4'], ['第3集', '/old.mp4']]);
  assert.deepEqual(read(films, 'ep-2').exports.items, rows);
  assert.equal(read([old, fresh]).exports.items[0].url, '/new.mp4');
});

test('旧响应或错误引用不影响分镜，也不直接采用未关联的视频地址', () => {
  for (const films of [undefined, [], [null, { ...old, episodeId: 'unknown' }, { ...old, mediaId: 'image' },
    { ...old, completedAt: 'invalid' }, { ...old, mediaId: 'missing', url: '/ignored.mp4' }]]) {
    const pages = read(films);
    assert.deepEqual(pages.exports.items, []);
    assert.equal(pages.storyboards.items[0].finalized_media.url, '/shot.jpg');
  }
});

test('公开分集之间缺一条成片或媒体时，按公开顺序保留其余成片和原分镜', () => {
  const data = {
    episodes: [episodes[1], { id: 'broken' }, episodes[0]],
    films: [fresh, null, { ...old, episodeId: 'broken', mediaId: 'gone' },
      { ...old, episodeId: 'ep-2' }, { ...fresh, mediaId: 'blank' }],
    shots: [{ id: 'still', episodeId: 'ep-1', imageId: 'image' }],
  };
  const pages = exampleOverviewPages({ data, media: [...media, { id: 'blank', type: 'video', url: ' ' }] }, 'ep-1');
  assert.deepEqual(pages.exports.items.map(row => [row.episodeId, row.url]), [['ep-2', '/old.mp4'], ['ep-1', '/new.mp4']]);
  assert.equal(pages.storyboards.items[0].finalized_media.url, '/shot.jpg');
});

async function overview() {
  return hookFixture('../../src/components/project/ProjectAssetOverview.jsx', 'ProjectAssetOverview', {
    element: createElement, SubjectImageCard: 'card', FinalVideoDetailModal: 'detail',
    EpisodeTag: 'tag', OverviewEmptyIcon: 'empty', OverviewNavigateButton: 'navigate', Clapperboard: 'icon',
    IntersectionObserver: class { observe() {} disconnect() {} },
    projectOverviewShots, latestEpisodeExports, projectOverviewMedia,
    useProjectOverviewPages: (projectId, episodeId, example) => ({
      pages: example ? exampleOverviewPages(example, episodeId) : {
        storyboards: { items: [], initialized: true },
        exports: { items: [{ id: 'mine', name: '个人成片', episodeId: 'ep-2', url: '/mine.mp4' }], initialized: true },
      },
    }),
  });
}

function findElement(node, type, name) {
  if (Array.isArray(node)) return node.map(child => findElement(child, type, name)).find(Boolean);
  if (!node?.props) return;
  if (node.type === type && (!name || node.props.subject.name === name)) return node;
  return findElement(node.props.children, type, name);
}

test('游客点击成片打开真实视频弹窗，换签使用新地址，关闭不进入剪辑页', async t => {
  const view = await overview();
  t.after(() => view.unmount());
  const example = { data: { episodes, films: [fresh], shots: [{ id: 'shot', episodeId: 'ep-1', imageId: 'image' }] }, media };
  const props = { example, episodes, onOpenEditor: () => assert.fail('游客不应进入剪辑页') };
  const render = () => view.render(props);
  const card = findElement(render(), 'card', '第1集 初见');
  assert.equal(card.props.children.props.muted, true);
  card.props.onClick();
  const dialog = findElement(render(), 'detail');
  assert.equal(dialog.props.readOnly, true);
  assert.deepEqual(dialog.props.asset, {
    name: '第1集 初见', videoUrl: '/new.mp4', posterUrl: '/cover.jpg', createdAt: fresh.completedAt,
  });

  const server = await createTestViteServer({ configFile: false, appType: 'custom',
    server: { middlewareMode: true, hmr: false, ws: false, watch: null }, optimizeDeps: { noDiscovery: true, include: [] } });
  t.after(() => server.close());
  const { default: Modal } = await server.ssrLoadModule('/src/components/assets/FinalVideoDetailModal.jsx');
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { innerWidth: 1440, innerHeight: 960 } });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'window', previous);
    else delete globalThis.window;
  });
  const markup = renderToStaticMarkup(createElement(Modal, { ...dialog.props,
    onDownload: assert.fail, onDelete: assert.fail, onSaveToAsset: assert.fail }));
  assert.match(markup, /role="dialog"/);
  assert.match(markup, /<video[^>]+src="\/new.mp4"/);
  assert.doesNotMatch(markup, /<video[^>]*\bmuted\b|下载|删除|保存|存入|编辑|\/shot.jpg/);
  for (const text of ['第1集 初见', fresh.completedAt, '播放进度', '播放视频', '播放音量', '静音', '关闭']) {
    assert.ok(markup.includes(text), text);
  }
  props.example = { ...example, media: media.map(file => ({ ...file, url: file.url + '?renewed' })) };
  const renewed = findElement(render(), 'detail');
  assert.equal(renewed.props.asset.videoUrl, '/new.mp4?renewed');
  renewed.props.onClose();
  assert.equal(findElement(render(), 'detail'), undefined);
  findElement(render(), 'card', '第1集 初见').props.onClick();
  props.example = { ...example, media: [] };
  assert.equal(findElement(render(), 'detail'), undefined);
});

test('个人项目成片仍打开原分集剪辑页', async t => {
  const view = await overview();
  t.after(() => view.unmount());
  const calls = [];
  const props = { projectId: 'mine', episodes, onOpenEditor: (...args) => calls.push(args) };
  findElement(view.render(props), 'card', '个人成片').props.onClick();
  assert.deepEqual(calls, [[1, episodes[1]]]);
  assert.equal(findElement(view.render(props), 'detail'), undefined);
});

test('游客预览入口跳过缺失媒体，视频错误在 30 秒内只换签一次，换签失败保留现有预览', async () => {
  const source = readFileSync(new URL('../components/home/GuestExample.jsx', import.meta.url), 'utf8');
  const begin = source.indexOf('  const claiming =');
  const end = source.indexOf('  const status =', begin);
  const refresh = source.slice(source.indexOf('  const refresh ='), source.indexOf('  const block ='));
  const capture = source.match(/onErrorCapture=\{(e => \{[\s\S]*?\})\} onPasteCapture/)[1];
  assert.ok(begin > 0 && end > begin);
  const requests = [];
  let snapshot = null, retry = 0, time = 100000, error = '';
  const deps = {
    listSlot: null, slot: 'drama', ownerId: null, base: '/api/v1/home-examples',
    useEffect: run => run(), useEffectEvent: fn => fn, getAuthSessionGeneration: () => 1,
    startTransition: fn => fn(), setSnapshot: next => { snapshot = next; },
    setError: next => { error = next; }, refreshed: { current: 0 },
    Date: { now: () => time }, reload: update => { retry = update(retry); },
    fetch: async (url, options) => {
      requests.push([url, options.cache, options.credentials]);
      if (requests.length === 3) throw Error('offline');
      const signed = { ...media[1], url: '/film?signature=' + requests.length };
      return { ok: true, json: async () => ({
        revision: 7, slot: 'drama', data: { films: [fresh], episodes }, media: [null, signed],
      }) };
    },
  };
  const load = new Function(...Object.keys(deps), 'snapshot', 'retry',
    source.slice(begin, end) + refresh + 'return ' + capture);
  const initial = load(...Object.values(deps), snapshot, retry);
  await flush();
  assert.deepEqual(requests, [['/api/v1/home-examples/drama/preview', 'no-store', 'omit']]);
  assert.equal(snapshot.media.length, 1);
  assert.equal(exampleOverviewPages(snapshot, 'ep-1').exports.items[0].url, '/film?signature=1');
  const event = { target: { tagName: 'VIDEO' } };
  initial(event);
  initial(event);
  assert.equal(retry, 1);
  const renewed = load(...Object.values(deps), snapshot, retry);
  await flush();
  assert.equal(exampleOverviewPages(snapshot, 'ep-1').exports.items[0].url, '/film?signature=2');
  time += 30000;
  renewed(event);
  assert.equal(retry, 2);
  const previous = snapshot;
  load(...Object.values(deps), snapshot, retry);
  await flush();
  assert.equal(error, '');
  assert.equal(snapshot, previous);
});
