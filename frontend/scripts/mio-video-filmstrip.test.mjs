import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { act, createElement, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { createTestViteServer } from './lib/create-test-vite-server.mjs';

const server = await createTestViteServer({ server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom' });
after(() => server.close());
const { useVideoFilmstrip, clearVideoFilmstrips } = await server.ssrLoadModule('/src/components/compositionEditor/UseVideoFilmstrip.js');
const { CompositionVideoSources, useVideoPreview } = await server.ssrLoadModule('/src/components/compositionEditor/UseVideoPreview.js');
const { createCompositionVideoSources, signedCompositionVideo } = await server.ssrLoadModule('/src/api/CompositionPreview.js');
const { default: TimelineBar } = await server.ssrLoadModule('/src/components/compositionEditor/TimelineBar.jsx');
const { useCompositionEditorStore } = await server.ssrLoadModule('/src/stores/compositionEditorStore.js');

function clip(id, options = {}) {
  return { id, assetId: id, src: 'https://media.test/' + id + '.mp4', duration: 5, ...options };
}

// 用 React 实际挂载、更新和卸载 Hook。Node 中手动交付解码和 seek 回执。
function mount(t, sources = null) {
  const videos = [];
  const canvases = [];
  const views = new Map();
  const previous = { window: globalThis.window, document: globalThis.document, IS_REACT_ACT_ENVIRONMENT: globalThis.IS_REACT_ACT_ENVIRONMENT };
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.window = { location: { origin: 'https://editor.test' }, HTMLIFrameElement: class {} };
  globalThis.document = Object.assign(new EventTarget(), {
    defaultView: window,
    createElement(type) {
      if (type === 'canvas') {
        const canvas = {
          draws: [],
          getContext: () => canvas,
          drawImage(video, ...rect) { this.draws.push([video.currentTime, ...rect]); },
          toDataURL(mime, quality) {
            assert.equal(mime, 'image/jpeg');
            assert.equal(quality, 0.7);
            return 'data:image/jpeg;base64,' + this.draws.length;
          },
        };
        canvases.push(canvas);
        return canvas;
      }
      assert.equal(type, 'video');
      const video = {
        duration: 16, videoWidth: 1920, videoHeight: 1080, seeks: [], releases: [],
        get currentTime() { return this.seeks.at(-1) ?? 0; },
        set currentTime(time) { this.seeks.push(time); },
        removeAttribute(name) { this.releases.push('remove:' + name); },
        load() { this.releases.push('load'); },
      };
      videos.push(video);
      return video;
    },
  });
  window.document = document;
  const root = createRoot(Object.assign(new EventTarget(), { nodeType: 1, tagName: 'DIV', ownerDocument: document }));
  function Probe({ item }) {
    views.set(item.id, useVideoFilmstrip(item));
    return null;
  }
  function Preview({ item }) {
    views.set(item.id, useVideoPreview(sources.projectId, item.assetId, item.quality));
    return null;
  }
  const render = (...items) => act(async () => {
    root.render(createElement(StrictMode, null, createElement(CompositionVideoSources.Provider, { value: sources },
      items.map(item => createElement(item.preview ? Preview : Probe, { key: item.id, item })))));
  });
  t.after(async () => {
    await act(async () => root.unmount());
    sources?.dispose();
    Object.assign(globalThis, previous);
  });
  return { videos, canvases, views, render };
}

function assertReleased(video) {
  assert.equal(video.onloadeddata, null);
  assert.equal(video.onseeked, null);
  assert.equal(video.onerror, null);
  assert.deepEqual(video.releases, ['remove:src', 'load']);
}

function complete(video, count = 5) {
  video.onloadeddata();
  assert.equal(video.onloadeddata, null);
  for (let i = 0; i < count; i++) {
    assert.equal(video.seeks.length, i + 1);
    video.onseeked();
  }
  assertReleased(video);
}

test('等待加载 10 秒超时移除监听、释放两个槽，排队片段继续抽帧', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { render, videos, views } = mount(t);
  await render(...['hung1', 'hung2', 'next1', 'next2'].map(id => clip(id)));
  await act(async () => t.mock.timers.tick(9999));
  assert.equal(videos.length, 2);
  await act(async () => t.mock.timers.tick(1));
  assert.equal(videos.length, 4);
  for (const [i, id] of ['hung1', 'hung2'].entries()) {
    assertReleased(videos[i]);
    assert.equal(views.get(id).status, 'failed');
    assert.equal(views.get(id).frames, null);
  }
  await act(async () => videos.slice(2).forEach(video => complete(video)));
  await act(async () => t.mock.timers.tick(10000));
  assert.equal(views.get('next1').status, 'ready');
  assert.equal(views.get('next2').status, 'ready');
  videos.forEach(assertReleased);
});

test('每次 seek 重新计时 5 秒，旧加载及定位定时器不会提前终止，卡住后槽位可复用', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { render, videos, views } = mount(t);
  await render(clip('seek1'), clip('seek2'), clip('queued'));
  await act(async () => t.mock.timers.tick(9000));
  videos.forEach(video => video.onloadeddata());
  await act(async () => t.mock.timers.tick(4999));
  videos[0].onseeked();
  await act(async () => t.mock.timers.tick(1));
  assertReleased(videos[1]);
  assert.equal(views.get('seek2').status, 'failed');
  assert.equal(videos.length, 3);
  await act(async () => t.mock.timers.tick(4998));
  assert.equal(views.get('seek1').status, 'pending');
  await act(async () => t.mock.timers.tick(1));
  assertReleased(videos[0]);
  assert.equal(views.get('seek1').status, 'failed');
  await act(async () => complete(videos[2]));
  assert.equal(views.get('queued').status, 'ready');
});

test('时间轴加载时显示五格封面，无封面保留暗底，不挂载视频', () => {
  const initial = useCompositionEditorStore.getInitialState();
  const before = initial.segments;
  const segment = { id: 'v', type: 'video', track: 'V1', assetId: 'a', sourceUrl: '/source.mp4', duration: 5 };
  try {
    initial.segments = [{ ...segment, posterUrl: '/poster.jpg' }, { ...segment, id: 'v2' }];
    const html = renderToStaticMarkup(createElement(TimelineBar));
    assert.equal(html.match(/<img src="\/poster.jpg"/g)?.length, 5);
    assert.doesNotMatch(html, /<video|source\.mp4/);
    assert.match(html, /bg-\[#262626\]/);
  } finally {
    initial.segments = before;
  }
});

test('严格模式一次抽帧只创建一个视频和画布，按源窗口串行采样并释放', async t => {
  const { render, views, videos, canvases } = mount(t);
  await render(clip('sample', { offset: 2, duration: 4, speed: 2 }));
  assert.equal(views.get('sample').status, 'pending');
  assert.equal(videos.length, 1);
  assert.equal(canvases.length, 1);
  const [video] = videos;
  assert.equal(video.muted, true);
  assert.equal(video.playsInline, true);
  assert.equal(video.preload, 'auto');
  assert.equal(video.crossOrigin, 'anonymous');
  await act(async () => complete(video));
  const samples = [2.8, 4.4, 6, 7.6, 9.2];
  assert.deepEqual(video.seeks, samples);
  assert.deepEqual(canvases[0].draws, samples.map(time => [time, 0, 0, 160, 90]));
  assert.deepEqual(views.get('sample').frames, samples.map((_, i) => 'data:image/jpeg;base64,' + (i + 1)));
  await render();
  assertReleased(video);
});

test('重复片段共享在途抽帧，移除一个订阅不取消，签名变化和量化误差命中缓存', async t => {
  const { render, videos, views } = mount(t);
  const a = clip('first');
  const b = clip('second', { assetId: a.assetId, offset: 0.0001 });
  await render(a, b);
  assert.equal(videos.length, 1);
  await render({ ...b, src: '/renewed.mp4' });
  assert.deepEqual(videos[0].releases, []);
  await act(async () => complete(videos[0]));
  const frames = views.get('second').frames;
  assert.equal(frames.length, 5);
  await render();
  await render(a, b);
  assert.equal(videos.length, 1);
  assert.equal(views.get('first').frames, frames);
  assert.equal(views.get('second').frames, frames);
  await render({ ...a, offset: 1 });
  assert.equal(views.get('first').status, 'pending');
  assert.equal(videos.length, 2);
  videos[1].onloadeddata();
  await render();
  assertReleased(videos[1]);
});

test('排队中的片段可以取消，最多同时占用两个视频，失败和卸载腾出名额', async t => {
  const { render, videos, views } = mount(t);
  const items = ['one', 'two', 'three', 'four', 'five', 'six', 'seven'].map(id => clip(id));
  await render(...items);
  assert.equal(videos.length, 2);
  await render(...items.slice(0, 6));
  await act(async () => videos[0].onerror());
  assert.equal(views.get('one').status, 'failed');
  assertReleased(videos[0]);
  assert.equal(videos.length, 3);
  await render(...items.slice(2, 6));
  assertReleased(videos[1]);
  for (let index = 2; index < 6; index++) {
    assert.equal(videos[index].src, items[index].src);
    assert.ok(videos.filter(video => !video.releases.length).length <= 2);
    await act(async () => complete(videos[index]));
  }
  assert.equal(videos.length, 6);
  videos.forEach(assertReleased);
});

test('受控路径保留同源请求，竖屏越界只定位一次尾帧', async t => {
  const { render, videos, canvases, views } = mount(t);
  await render(clip('end', { src: '/api/assets/item/download', offset: 20 }));
  const [video] = videos;
  assert.equal(video.crossOrigin, undefined);
  Object.assign(video, { videoWidth: 720, videoHeight: 1280 });
  await act(async () => complete(video, 1));
  assert.deepEqual(video.seeks, [15.999]);
  assert.deepEqual(canvases[0].draws, [[15.999, 0, 0, 90, 160]]);
  assert.equal(views.get('end').frames.length, 5);
});

test('绘制或导出失败清理媒体且不缓存，非法调用错误仍抛出', async t => {
  const { render, videos, canvases, views } = mount(t);
  const item = clip('draw');
  for (const [index, method, name] of [[0, 'drawImage', 'InvalidStateError'], [1, 'toDataURL', 'SecurityError']]) {
    await render(item);
    canvases[index][method] = () => { throw new DOMException('media error', name); };
    videos[index].onloadeddata();
    await act(async () => videos[index].onseeked());
    assertReleased(videos[index]);
    assert.equal(views.get('draw').status, 'failed');
    await render();
  }
  await render(item);
  canvases[2].drawImage = () => { throw new TypeError('bad arguments'); };
  videos[2].onloadeddata();
  await act(async () => assert.throws(() => videos[2].onseeked(), TypeError));
  assertReleased(videos[2]);
});

test('LRU 保留最近使用的 48 个窗口，帧数变化独立抽帧', async t => {
  const { render, videos } = mount(t);
  const at = offset => clip('lru', { offset, frameCount: 1 });
  for (let i = 0; i < 48; i++) {
    await render(at(i));
    await act(async () => complete(videos[i], 1));
  }
  await render(at(0));
  assert.equal(videos.length, 48);
  await render(at(48));
  await act(async () => complete(videos[48], 1));
  await render(at(0));
  assert.equal(videos.length, 49);
  await render(at(1));
  assert.equal(videos.length, 50);
  await act(async () => complete(videos[49], 1));
  await render(clip('lru', { offset: 1 }));
  assert.equal(videos.length, 51);
});

test('预览选轻量版本，胶片排队到期后再取原件，命中帧缓存不重签，移除后不得复用', async t => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const projectId = crypto.randomUUID();
  const assets = Array.from({ length: 3 }, (_, i) => ({
    id: crypto.randomUUID(),
    videoSource: signedCompositionVideo({
      originalUrl: '/original-' + i, previewVideoUrl: '/preview-' + i, expiresIn: 300,
    }, now, 'project'),
  }));
  const sources = createCompositionVideoSources(projectId, assets, clearVideoFilmstrips);
  const { videos, render, views } = mount(t, sources);
  const segments = assets.map(({ id }) => clip(id, { src: '/stale-in-timeline.mp4' }));
  const assetId = assets[2].id;
  const preview = { id: 'player', assetId, preview: true };
  let dispatched = Promise.withResolvers();
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push([url, JSON.parse(options.body)]);
    dispatched.resolve();
    return Response.json({ assets: [{ assetId, available: true, contentType: 'video/mp4', expiresIn: 300,
      originalUrl: '/renewed-' + calls.length, previewVideoUrl: '/light-' + calls.length }], materials: [] });
  });
  await render(...segments, preview);
  assert.deepEqual(videos.map(video => video.src), ['/original-0', '/original-1']);
  assert.equal(views.get('player').data.preview.url, '/preview-2');
  assert.equal(calls.length, 0);
  now += 300000;
  await act(async () => {
    complete(videos[0]);
    await dispatched.promise;
  });
  assert.equal(videos[2].src, '/renewed-1');
  assert.deepEqual(calls, [['/api/v1/assets/resolve', { assetIds: [assetId], materialIds: [], dramaProjectId: projectId }]]);
  await act(async () => complete(videos[2]));
  await render();
  await render(preview);
  assert.equal(views.get('player').data.preview.url, '/light-1');
  await act(async () => views.get('player').mediaError());
  assert.equal(views.get('player').status, 'failed');
  dispatched = Promise.withResolvers();
  await act(async () => views.get('player').retry());
  await act(async () => dispatched.promise);
  assert.equal(views.get('player').data.preview.url, '/light-2');
  await render();
  now += 300000;
  await render(segments[2]);
  assert.equal(views.get(assetId).status, 'ready');
  assert.equal(videos.length, 3);
  assert.equal(calls.length, 2);
  await render();
  sources.remove(assetId);
  clearVideoFilmstrips(assetId);
  dispatched = Promise.withResolvers();
  await render(segments[2]);
  await act(async () => dispatched.promise);
  assert.equal(videos[3].src, '/renewed-3');
  await render();
  videos.forEach(assertReleased);
});
