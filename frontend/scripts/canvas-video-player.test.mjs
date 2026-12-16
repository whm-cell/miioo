import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { shouldPauseCanvasVideo } from '../src/components/canvas/CanvasVideoInteraction.js';
import { hasBlockingDialog } from '../src/components/canvas/CanvasModalGuard.js';
import { CANVAS_HLS_MIME, getCanvasVideoPlaybackSource } from '../src/components/canvas/CanvasMediaSources.js';
import { transformWithOxc } from 'vite';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');

test('视频卡片选中态只控制播放器激活状态', () => {
  const node = read('../src/components/canvas/VideoCanvasNode.jsx');
  assert.doesNotMatch(node, /canvas-node__media nodrag/);
  assert.match(node, /<CanvasVideoPlayer[^>]*active=\{selected\}/);
});

test('自动播放通过手势识别隔离拖动，保留手动播放', () => {
  const player = read('../src/components/canvas/CanvasVideoPlayer.jsx');
  assert.match(player, /export default function CanvasVideoPlayer\(\{ src: originalUrl, hlsUrl, previewVideoUrl, poster, active = false, clickToPlay = false \}\)/);
  assert.match(player, /video\.muted = false/);
  // 激活态有声播放（不静默降级）。
  assert.doesNotMatch(player, /automatic: true|autoPlay/);
  assert.match(player, /useCanvasVideoAutoplay\(videoRef, containerRef, active, src, play, pause, requestPlayback\)/);
  assert.match(player, /void play\(\)/);
  // 悬停自动播放/暂停已移除，播放进度只由用户在控制条上决定。
  assert.doesNotMatch(player, /onPointerEnter|onPointerLeave|mutedFallback|setTimeout/);
  assert.match(player, /shouldPauseCanvasVideo\(controls, containerRef\.current, event\?\.target\)/);
});

test('编辑画布仅激活态有原生控制条，分享画布点击后才有控制条', () => {
  const player = read('../src/components/canvas/CanvasVideoPlayer.jsx');
  assert.match(player, /const controls = active \|\| \(clickToPlay && requested\)/);
  assert.match(player, /<video[^>]*controls=\{controls\}[^>]*playsInline/);
});

test('原生清单保持有封面延迟、出错换到原件，其他浏览器直接用预览', async () => {
  const source = read('../src/components/canvas/CanvasVideoPlayer.jsx')
    .replace(/^import .+\n/gm, '').replace('export default function ', 'function ');
  const { code } = await transformWithOxc(source, 'CanvasVideoPlayer.jsx', { jsx: { runtime: 'classic' } });
  const origin = 'https://app.example';
  function player(native) {
    const slots = [];
    let cursor = 0;
    const useState = (initial) => {
      const index = cursor++;
      if (!Object.hasOwn(slots, index)) slots[index] = typeof initial === 'function' ? initial() : initial;
      return [slots[index], (value) => { slots[index] = value; }];
    };
    const globals = { location: { origin }, document: { createElement(tag) {
      assert.equal(tag, 'video');
      return { canPlayType(mime) { assert.equal(mime, CANVAS_HLS_MIME); return native; } };
    } } };
    const environment = { globalThis: globals, useState, useRef: (value) => useState({ current: value })[0],
      useCallback: (value) => value, useEffect: () => {}, CANVAS_HLS_MIME, getCanvasVideoPlaybackSource,
      useMediaPlayback: () => ({ status: 'idle', play: () => {}, pause: () => {}, retry: () => {} }),
      useCanvasVideoAutoplay: () => {}, hasBlockingDialog: () => false, AsyncImagePreview: 'image',
      VideoCircleBadge: 'badge', LoaderCircle: 'loading', Play: 'play', RotateCw: 'retry',
      React: { createElement: (type, props, ...children) => ({ type, props, children }) },
    };
    const render = new Function(...Object.keys(environment), code + '\nreturn CanvasVideoPlayer;')(...Object.values(environment));
    return (props) => { cursor = 0; return render(props).children; };
  }
  const path = '/api/v1/compute/media/b0000000-0000-4000-8000-000000000001/hls';
  const args = { src: 'https://cos.example/original', previewVideoUrl: 'https://cos.example/preview', hlsUrl: origin + path };
  const native = player('maybe');
  let children = native({ ...args, poster: '/poster.png' });
  const [video] = children;
  assert.equal(video.props.src, undefined);
  assert.equal(video.props.preload, 'none');
  assert.equal(video.props.controls, false);
  const element = { getAttribute: () => null, load() {} };
  video.props.ref.current = element;
  children.find(({ type } = {}) => type === 'button').props.onClick();
  assert.equal(element.src, path);
  const [activated] = native({ ...args, poster: '/poster.png', active: true });
  assert.equal(activated.props.src, path);
  assert.equal(activated.props.controls, true);
  activated.props.onError();
  assert.equal(native({ ...args, poster: '/poster.png', active: true })[0].props.src, args.src);
  const [ordinary] = player('')(args);
  assert.equal(ordinary.props.src, args.previewVideoUrl);
  assert.equal(ordinary.props.preload, 'metadata');
  assert.equal(player('probably')({ ...args, hlsUrl: 'https://foreign.example' + path })[0].props.src, args.previewVideoUrl);
});

test('控制条显示时拖动层让位，隐藏时仍可拖动卡片', () => {
  const player = read('../src/components/canvas/CanvasVideoPlayer.jsx');
  // 视频自身隔离 React Flow 拖拽，控制条区域才能收到点击。
  assert.match(player, /<video ref=\{videoRef\} className="canvas-node__media nodrag nopan nowheel"/);
  // 拖动层只在底部控制条上方让位，其余区域仍可拖动卡片。
  assert.match(player, /className="canvas-video__drag-surface" data-controls=\{controls \? 'true' : undefined\}/);
  const css = read('../src/components/canvas/canvas-nodes.css');
  assert.match(css, /\.canvas-video__drag-surface\[data-controls='true'\] \{ bottom: var\(--canvas-video-controls-height, 48px\); \}/);
});

test('卡片中央 32×32 播放按钮常驻，播放开始后收起', () => {
  const player = read('../src/components/canvas/CanvasVideoPlayer.jsx');
  // 按钮复用详情弹窗的圆形徽标，尺寸 32。
  assert.match(player, /<VideoCircleBadge size=\{32\}>/);
  // 播放中（status === 'playing'）不再渲染中央按钮。
  assert.match(player, /\{!playing && <button/);
  assert.match(player, /const playing = media\.status === 'playing'/);
  // 不再渲染任何文字状态层。
  assert.doesNotMatch(player, /MediaLoadStatus/);
});

test('手动播放被可见模态阻断，常驻收起面板不阻断', () => {
  const player = read('../src/components/canvas/CanvasVideoPlayer.jsx');
  assert.match(player, /hasBlockingDialog\(\)/);
  assert.doesNotMatch(player, /document\.querySelector\('\[role="dialog"\]'\)/);
  const visible = { hasAttribute: () => false, getAttribute: () => null, getClientRects: () => [1] };
  const inert = { hasAttribute: (name) => name === 'inert', getAttribute: () => null, getClientRects: () => [1] };
  const ariaHidden = { hasAttribute: () => false, getAttribute: (name) => (name === 'aria-hidden' ? 'true' : null), getClientRects: () => [1] };
  const laidOut = { hasAttribute: () => false, getAttribute: () => null, getClientRects: () => [] };
  assert.equal(hasBlockingDialog({ querySelector: () => null }), false);
  assert.equal(hasBlockingDialog(undefined), false);
  assert.equal(hasBlockingDialog({ querySelector: () => visible }), true);
  assert.equal(hasBlockingDialog({ querySelector: () => inert }), false);
  assert.equal(hasBlockingDialog({ querySelector: () => ariaHidden }), false);
  assert.equal(hasBlockingDialog({ querySelector: () => laidOut }), false);
});

test('点击卡片自身不打断激活态播放，点击卡片之外或失活时停止', () => {
  const card = { contains: (node) => node === card };
  assert.equal(shouldPauseCanvasVideo(true, card, card), false);
  assert.equal(shouldPauseCanvasVideo(true, card, { id: 'outside' }), true);
  assert.equal(shouldPauseCanvasVideo(false, card, card), true);
});

test('窗口失焦等非 DOM 节点事件不抛错，按卡片之外停止', () => {
  const prevNode = globalThis.Node;
  globalThis.Node = class Node {};
  try {
    let containsCalled = false;
    const container = { contains: () => { containsCalled = true; return false; } };
    // window 不是 Node 实例，应直接判为卡片之外，且不调用 contains（避免抛 TypeError）。
    assert.equal(shouldPauseCanvasVideo(true, container, { id: 'window' }), true);
    assert.equal(containsCalled, false);
  } finally {
    if (prevNode === undefined) delete globalThis.Node;
    else globalThis.Node = prevNode;
  }
  // 无 Node 全局的环境（如纯 Node 运行测试）仍按 contains 判断。
  const card = { contains: (node) => node === card };
  assert.equal(shouldPauseCanvasVideo(true, card, card), false);
});
