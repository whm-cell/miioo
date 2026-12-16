import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { ReactFlowProvider } from '@xyflow/react';
import { createTestViteServer } from './lib/create-test-vite-server.mjs';
import { mountMedia } from './lib/media-dom.mjs';
import { buildCanvasShareLink, parseCanvasShareRoute, enableAndCopyCanvasShare } from '../src/components/canvas/CanvasShareLink.js';
import { readCanvasShareDocument, safeCanvasMediaUrl, prepareCanvasShareMedia } from '../src/components/canvas/CanvasShareDocument.js';
import { getSharedCanvasPresentation } from '../src/components/canvas/SharedCanvasGroups.js';

const uuid = (n) => `7b000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const record = (id, props = {}) => ({ id, type: 'free-canvas-node', x: 0, y: 10, props: { nodeType: 'text', ...props } });
const group = (id, x, y, props) => ({ id, type: 'canvasGroup', x, y, props });
const binding = (fromId, toId, enabled = true) => ({ id: 'edge-' + fromId + '-' + toId, fromId, toId, role: 'prompt', order: 0, enabled });
const payload = (records, businessBindings = [], nodeStates = []) => ({ title: '共享画布',
  document: { schemaVersion: 1, engine: 'xyflow', engineVersion: '12.11.2', records, businessBindings, viewport: { x: 0, y: 10, zoom: 1 } },
  nodeStates,
});

test('首屏按同一个公开凭证签发可见资产，显式尺寸跳过探测', async (t) => {
  const requested = [], probes = [];
  class Image {
    set src(value) {
      probes.push(value);
      this.naturalWidth = 900; this.naturalHeight = 1600;
      queueMicrotask(() => this.onload?.());
    }
  }
  const original = globalThis.Image;
  globalThis.Image = Image;
  t.after(() => { globalThis.Image = original; });
  const data = payload([
    record('image', { assetId: uuid(1), nodeType: 'image' }),
    record('known', { assetId: uuid(2), nodeType: 'image', width: 640, height: 480 }),
    record('failed', { assetId: uuid(3), nodeType: 'image' }),
  ]);
  const graph = await prepareCanvasShareMedia(readCanvasShareDocument(data), async (assetId) => {
    requested.push(assetId);
    return { assetId, url: assetId === uuid(3) ? 'javascript:bad()' : 'https://a/' + assetId };
  });
  assert.deepEqual(requested, [uuid(1), uuid(2), uuid(3)]);
  assert.deepEqual(probes, ['https://a/' + uuid(1)]);
  assert.deepEqual(graph.nodes[0].data.mediaSize, { width: 182, height: 322 });
  assert.deepEqual(graph.nodes[1].data.mediaSize, { width: 640, height: 480 });
  assert.deepEqual(graph.nodes[2].data.mediaSize, { width: 240, height: 240 });
  assert.equal(graph.nodes[2].data.asset, undefined);
});

test('分享视频按点击点播，签名和封面变化保留播放器，换资产撤销旧播放授权', async t => {
  const server = await createTestViteServer({ server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom' });
  t.after(() => server.close());
  const { default: SharedCanvasNode } = await server.ssrLoadModule('/src/components/canvas/SharedCanvasNode.jsx');
  const dom = mountMedia(t);
  const render = (assetId, url, poster, availability = 'ready') => dom.render(createElement(ReactFlowProvider, null,
    createElement(SharedCanvasNode, { data: { assetId, mediaType: 'video', mediaSize: { width: 320, height: 180 },
      asset: { assetId, availability, preview_url: url, poster_url: poster } } })));
  await render(uuid(1), '/video?bucket=1', '/cover');
  const [video] = dom.all('video');
  assert.equal(video.getAttribute('poster'), '/cover');
  assert.equal(video.getAttribute('src'), null);
  assert.equal(video.getAttribute('preload'), 'none');
  assert.equal(video.plays, 0);
  await dom.fire(dom.all('button').find(button => button.getAttribute('aria-label') === '播放视频'), 'click');
  assert.equal(video.src, '/video?bucket=1');
  assert.equal(video.plays, 1);
  assert.notEqual(video.getAttribute('controls'), null);
  await render(uuid(1), '/video?bucket=1', '/late-cover');
  assert.equal(dom.all('video')[0], video);
  assert.equal(video.paused, false);
  assert.equal(video.plays, 1);
  await render(uuid(1), '/video?bucket=2', '/new-cover');
  assert.equal(dom.all('video')[0], video);
  assert.equal(video.src, '/video?bucket=2');
  assert.notEqual(video.getAttribute('controls'), null);
  await render(uuid(2), '/other');
  const [other] = dom.all('video');
  assert.notEqual(other, video);
  assert.equal(other.plays, 0);
  assert.equal(other.getAttribute('src'), null);
  await render(uuid(2), '/other', '/late-cover');
  assert.equal(dom.all('video')[0], other);
  await render(uuid(2), '/other', '/late-cover', 'unavailable');
  assert.equal(dom.all('video').length, 0);
});

test('链接固定使用前端域名且凭证编码可逆', () => {
  const url = new URL(buildCanvasShareLink('https://front.example', 'a/b ?'));
  assert.equal(url.origin, 'https://front.example');
  assert.deepEqual(parseCanvasShareRoute(url.pathname), { token: 'a/b ?' });
  assert.equal(parseCanvasShareRoute('/editor'), null);
  assert.deepEqual(parseCanvasShareRoute('/share/canvas/%xx'), { token: '' });
  assert.throws(() => buildCanvasShareLink('https://front.example', ''));
});

test('接口失败、无效凭证、切换画布和剪贴板拒绝有独立结果', async () => {
  const calls = [];
  const options = { canvasId: 'canvas-1', origin: 'https://front.example', enable: async (id) => {
    calls.push(id); return { enabled: true, token: 'token' };
  }, copy: async (url) => calls.push(url) };
  assert.equal(await enableAndCopyCanvasShare(options), true);
  assert.deepEqual(calls, ['canvas-1', 'https://front.example/share/canvas/token']);
  await assert.rejects(enableAndCopyCanvasShare({ ...options, enable: async () => { throw new Error('403'); } }), /403/);
  await assert.rejects(enableAndCopyCanvasShare({ ...options, enable: async () => ({ enabled: true }) }), /凭证/);
  await assert.rejects(enableAndCopyCanvasShare({ ...options, copy: async () => { throw new Error('拒绝'); } }), /拒绝/);
  assert.equal(await enableAndCopyCanvasShare({ ...options, active: () => false, copy: async () => assert.fail('不应复制') }), false);
});

test('公开页按服务端绑定绘制启用连线，保留视口及节点位置', () => {
  const graph = readCanvasShareDocument(payload([record('1'), record('2'), record('3')], [binding('1', '2'), binding('2', '3', false)]));
  assert.deepEqual(graph.edges.map((edge) => [edge.source, edge.target]), [['1', '2']]);
  assert.equal(graph.edges[0].type, 'default');
  assert.deepEqual(graph.viewport, { x: 0, y: 10, zoom: 1 });
});

test('空文档正常，旧格式、重复编号、未知版本与危险媒体地址被拒绝', () => {
  assert.equal(readCanvasShareDocument(payload([])).nodes.length, 0);
  assert.throws(() => readCanvasShareDocument({ document: { nodes: [] } }), /格式/);
  assert.throws(() => readCanvasShareDocument(payload([record('1'), record('1')])), /节点/);
  const future = payload([]); future.document.schemaVersion = 2;
  assert.throws(() => readCanvasShareDocument(future), /格式/);
  assert.equal(safeCanvasMediaUrl('javascript:alert(1)'), undefined);
  assert.equal(safeCanvasMediaUrl('data:text/html,test'), undefined);
  assert.equal(safeCanvasMediaUrl('https://assets.example/image'), 'https://assets.example/image');
});

test('公开页保留组框、父子层级及成员相对坐标', () => {
  const graph = readCanvasShareDocument(payload([
    group('group', 100, 200, { groupWidth: 600, groupHeight: 400 }), record('child', { parentId: 'group' }),
  ]));
  assert.equal(graph.nodes[0].data.readOnly, true);
  assert.deepEqual(graph.nodes[0].style, { width: 600, height: 400 });
  assert.equal(graph.nodes[1].parentId, 'group');
  assert.deepEqual(graph.nodes[1].position, { x: 0, y: 10 });
});

test('浏览态可折叠嵌套组并恢复尺寸、可见性和连线，不修改已读图', () => {
  const graph = readCanvasShareDocument(payload([
    group('outer', 100, 200, { groupWidth: 800, groupHeight: 600 }),
    group('inner', 20, 30, { parentId: 'outer', groupWidth: 500, groupHeight: 400 }),
    record('child', { parentId: 'inner' }), record('outside'),
  ], [binding('child', 'outside')]));
  const original = structuredClone(graph);
  const folded = getSharedCanvasPresentation(graph, ['outer']);
  assert.equal(folded.nodes[0].style.width, 312);
  assert.equal(folded.nodes[2].hidden, true);
  assert.equal(folded.edges[0].source, 'outer');
  const partial = getSharedCanvasPresentation(graph, ['inner']);
  assert.equal(partial.nodes[1].hidden, false);
  assert.equal(partial.nodes[2].hidden, true);
  assert.equal(partial.edges[0].source, 'inner');
  const expanded = getSharedCanvasPresentation(graph);
  assert.equal(Boolean(expanded.nodes[2].hidden), false);
  assert.equal(expanded.edges[0].source, 'child');
  assert.deepEqual(expanded.nodes[0].position, { x: 100, y: 200 });
  assert.equal(expanded.nodes[0].style.width, 800);
  assert.deepEqual(graph, original);
});
