import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { act, createElement, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { createTestViteServer } from './lib/create-test-vite-server.mjs';

const server = await createTestViteServer({ server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom' });
after(() => server.close());
const { useVideoFilmstrip } = await server.ssrLoadModule('/src/components/compositionEditor/UseVideoFilmstrip.js');
const { default: TimelineBar } = await server.ssrLoadModule('/src/components/compositionEditor/TimelineBar.jsx');
const { useCompositionEditorStore } = await server.ssrLoadModule('/src/stores/compositionEditorStore.js');

function clip(id, options = {}) {
  return { id, assetId: id, src: 'https://media.test/' + id + '.mp4', duration: 5, ...options };
}

// 用 React 实际挂载、更新和卸载 Hook。Node 中手动交付解码和 seek 回执。
function mount(t) {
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
  const render = (...items) => act(async () => {
    root.render(createElement(StrictMode, null, items.map(item => createElement(Probe, { key: item.id, item }))));
  });
  t.after(async () => {
    await act(async () => root.unmount());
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
