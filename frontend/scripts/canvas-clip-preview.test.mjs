import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { act, Children, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { createTestViteServer } from './lib/create-test-vite-server.mjs';

const server = await createTestViteServer({
  server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom',
  // 仅在测试实例中暴露页面内组件，保留真实的媒体探测与提示链路。
  plugins: [{
    name: 'test-clip-metadata', enforce: 'pre',
    transform(code, id) {
      if (id.endsWith('/src/pages/CanvasPage.jsx')) return code + '\nexport { ClipMetadata };';
    },
  }],
});
after(() => server.close());
const { ClipMetadata } = await server.ssrLoadModule('/src/pages/CanvasPage.jsx');
const { useToastStore } = await server.ssrLoadModule('/src/stores/toastStore.js');
const { createCanvasHistory } = await server.ssrLoadModule('/src/components/canvas/CanvasHistory.js');
const { useCompositionEditorStore: store } = await server.ssrLoadModule('/src/stores/compositionEditorStore.js');
const { apiResolveCanvasAssetViews } = await server.ssrLoadModule('/src/api/canvas.js');
const { resolveCanvasDocumentAssets } = await server.ssrLoadModule('/src/components/canvas/CanvasAssetResolver.js');
const { hydrateClipSegments } = await server.ssrLoadModule('/src/components/canvas/ClipProject.js');
const { apiCompositionPreview } = await server.ssrLoadModule('/src/api/CompositionPreview.js');
const { useVideoPreview } = await server.ssrLoadModule('/src/components/compositionEditor/UseVideoPreview.js');
const { useOriginalVideoSources } = await server.ssrLoadModule('/src/components/compositionEditor/UseOriginalVideoSources.js');
const { useCompositionWaveforms } = await server.ssrLoadModule('/src/components/compositionEditor/UseCompositionWaveforms.js');
const { default: CompositionVisualItem } = await server.ssrLoadModule('/src/components/compositionEditor/CompositionVisualItem.jsx');
const { default: WaveformDisplay } = await server.ssrLoadModule('/src/components/compositionEditor/WaveformDisplay.jsx');

const canvasId = '11111111-1111-4111-8111-111111111111';
const video = '22222222-2222-4222-8222-222222222222';
const audio = '33333333-3333-4333-8333-333333333333';
const resolvePath = '/api/v1/assets/resolve';
const media = (assetId, version = 1) => ({
  assetId, available: true, contentType: assetId === audio ? 'audio/mpeg' : 'video/mp4',
  originalUrl: '/original/' + assetId + '?v=' + version, previewVideoUrl: assetId === audio ? null : '/preview?v=' + version,
  posterUrl: '/poster?v=' + version, thumbnailUrl: '/thumbnail?v=' + version, expiresIn: 600,
  durationSeconds: assetId === audio ? 1.125 : 7.437, width: 1280, height: 720,
});

// 真实 React 生命周期、Zustand 和请求层。探针不渲染 DOM，只替换宿主容器及 fetch 边界。
function fixture(t, respond) {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const call = { path: new URL(url, 'https://app.test').pathname, method: options.method,
      body: options.body && JSON.parse(options.body), signal: options.signal };
    calls.push(call);
    return respond(call, calls.length);
  });
  const document = new EventTarget();
  globalThis.window = Object.assign(new EventTarget(), { document, location: { origin: 'https://app.test' }, HTMLIFrameElement: class {} });
  globalThis.document = document;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  store.setState({ ...store.getInitialState(), canvasId, projectId: null }, true);
  const root = createRoot(Object.assign(new EventTarget(), { nodeType: 1, tagName: 'DIV', ownerDocument: document }));
  t.after(async () => {
    await act(async () => root.unmount());
    store.setState(store.getInitialState(), true);
    delete globalThis.IS_REACT_ACT_ENVIRONMENT;
    delete globalThis.document;
    delete globalThis.window;
  });
  let current;
  function Probe({ useHook, args }) {
    current = useHook(...args);
    return null;
  }
  return {
    calls, root,
    get current() { return current; },
    async render(useHook, ...args) {
      await act(async () => root.render(createElement(Probe, { key: useHook.name, useHook, args })));
    },
  };
}

function metadataFixture(t) {
  const { root } = fixture(t, () => assert.fail('探测时不调用业务接口'));
  const history = createCanvasHistory();
  t.after(() => { history.dispose(); useToastStore.getState().hideToast(); });
  let player;
  document.createElement = type => {
    player = { type, removeAttribute(name) { delete this[name]; }, load() {} };
    return player;
  };
  return {
    history,
    async render(type, url, asset = {}) {
      history.setNodes([{ id: 'source', type, data: { asset: { ...asset, url } } }], { record: false });
      await act(async () => root.render(createElement(ClipMetadata, { id: 'source', type, url, assetId: asset.asset_id, setNodes: history.setNodes })));
      assert.equal(player.type, type);
      assert.equal(player.src, url);
      return player;
    },
  };
}

test('视频已有宽高但时长无效时不写回半份元数据，并提示检查素材', async t => {
  const { render, history } = metadataFixture(t);
  for (const duration of [NaN, Infinity, 0, -1]) {
    const player = await render('video', '/video?duration=' + duration);
    const before = history.getSnapshot();
    Object.assign(player, { duration, videoWidth: 1280, videoHeight: 720 });
    await act(async () => player.onloadedmetadata());
    assert.equal(history.getSnapshot(), before);
    const { toast, hideToast } = useToastStore.getState();
    assert.equal(toast.type, 'warning');
    assert.match(toast.message, /未能读取剪辑素材的时长或尺寸/);
    hideToast();
  }
});

test('剪辑素材换址后取消旧探测，音视频有效时长按毫秒回填且不进入撤销历史', async t => {
  const { render, history } = metadataFixture(t);
  const old = await render('video', '/old');
  const video = await render('video', '/new');
  assert.equal(old.onloadedmetadata, null);
  assert.equal(old.src, undefined);
  Object.assign(video, { duration: 4.125, videoWidth: 1280, videoHeight: 720 });
  await act(async () => video.onloadedmetadata());
  assert.deepEqual(history.getSnapshot().nodes[0].data.asset, { url: '/new', duration_ms: 4125, width: 1280, height: 720 });
  const audio = await render('audio', '/audio');
  audio.duration = 1.25;
  await act(async () => audio.onloadedmetadata());
  assert.deepEqual(history.getSnapshot().nodes[0].data.asset, { url: '/audio', duration_ms: 1250 });
  assert.equal(history.getSnapshot().canUndo, false);
  assert.equal(useToastStore.getState().toast, null);
});

test('画布签名恢复封面、预览、原件和音视频毫秒时长，缺时长保持待探测', async t => {
  const { calls } = fixture(t, () => Response.json({ assets: [
    media(video), media(audio), { ...media('unknown'), durationSeconds: null, previewVideoUrl: null },
  ] }));
  const nodes = [video, audio, 'unknown'].map(id => ({
    id, type: id === audio ? 'audio' : 'video', data: { asset: { asset_id: id } },
  }));
  const [movie, sound, unknown] = await resolveCanvasDocumentAssets(canvasId, nodes, apiResolveCanvasAssetViews);
  assert.deepEqual(calls.map(({ path, body }) => [path, body]), [[resolvePath, { canvasId, assetIds: [video, audio, 'unknown'] }]]);
  assert.equal(movie.data.asset.url, media(video).originalUrl);
  assert.equal(movie.data.asset.previewUrl, media(video).previewVideoUrl);
  assert.equal(movie.data.asset.posterUrl, media(video).posterUrl);
  assert.equal(movie.data.asset.duration_ms, 7437);
  assert.equal(sound.data.asset.duration_ms, 1125);
  assert.equal(unknown.data.asset.duration_ms, undefined);
});

test('画布流畅模式按所属画布续签，预览缺失使用本次授权的原件，迟到结果不可串画布', async t => {
  const late = Promise.withResolvers();
  const host = fixture(t, ({ body }, count) => {
    if (count === 3) return late.promise;
    const asset = media(video, count);
    if (count === 2) asset.previewVideoUrl = null;
    return Response.json({ assets: [asset], canvasId: body.canvasId });
  });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await host.render(useVideoPreview, video, null);
  assert.equal(host.current.data.preview.url, '/preview?v=1');
  await act(async () => { host.current.mediaError(); t.mock.timers.tick(1000); });
  assert.equal(host.current.data.preview.url, media(video, 2).originalUrl);
  await act(async () => host.current.retry());
  await act(async () => store.setState({ canvasId: 'next' }));
  assert.equal(host.calls[2].signal.aborted, true);
  await act(async () => late.resolve(Response.json({ assets: [media(video, 3)] })));
  assert.equal(host.current.data.preview.url, '/preview?v=4');
  assert.deepEqual(host.calls.map(({ path, method, body }) => [path, method, body]),
    [canvasId, canvasId, canvasId, 'next'].map(id => [resolvePath, 'POST', { canvasId: id, assetIds: [video] }]));
});

test('画布无权、响应身份错误或非视频立即失败，不借用项目或个人权限重查', async t => {
  const { calls } = fixture(t, (_, count) => {
    if (count === 1) return Response.json({ assets: [{ assetId: video, available: false }] });
    if (count === 2) return Response.json({ assets: [media('other')] });
    if (count === 3) return Response.json({ assets: [{ ...media(video), contentType: 'audio/mp4' }] });
    return Response.json({ error: { code: 'NOT_FOUND' } }, { status: 404 });
  });
  for (let i = 0; i < 4; i++) await assert.rejects(apiCompositionPreview(video, { canvasId }));
  assert.equal(calls.length, 4);
  for (const call of calls) {
    assert.equal(call.path, resolvePath);
    assert.deepEqual(call.body, { canvasId, assetIds: [video] });
  }
});

test('原画模式只读取原件，同素材多片去重，重试续签，退出时取消在途请求', async t => {
  const late = Promise.withResolvers();
  const host = fixture(t, (_, count) => count === 3 ? late.promise : Response.json({ assets: [media(video, count)] }));
  const segments = [{ type: 'video', assetId: video }, { type: 'video', assetId: video }, { type: 'audio', assetId: audio }];
  await host.render(useOriginalVideoSources, segments, false, null);
  assert.equal(host.calls.length, 0);
  await host.render(useOriginalVideoSources, segments, true, null);
  assert.deepEqual(host.current.sources[video], { status: 'ready', url: media(video).originalUrl });
  await act(async () => host.current.refresh(video));
  assert.equal(host.current.sources[video].url, media(video, 2).originalUrl);
  await act(async () => { host.current.refresh(video); });
  await host.render(useOriginalVideoSources, segments, false, null);
  assert.equal(host.calls[2].signal.aborted, true);
  await act(async () => late.resolve(Response.json({ assets: [media(video, 3)] })));
  assert.notEqual(host.current.sources[video]?.url, media(video, 3).originalUrl);
  assert.deepEqual(host.calls.map(({ path, body }) => [path, body]),
    Array.from({ length: 3 }, () => [resolvePath, { canvasId, assetIds: [video] }]));
});

test('工作台波形按画布去重轮询同一请求，展示真实峰值，切换到分集隔离请求身份', async t => {
  const host = fixture(t, ({ body }, count) => Response.json({
    jobId: 'job', assetId: body.assetId, state: count === 1 ? 'queued' : 'succeeded', errorCode: null,
    peaks: count === 1 ? null : [0, 0.3, 0.8, 1], durationSeconds: count === 1 ? null : 4,
  }));
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const segment = { assetId: audio, type: 'audio', duration: 4 };
  const segments = [segment, segment, { type: 'image', assetId: 'image' }, { type: 'subtitle' }];
  await host.render(useCompositionWaveforms, segments, null, null);
  assert.equal(host.current.waveforms[audio].status, 'pending');
  await act(async () => t.mock.timers.tick(2000));
  const waveform = host.current.waveforms[audio];
  assert.equal(waveform.status, 'ready');
  assert.deepEqual(waveform.peaks, [0, 0.3, 0.8, 1]);
  assert.match(renderToStaticMarkup(createElement(WaveformDisplay, { waveform, segment })), /aria-label="音频波形"/);
  assert.equal(host.calls.length, 2);
  const { requestId } = host.calls[0].body;
  assert.match(requestId, /^[0-9a-f-]{36}$/);
  for (const { path, method, body } of host.calls) {
    assert.equal(path, '/api/v1/canvases/' + canvasId + '/media-waveforms');
    assert.equal(method, 'POST');
    assert.deepEqual(body, { requestId, assetId: audio });
  }
  await act(async () => store.setState({ canvasId: null }));
  await host.render(useCompositionWaveforms, segments, canvasId, 'episode-draft');
  assert.equal(host.calls.length, 3);
  assert.equal(host.calls[2].path, '/api/v1/drama-projects/' + canvasId + '/media-waveforms');
  assert.notEqual(host.calls[2].body.requestId, requestId);
});

test('分集预览与原画继续使用 dramaProjectId，游客不触发波形请求', async t => {
  const host = fixture(t, () => Response.json({ assets: [media(video)] }));
  store.setState({ canvasId: null });
  const segments = [{ type: 'video', assetId: video }];
  await host.render(useVideoPreview, video, 'drama');
  assert.equal(host.current.data.preview.url, media(video).previewVideoUrl);
  await host.render(useOriginalVideoSources, segments, true, 'drama');
  assert.equal(host.current.sources[video].url, media(video).originalUrl);
  await host.render(useCompositionWaveforms, segments, null, null);
  assert.deepEqual(host.current.waveforms, {});
  assert.deepEqual(host.calls.map(call => call.body), Array.from({ length: 2 }, () => ({ dramaProjectId: 'drama', assetIds: [video] })));
});

test('派生视频的取整尺寸不覆盖源比例，原件几何尚未探测才采用播放器元数据', async t => {
  const host = fixture(t, ({ body }) => {
    const [id] = body.assetIds;
    const asset = media(id);
    if (id === 'unprobed') { asset.width = null; asset.height = null; }
    return Response.json({ assets: [asset] });
  });
  for (const assetId of [video, 'unprobed']) {
    const seg = { type: 'video', id: assetId, assetId, duration: 4, offset: 0, speed: 1 };
    await host.render(CompositionVisualItem, { window: { seg, start: 0, end: 4 }, quality: 'smooth', onStatus() {} });
    const player = Children.toArray(host.current.props.children).find(item => item.type === 'video');
    await act(async () => player.props.onLoadedMetadata({ currentTarget: { videoWidth: 864, videoHeight: 496 } }));
    assert.equal(store.getState().sourceRatios[seg.id], assetId === video ? 1280 / 720 : 864 / 496);
  }
});

test('认证视频使用 materialIds 已授权的预览与原画，不按普通资产读取或请求波形', async t => {
  const materialId = '44444444-4444-4444-8444-444444444444';
  const host = fixture(t, () => Response.json({ assets: [], materials: [{ ...media(video), materialId }] }));
  const [node] = await resolveCanvasDocumentAssets(canvasId,
    [{ id: 'live', type: 'video', data: { asset: { liveMaterialAssetId: materialId } } }], apiResolveCanvasAssetViews);
  assert.equal(node.data.asset.duration_ms, 7437);
  const [seg] = hydrateClipSegments([{ id: 'segment', type: 'video', sourceId: 'live', duration: 4 }],
    [{ sourceId: 'live', key: materialId, asset: node.data.asset }]);
  assert.equal(seg.assetId, undefined);
  assert.equal(seg.liveMaterialAssetId, materialId);
  await host.render(useCompositionWaveforms, [seg], null, null);
  assert.deepEqual(host.current.waveforms, {});
  await host.render(useOriginalVideoSources, [seg], true, null);
  assert.deepEqual(host.current.sources, {});
  for (const quality of ['smooth', 'original']) {
    await host.render(CompositionVisualItem, { window: { seg, start: 0, end: 4 }, quality, onStatus() {} });
    const player = Children.toArray(host.current.props.children).find(item => item.type === 'video');
    assert.equal(player.props.src, quality === 'original' ? media(video).originalUrl : media(video).previewVideoUrl);
  }
  assert.deepEqual(host.calls.map(({ path, body }) => [path, body]),
    [[resolvePath, { canvasId, assetIds: [], materialIds: [materialId] }]]);
});

test('永久视频探测失败只写入对应版本的运行态标记，签名续期成功后清除', async t => {
  const { render, history } = metadataFixture(t);
  const bad = await render('video', '/bad', { asset_id: video });
  Object.assign(bad, { videoWidth: 320, videoHeight: 240, duration: Infinity });
  await act(async () => bad.onloadedmetadata());
  const failed = history.getSnapshot().nodes[0].data.asset;
  assert.deepEqual(failed, { url: '/bad', asset_id: video, clipMetadataError: { key: video, url: '/bad' } });
  const next = await render('video', '/renewed', failed);
  Object.assign(next, { videoWidth: 320, videoHeight: 240, duration: 2.375 });
  await act(async () => next.onloadedmetadata());
  assert.deepEqual(history.getSnapshot().nodes[0].data.asset, {
    url: '/renewed', asset_id: video, width: 320, height: 240, duration_ms: 2375,
  });
  assert.equal(history.getSnapshot().canUndo, false);
});
