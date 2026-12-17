import assert from 'node:assert/strict';
import test from 'node:test';
import { act, createElement } from 'react';
import { createTestViteServer } from './lib/create-test-vite-server.mjs';
import { mountMedia } from './lib/media-dom.mjs';

test('一小时工程只生成视口刻度，游标播放跟随，逐帧更新不重建轨道或卡片', async t => {
  const server = await createTestViteServer({ server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom' });
  t.after(() => server.close());
  const { default: TimelineBar } = await server.ssrLoadModule('/src/components/compositionEditor/TimelineBar.jsx');
  const { useCompositionEditorStore: store } = await server.ssrLoadModule('/src/stores/compositionEditorStore.js');
  const media = mountMedia(t);
  Object.assign(window, { setTimeout, clearTimeout });
  const oldObserver = globalThis.ResizeObserver;
  t.after(() => { globalThis.ResizeObserver = oldObserver; });
  let resize, container;
  globalThis.ResizeObserver = class {
    constructor(fn) { this.fn = fn; }
    observe(node) {
      if (!node.getAttribute('class')?.includes('timeline-scrollbar')) return;
      container = node;
      resize = this.fn;
      Object.assign(node, { scrollLeft: 0, clientWidth: 600, scrollWidth: 360000 });
      this.fn();
    }
    disconnect() {}
  };
  let tracks = 0, cards = 0;
  const trackSettings = new Proxy({}, { ownKeys() { tracks++; return []; } });
  const segments = [{ id: 'image', type: 'image', track: 'V2', duration: 3600,
    get thumbnailUrl() { cards++; return ''; } }];
  store.setState({ ...store.getInitialState(), zoom: 100, segments, trackSettings });
  await media.render(createElement(TimelineBar));
  const marks = () => media.all('span').filter(n => n.getAttribute('class')?.includes('-translate-y-[4px]'));
  assert.equal(marks().length, 9);
  assert.equal(parseFloat(marks()[0].parentNode.style.left), 0);
  assert.ok(cards > 0 && tracks > 0);
  const counts = [cards, tracks];
  const handle = media.all('button').find(n => n.getAttribute('aria-label') === '播放游标手柄');
  await act(async () => store.setState({ cursor: 12, playing: true }));
  assert.equal(container.scrollLeft, 1020);
  for (let i = 1; i <= 10; i++) {
    await act(async () => store.setState({ cursor: 12 + i / 10 }));
  }
  assert.equal(parseFloat(handle.style.left), 1300);
  assert.deepEqual([cards, tracks], counts);
  await act(async () => store.setState({ playing: false, cursor: 0 }));
  assert.equal(container.scrollLeft, 1020);
  container.scrollLeft = 120000;
  await media.fire(container, 'scroll');
  assert.equal(marks().length, 11);
  assert.equal(parseFloat(marks()[0].parentNode.style.left), 119800);
  container.clientWidth = 300;
  await act(async () => resize());
  assert.equal(marks().length, 8);
  assert.deepEqual([cards, tracks], counts);
  await act(async () => store.setState({ playing: true, cursor: 2 }));
  assert.equal(container.scrollLeft, 110);
});
