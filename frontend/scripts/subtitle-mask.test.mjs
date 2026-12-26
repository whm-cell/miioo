import { after, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { renderToStaticMarkup } from 'react-dom/server';
import { createTestViteServer } from './lib/create-test-vite-server.mjs';
import { DEFAULT_SUBTITLE_MASK, resizeSubtitleMask } from '../src/components/video-edit/SubtitleMaskGeometry.js';

// Vite 首次导入前统一接管 Portal，服务端渲染复用客户端快照。
const require = createRequire(import.meta.url);
const React = require('react');
const { act, Children, createElement, useSyncExternalStore } = React;
let renderPortal = tree => tree;
mock.method(require('react-dom'), 'createPortal', tree => renderPortal(tree));
mock.method(React, 'useSyncExternalStore', (subscribe, read, readServer = read) =>
  useSyncExternalStore(subscribe, read, readServer));
after(() => mock.restoreAll());
const server = await createTestViteServer({
  server: { middlewareMode: true, hmr: false, ws: false, watch: null },
  optimizeDeps: { noDiscovery: true, include: [] }, appType: 'custom',
});
after(() => server.close());
const { default: VideoSubtitleModal } = await server.ssrLoadModule('/src/components/video-edit/VideoSubtitleModal.jsx');
const { default: VideoUpscaleModal } = await server.ssrLoadModule('/src/components/video-edit/VideoUpscaleModal.jsx');
const { VideoEditSubmissionContext } = await server.ssrLoadModule('/src/components/video-edit/VideoEditSubmissionContext.js');

test('去字幕弹窗在创作、资产库、分镜和画布均提示保护框外画面', t => {
  globalThis.window = { innerWidth: 1400, innerHeight: 860 };
  globalThis.document = { body: {} };
  t.after(() => { delete globalThis.window; delete globalThis.document; });

  const sourceAsset = { assetId: 'video-1' };
  const render = (host, source) => renderToStaticMarkup(createElement(VideoEditSubmissionContext.Provider, { value: host },
    createElement(VideoSubtitleModal, { videoUrl: '/video.mp4', sourceAsset: source })));
  const hint = /仅清除框选区域内字幕，保留框外画面/;
  const submit = () => {};
  for (const [host, source] of [
    [{ workbench: true, submit }, sourceAsset], [submit, sourceAsset], [{ submit }, sourceAsset],
    [submit, { ...sourceAsset, canvasEditScope: 'canvas:node' }],
  ]) {
    const html = render(host, source);
    assert.match(html, /AI生成/);
    assert.match(html, hint);
    assert.doesNotMatch(html, /优先处理框选区域/);
  }
});

function mountVideoModal(t) {
  const { createRoot } = require('react-dom/client');
  const video = Object.assign(new EventTarget(), { videoWidth: 1280, videoHeight: 720, duration: 80, pause() {} });
  let media, submit, overlay;
  // 从真实 Portal 内容接入视频事件和页脚操作，无需浏览器解码视频。
  function bind(element) {
    const props = element?.props;
    if (!props) return;
    if (element.type === 'video') { media = props; props.ref.current = video; }
    if (props.className === 'subtitle-stage') props.ref.current = { clientWidth: 960, clientHeight: 600 };
    if (props.children === 'AI生成') submit = props.onClick;
    if (props.onSubmit) submit = props.onSubmit;
    Children.forEach(props.children, bind);
  }
  renderPortal = tree => { overlay = tree; bind(tree); return null; };
  const document = new EventTarget();
  globalThis.document = document;
  globalThis.window = Object.assign(new EventTarget(), { document, innerWidth: 1400, innerHeight: 860, HTMLIFrameElement: class {} });
  globalThis.ResizeObserver = class { observe() {} disconnect() {} };
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const root = createRoot(Object.assign(new EventTarget(), { nodeType: 1, tagName: 'DIV', ownerDocument: document }));
  t.after(async () => {
    await act(async () => root.unmount());
    renderPortal = tree => tree;
    delete globalThis.IS_REACT_ACT_ENVIRONMENT;
    delete globalThis.ResizeObserver;
    delete globalThis.document;
    delete globalThis.window;
  });
  return async (Modal, sourceAsset, host, onClose) => {
    media = submit = undefined;
    await act(async () => root.render(createElement(VideoEditSubmissionContext.Provider, { value: host },
      createElement(Modal, { sourceAsset, videoUrl: '/video.mp4', onClose, key: sourceAsset.canvasEditScope }))));
    await act(async () => { media.onLoadedMetadata({ currentTarget: video }); media.onLoadedData?.(); });
    await act(async () => { submit(); });
    return overlay;
  };
}

test('去字幕和超清的提交按钮仅在画布传递受理关窗回调', async t => {
  const submitModal = mountVideoModal(t);
  for (const [Modal, mode] of [[VideoSubtitleModal, 'subtitle_remove'], [VideoUpscaleModal, 'upscale']]) {
    for (const sourceAsset of [{ assetId: 'v' }, { assetId: 'v', canvasEditScope: 'canvas:node' }]) {
      const host = t.mock.fn(), onClose = t.mock.fn();
      await submitModal(Modal, sourceAsset, host, onClose);
      const [, options, onStarted] = host.mock.calls[0].arguments;
      assert.deepEqual([options.mode, options.duration, onClose.mock.callCount()], [mode, 80, 0]);
      if (sourceAsset.canvasEditScope) {
        onStarted();
        assert.equal(onClose.mock.callCount(), 1);
      } else assert.equal(onStarted, undefined);
    }
  }
});

test('去字幕和超清等待受理时，画布锁定关闭按钮、Escape 和遮罩，工作台仍可关闭', async t => {
  const submitModal = mountVideoModal(t);
  const { useToastStore } = await server.ssrLoadModule('/src/stores/toastStore.js');
  t.after(() => useToastStore.getState().hideToast());
  for (const Modal of [VideoSubtitleModal, VideoUpscaleModal]) {
    for (const canvas of [true, false]) {
      const pending = Promise.withResolvers();
      const submit = () => pending.promise;
      const onClose = t.mock.fn();
      const source = canvas ? { assetId: 'v', canvasEditScope: 'canvas:node' } : { assetId: 'v' };
      const overlay = await submitModal(Modal, source, canvas ? submit : { workbench: true, submit }, onClose);
      const html = renderToStaticMarkup(overlay);
      assert.match(html, /aria-busy="true"/);
      const closeButtons = html.match(/<button\b[^>]*>[\s\S]*?<\/button>/g)
        .filter(button => button.includes('aria-label="关闭"') || button.includes('>关闭<'));
      assert.deepEqual(closeButtons.map(button => button.includes(' disabled=')), [canvas, canvas]);
      overlay.props.children.props.onKeyDown({ key: 'Escape' });
      assert.equal(onClose.mock.callCount(), canvas ? 0 : 1);
      overlay.props.onClick();
      assert.equal(onClose.mock.callCount(), canvas ? 0 : 2);
      if (canvas) {
        const message = '视频编辑受理结果未知，请刷新画布核对，避免重复提交';
        await act(async () => pending.reject(new Error(message)));
        assert.equal(useToastStore.getState().toast?.message, message);
        useToastStore.getState().hideToast();
      } else await act(async () => pending.resolve());
    }
  }
});

test('默认遮罩覆盖底部且不超出视频', () => {
  assert.equal(DEFAULT_SUBTITLE_MASK.x, 0);
  assert.equal(DEFAULT_SUBTITLE_MASK.width, 1);
  assert.equal(DEFAULT_SUBTITLE_MASK.y + DEFAULT_SUBTITLE_MASK.height, 1);
});

for (const direction of ['n', 'e', 's', 'w', 'nw', 'ne', 'se', 'sw']) {
  test(`${direction} 自由缩放且始终限制在视频内`, () => {
    const start = { x: 0.2, y: 0.3, width: 0.5, height: 0.4 };
    for (const dx of [-3, -0.1, 0, 0.1, 3]) {
      for (const dy of [-3, -0.1, 0, 0.1, 3]) {
        const result = resizeSubtitleMask(start, direction, dx, dy);
        assert.ok(result.x >= 0 && result.y >= 0);
        assert.ok(result.x + result.width <= 1.000001 && result.y + result.height <= 1.000001);
        assert.ok(result.width >= 0.019999 && result.height >= 0.019999);
        if (!direction.includes('n')) assert.equal(result.y, start.y);
        if (!direction.includes('w')) assert.equal(result.x, start.x);
      }
    }
  });
}
