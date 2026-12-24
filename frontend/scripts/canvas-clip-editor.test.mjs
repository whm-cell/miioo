import assert from 'node:assert/strict';
import { after, afterEach, test } from 'node:test';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { ReactFlow } from '@xyflow/react';
import { rectTransform, resizeRect, transformRect } from '../src/utils/CompositionTransform.js';
import { createTestViteServer } from './lib/create-test-vite-server.mjs';

const server = await createTestViteServer({ server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom' });
after(() => server.close());
const { useCompositionEditorStore: store, computeVisualWindows } = await server.ssrLoadModule('/src/stores/compositionEditorStore.js');
const { clipSources, linkClip, syncClips } = await server.ssrLoadModule('/src/components/canvas/ClipProject.js');
const { createCanvasNode } = await server.ssrLoadModule('/src/components/canvas/canvasNodeUtils.js');
const { createCanvasHistory } = await server.ssrLoadModule('/src/components/canvas/CanvasHistory.js');
const { readCanvasDocument, serializeCanvasDocument } = await server.ssrLoadModule('/src/components/canvas/CanvasDocument.js');
const { appendClipInput, openClipEditor, placeClipSource } = await server.ssrLoadModule('/src/components/canvas/ClipEditorSession.js');
const { ClipContext } = await server.ssrLoadModule('/src/components/canvas/ClipContext.js');
const { default: ClipCanvasNode } = await server.ssrLoadModule('/src/components/canvas/ClipCanvasNode.jsx');
const { default: ClipWorkspace } = await server.ssrLoadModule('/src/components/canvas/ClipWorkspace.jsx');
const { default: PreviewCanvas } = await server.ssrLoadModule('/src/components/compositionEditor/PreviewCanvas.jsx');
const { default: SubtitleProperties } = await server.ssrLoadModule('/src/components/compositionEditor/SubtitleProperties.jsx');
const { default: VisualSizeControl } = await server.ssrLoadModule('/src/components/compositionEditor/VisualSizeControl.jsx');
const { default: PropsPanel } = await server.ssrLoadModule('/src/components/compositionEditor/PropsPanel.jsx');
const { default: useTimelineShortcuts } = await server.ssrLoadModule('/src/components/compositionEditor/UseTimelineShortcuts.js');
afterEach(() => store.setState(store.getInitialState(), true));

function source(id, type, content) {
  const node = createCanvasNode(type, undefined, id);
  if (type === 'text') node.data.content = content;
  else node.data.asset = { asset_id: crypto.randomUUID(), asset_type: type, url: '/' + id,
    thumbnailUrl: '/' + id + '/thumb', posterUrl: '/' + id + '/poster', duration_ms: 5420, width: 1000, height: 800 };
  return node;
}

function graph(...inputs) {
  let nodes = [createCanvasNode('clip', undefined, 'c'), ...inputs];
  for (const n of inputs) nodes = linkClip(nodes, { source: n.id, target: 'c' });
  return syncClips(nodes);
}

function workspace(t, nodes, save = async () => assert.fail('未请求保存')) {
  const history = createCanvasHistory(nodes);
  const current = () => history.getSnapshot().nodes;
  const inputs = () => clipSources(current(), current()[0]);
  const setNodes = (update, options) => history.setNodes(old => syncClips(update(old)), options);
  const session = openClipEditor({ node: nodes[0], sources: inputs(), canvasId: 'canvas', preview: false, setNodes, save });
  t.after(() => { session.dispose(); history.dispose(); });
  return {
    current, inputs,
    change(update) {
      setNodes(update);
      session.sync(current()[0], inputs());
    },
  };
}

test('卡片优先用首个可见片段的小图，仅图片回退原图，隐藏不影响总时长', () => {
  const nodes = graph(source('late', 'video'), source('hidden', 'video'), source('first', 'video'), source('image', 'image'));
  const { segments, trackSettings } = nodes[0].data.clip;
  segments[0].start = 60;
  Object.assign(segments[1], { start: 0, track: 'V2' });
  Object.assign(segments[2], { start: 4, track: 'V3' });
  Object.assign(segments[3], { start: 1, hidden: true });
  trackSettings.V2 = { hidden: true };
  const markup = () => renderToStaticMarkup(createElement(ClipContext.Provider, { value: { nodes } },
    createElement(ReactFlow, { width: 800, height: 600, nodeTypes: { clip: ClipCanvasNode },
      nodes: [{ ...nodes[0], width: 240, height: 240 }] })));
  const html = markup();
  assert.match(html, /<img [^>]*src="\/first\/poster"/);
  assert.match(html, /预览 1:06/);
  assert.doesNotMatch(html, /<video|<audio|<canvas|流畅优先|剪辑模式.*保存/);
  delete nodes[3].data.asset.posterUrl;
  assert.match(markup(), /<img [^>]*src="\/first\/thumb"/);
  delete nodes[3].data.asset.thumbnailUrl;
  assert.doesNotMatch(markup(), /<img|<video/);
  segments[3].hidden = false;
  const image = nodes[4].data.asset;
  delete image.posterUrl;
  delete image.thumbnailUrl;
  assert.match(markup(), /<img [^>]*src="\/image"/);
  image.preview_url = '/light';
  assert.match(markup(), /<img [^>]*src="\/light"/);
});

test('工作台保留弹窗语义，空工程可选八种预设；卡片预览不挂载编辑工具栏', () => {
  const html = renderToStaticMarkup(createElement(ClipWorkspace, { session: { id: 'c' }, nodes: graph(), canvasId: 'c' }));
  assert.match(html, /role="dialog"[^>]*data-clip-workspace=""/);
  const panel = renderToStaticMarkup(createElement(PropsPanel, { canvasClip: true }));
  assert.deepEqual([...panel.matchAll(/<span>(\d+:\d+)<\/span>/g)].map(match => match[1]),
    ['16:9', '9:16', '4:3', '3:4', '1:1', '3:2', '2:3', '21:9']);
  assert.equal(panel.match(/min-width:74px/g).length, 8);
  assert.match(renderToStaticMarkup(createElement(PropsPanel)), /请从素材库添加素材/);
  assert.doesNotMatch(renderToStaticMarkup(createElement(PreviewCanvas, { onEnded() {} })), /视频播放控制/);
  assert.match(renderToStaticMarkup(createElement(PreviewCanvas)), /视频播放控制/);
});

test('延长首图后保存和重开沿用同轨预览窗口，撤销和重做不改变其他轨道', t => {
  const nodes = graph(source('a', 'image'), source('b', 'image'), source('c', 'image'), source('d', 'audio'));
  const { segments } = nodes[0].data.clip;
  segments[2].track = 'V2';
  segments[2].start = 1;
  const editor = workspace(t, nodes);
  function verify(firstDuration) {
    const preview = computeVisualWindows(store.getState().segments);
    assert.equal(preview.total, firstDuration + 3);
    assert.deepEqual(preview.windows.map(({ seg, start }) => [seg.sourceId, start]),
      [['a', 0], ['c', 1], ['b', firstDuration]]);
    const restored = readCanvasDocument(serializeCanvasDocument(editor.current())).nodes[0].data.clip;
    assert.deepEqual(restored.segments.map(s => s.start), [0, firstDuration, 1, 0]);
    assert.deepEqual(restored.segments.map(s => s.start), store.getState().buildTimeline().map(s => s.start));
    assert.equal(restored.segments[1].start + restored.segments[1].duration, preview.total);
  }
  verify(3);
  store.getState().updateSegment(segments[0].id, { duration: 6 });
  verify(6);
  store.getState().undo();
  verify(3);
  store.getState().redo();
  verify(6);
  store.getState().updateSegment(segments[0].id, { duration: 3 });
  verify(3);
});

test('延长首图后立即分割，下一张图保持在两个分片之后', t => {
  const editor = workspace(t, graph(source('a', 'image'), source('b', 'image')));
  const [first] = store.getState().segments;
  store.getState().updateSegment(first.id, { duration: 6 });
  store.getState().select(first.id);
  store.getState().seek(4);
  store.getState().splitSelected();
  const saved = readCanvasDocument(serializeCanvasDocument(editor.current())).nodes[0].data.clip;
  const expected = [['a', 0, 4], ['a', 4, 2], ['b', 6, 3]];
  assert.deepEqual(saved.segments.map(s => [s.sourceId, s.start, s.duration]), expected);
  assert.deepEqual(computeVisualWindows(store.getState().segments).windows
    .map(({ seg, start }) => [seg.sourceId, start, seg.duration]), expected);
  store.getState().undo();
  assert.deepEqual(editor.current()[0].data.clip.segments.map(s => [s.sourceId, s.start]), [['a', 0], ['b', 6]]);
});

test('重开按编辑顺序保存的画面，字幕操作不改动同轨画面的真实位置和空隙', t => {
  const nodes = graph(source('late', 'image'), source('early', 'image'), source('t', 'text', '字幕'));
  const { segments } = nodes[0].data.clip;
  segments[0].start = 6;
  segments[1].start = 0;
  const editor = workspace(t, nodes);
  placeClipSource(editor.inputs()[2]);
  const saved = readCanvasDocument(serializeCanvasDocument(editor.current())).nodes[0].data.clip;
  assert.deepEqual(saved.segments.map(s => [s.sourceId, s.start]), [['late', 6], ['early', 0], ['t', 0]]);
  const preview = computeVisualWindows(store.getState().segments);
  assert.deepEqual(preview.windows.map(w => [w.seg.sourceId, w.start]), [['early', 0], ['late', 6]]);
  assert.equal(preview.total, 9);
});

test('素材箱按永久标识复用或反向建卡，手动入箱零片段，拖入视频与分离原声各自单步撤销', t => {
  const assetId = crypto.randomUUID();
  const asset = { id: assetId, asset_type: 'video', url: '/source', duration_ms: 1250, width: 1000, height: 800 };
  let nodes = graph();
  nodes = syncClips(appendClipInput(nodes, nodes[0], asset));
  nodes = syncClips(appendClipInput(nodes, nodes[0], { ...asset, url: '/renewed' }));
  assert.equal(nodes.length, 2);
  assert.deepEqual(nodes[0].data.referenceInputs, [{ sourceId: nodes[1].id, slot: 0, manual: true }]);
  assert.deepEqual(nodes[0].data.clip.segments, []);
  const editor = workspace(t, nodes);
  const [input] = editor.inputs();
  placeClipSource(input);
  const [video] = store.getState().segments;
  assert.equal(video.duration, 1.25);
  assert.equal(video.hasAudio !== false, true);
  assert.equal(video.assetId, assetId);
  assert.equal(store.getState().aspectRatio, '5:4');
  store.getState().detachAudio(video.id);
  const [movie, audio] = editor.current()[0].data.clip.segments;
  assert.equal(movie.hasAudio, false);
  assert.equal(audio.sourceId, input.sourceId);
  assert.equal(audio.type, 'audio');
  assert.equal(audio.start, 0);
  assert.equal(audio.duration, video.duration);
  assert.deepEqual(readCanvasDocument(serializeCanvasDocument(editor.current())).nodes[0].data.clip.segments, [movie, audio]);
  store.getState().undo();
  assert.equal(store.getState().segments[0].hasAudio !== false, true);
  store.getState().undo();
  assert.deepEqual(editor.current()[0].data.clip.segments, []);
  assert.equal(editor.current()[0].data.clip.sources[0].key, assetId);
  store.getState().redo();
  placeClipSource(input);
  assert.deepEqual(store.getState().segments.map(s => s.start), [0, 1.25]);
});

test('纯文本按行，SRT、WEBVTT 保留毫秒和多行，整批撤销，不自动固定首个视觉比例', t => {
  const editor = workspace(t, graph(
    source('lines', 'text', ' 第一行\r\n\n第二行 '),
    source('srt', 'text', '1\n00:00:01,250 --> 00:00:03,500\n字幕一\n字幕二\n\n2\n00:00:07,001 --> 00:00:09,234\n结尾'),
    source('vtt', 'text', 'WEBVTT\n\n00:00:00.300 --> 00:00:00.745\n开场'),
    source('bad', 'text', '1\n00:00:07,123 --> 00:00:05,000\n非法'),
  ));
  const [lines, srt, vtt, bad] = editor.inputs();
  assert.deepEqual(store.getState().segments, []);
  placeClipSource(lines);
  assert.deepEqual(store.getState().segments.map(s => [s.start, s.duration, s.text, s.sourceId]),
    [[0, 3, '第一行', 'lines'], [3, 3, '第二行', 'lines']]);
  assert.equal(store.getState().past.length, 1);
  assert.equal(editor.current()[0].data.clip.aspectRatio, undefined);
  placeClipSource(srt);
  const captions = store.getState().segments.slice(-2);
  assert.deepEqual(captions.map(s => [s.start, s.duration, s.text, s.sourceId]),
    [[1.25, 2.25, '字幕一\n字幕二', 'srt'], [7.001, 2.233, '结尾', 'srt']]);
  assert.equal(captions[0].style.fontSize, 48);
  assert.equal(captions[0].track, 'S2');
  assert.equal(store.getState().past.length, 2);
  store.getState().undo();
  assert.equal(editor.current()[0].data.clip.segments.length, 2);
  placeClipSource(vtt);
  assert.equal(store.getState().future.length, 0);
  const trailer = store.getState().segments.at(-1);
  assert.deepEqual([trailer.start, trailer.duration, trailer.text], [0.3, 0.445, '开场']);
  const before = store.getState();
  assert.throws(() => placeClipSource(bad), /非法时间码/);
  assert.equal(store.getState(), before);
  store.getState().undo();
  store.getState().undo();
  assert.deepEqual(editor.current()[0].data.clip.segments, []);
});

test('剪辑改名、重签与保存回显保留当前编辑及撤销栈，撤销恢复最新签名', t => {
  const editor = workspace(t, graph(source('v', 'video')));
  const { segments: [video] } = store.getState();
  store.getState().select(video.id);
  store.getState().setZoom(64);
  store.getState().seek(2);
  store.getState().splitSelected();
  store.getState().requestAspectRatio('3:4');
  store.getState().undo();
  const { selectedId, cursor, dirtyRev } = store.getState();
  editor.change(nodes => nodes.map(n => n.type === 'clip'
    ? { ...n, data: { ...n.data, clip: structuredClone(n.data.clip), label: '新名字' } }
    : { ...n, data: { ...n.data, asset: { ...n.data.asset, url: '/new', thumbnailUrl: '/new-thumb' } } }));
  const state = store.getState();
  assert.deepEqual([state.name, state.selectedId, state.cursor, state.zoom, state.dirtyRev], ['新名字', selectedId, cursor, 64, dirtyRev]);
  assert.deepEqual([state.past.length, state.future.length], [1, 1]);
  assert.ok(state.segments.every(s => s.sourceUrl === '/new'));
  state.redo();
  assert.equal(store.getState().aspectRatio, '3:4');
  assert.ok(store.getState().segments.every(s => s.thumbnailUrl === '/new-thumb'));
  store.getState().undo();
  store.getState().undo();
  assert.equal(store.getState().segments[0].sourceUrl, '/new');
  assert.ok(!JSON.stringify(editor.current()[0].data.clip).includes('/new'));
});

test('换版待探测不重绑旧窗口，已保存的同版本片段可先恢复，新素材不能按三秒拖入', t => {
  const editor = workspace(t, graph(source('v', 'video')));
  const original = store.getState().segments[0];
  const updateAsset = patch => editor.change(nodes => nodes.map(n => n.type === 'video'
    ? { ...n, data: { ...n.data, asset: { ...n.data.asset, ...patch } } } : n));
  updateAsset({ duration_ms: null });
  assert.equal(store.getState().segments[0].duration, original.duration);
  assert.equal(store.getState().segments[0].sourceDuration, null);
  assert.throws(() => placeClipSource(editor.inputs()[0]), /读取素材时长/);
  const replacement = crypto.randomUUID();
  updateAsset({ asset_id: replacement, url: '/different' });
  assert.equal(store.getState().segments[0].assetId, original.assetId);
  updateAsset({ duration_ms: 8123 });
  assert.equal(store.getState().segments[0].assetId, replacement);
  assert.equal(store.getState().segments[0].duration, 8.123);
});

test('字幕失焦还原空白预览，不落盘或产生撤销，合法文本保留首尾空格', async t => {
  const view = host(t);
  const editor = workspace(t, graph(source('line', 'text', '原字幕')));
  placeClipSource(editor.inputs()[0]);
  const before = store.getState();
  let field;
  function Probe() {
    const segment = store(s => s.segments[0]);
    const tree = SubtitleProperties({ segment });
    field = tree.props.children[1].props.children[1].props.children.props;
    return null;
  }
  await view.render(createElement(Probe));
  const editText = async value => {
    await act(async () => field.onChange({ target: { value } }));
    assert.equal(field.value, value);
    await act(async () => field.onBlur({ target: { value } }));
  };
  await editText('  \n\t　');
  assert.equal(field.value, '原字幕');
  assert.deepEqual(store.getState().segments, before.segments);
  assert.equal(store.getState().dirtyRev, before.dirtyRev);
  assert.equal(store.getState().past, before.past);
  assert.equal(editor.current()[0].data.clip.segments[0].text, '原字幕');
  await editText(' 保留空格 ');
  assert.equal(editor.current()[0].data.clip.segments[0].text, ' 保留空格 ');
  assert.equal(store.getState().past.length, before.past.length + 1);
  await act(async () => store.getState().undo());
  assert.equal(field.value, '原字幕');
  await view.render(null);
});

test('画布缩放、拖动和按轴铺满均可存储', t => {
  const manual = { version: 1, mode: 'manual', center_x: -0.1, center_y: 1.9, width: 1.2, height: 1.5 };
  const editor = workspace(t, graph(source('v', 'video')));
  const id = store.getState().segments[0].id;
  const before = store.getState();
  before.previewTransform(id, manual);
  assert.equal(editor.current()[0].data.clip.segments[0].visualTransform, undefined);
  store.getState().commitTransform(before);
  assert.deepEqual(editor.current()[0].data.clip.segments[0].visualTransform,
    { ...manual, center_x: 0, center_y: 1, width: manual.width / manual.height, height: 1 });
  store.getState().updateSegment(id, { visualTransform: { ...manual, width: 2, height: 0.8 } });
  assert.deepEqual(editor.current()[0].data.clip.segments[0].visualTransform,
    { ...manual, center_x: 0, center_y: 1, width: 1, height: 0.4 });
  store.getState().setAspectRatio('16:9');
  store.getState().reportSourceRatio(id, 5 / 4);
  store.getState().fitVisualAxis(id, 'width');
  assert.deepEqual(editor.current()[0].data.clip.segments[0].visualTransform, { version: 1, mode: 'cover' });
  store.getState().fitVisualAxis(id, 'height');
  assert.equal(editor.current()[0].data.clip.segments[0].visualTransform.height, 1);
});

test('首帧从完整显示直接拖出画布，按原始尺寸与对角位置限幅', t => {
  workspace(t, graph(source('v', 'video')));
  const id = store.getState().segments[0].id;
  store.getState().setAspectRatio('16:9');
  store.getState().reportSourceRatio(id, 9 / 16);
  const start = transformRect(undefined, 9 / 16, 1600, 900);
  const next = resizeRect(start, 'nw', -1500, -1000);
  store.getState().previewTransform(id, rectTransform(next, 1600, 900));
  const rect = transformRect(store.getState().segments[0].visualTransform, 9 / 16, 1600, 900);
  for (const key of ['x', 'y', 'width', 'height']) assert.ok(Math.abs(rect[key] - start[key]) < 1e-8);
});

test('画布四角连续外拖等比限幅，宽高或中心先到上限时对角仍固定', t => {
  const editor = workspace(t, graph(source('v', 'video')));
  const id = store.getState().segments[0].id;
  const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-8, a + ' ≠ ' + b);
  for (const handle of ['nw', 'ne', 'sw', 'se']) {
    const west = handle.includes('w'), north = handle.includes('n');
    const oppositeX = r => r.x + (west ? r.width : 0);
    const oppositeY = r => r.y + (north ? r.height : 0);
    for (const x of [0.45, west ? 0.1 : 0.9]) {
      const initial = { version: 1, mode: 'manual', center_x: x, center_y: 0.55, width: 0.4, height: 0.2 };
      store.getState().updateSegment(id, { visualTransform: initial });
      const before = store.getState();
      const start = transformRect(initial, 1.25, 500, 400);
      for (const distance of [250, 900, 1500]) {
        const next = resizeRect(start, handle, west ? -distance : distance, north ? -distance : distance);
        before.previewTransform(id, rectTransform(next, 500, 400));
        const result = store.getState().segments[0].visualTransform;
        const rect = transformRect(result, 1.25, 500, 400);
        near(result.width, x === 0.45 ? 1 : 0.6);
        near(result.width / result.height, 2);
        near(oppositeX(rect), oppositeX(start));
        near(oppositeY(rect), oppositeY(start));
      }
      before.commitTransform(before);
      assert.deepEqual(editor.current()[0].data.clip.segments[0].visualTransform, store.getState().segments[0].visualTransform);
    }
  }
});

test('画布角拖向内缩小时在中心越界前停止，画布外的对角固定不动', t => {
  workspace(t, graph(source('v', 'video')));
  const id = store.getState().segments[0].id;
  const initial = { version: 1, mode: 'manual', center_x: 0.1, center_y: 0.55, width: 0.4, height: 0.2 };
  store.getState().updateSegment(id, { visualTransform: initial });
  const start = transformRect(initial, 1.25, 500, 400);
  for (const factor of [0.75, 0.9]) {
    const next = resizeRect(start, 'se', -start.width * factor, -start.height * factor);
    store.getState().previewTransform(id, rectTransform(next, 500, 400));
    const rect = transformRect(store.getState().segments[0].visualTransform, 1.25, 500, 400);
    assert.ok(Math.abs(rect.x - start.x) < 1e-8);
    assert.ok(Math.abs(rect.y - start.y) < 1e-8);
    assert.ok(Math.abs(rect.width - 100) < 1e-8);
    assert.ok(Math.abs(rect.height - 40) < 1e-8);
  }
});

test('画布裁切铺满显示真实倍率，不能误降至 100%，恢复默认后可按 1% 微调', async t => {
  const view = host(t);
  const editor = workspace(t, graph(source('v', 'video')));
  const id = store.getState().segments[0].id;
  store.getState().setAspectRatio('16:9');
  store.getState().reportSourceRatio(id, 9 / 16);
  store.getState().fitVisualAxis(id, 'width');
  let slider, reset;
  function Probe() {
    const segment = store(s => s.segments[0]);
    const tree = VisualSizeControl({ segment });
    slider = tree.props.children[0];
    reset = tree.props.children[1].props.children[2];
    return null;
  }
  await view.render(createElement(Probe));
  assert.equal(Math.round(slider.props.value), 316);
  assert.equal(slider.props.max, slider.props.value);
  assert.match(renderToStaticMarkup(slider), /aria-label="减少尺寸调整"[^>]*disabled=""/);
  await act(async () => slider.props.onCommit(315));
  assert.equal(editor.current()[0].data.clip.segments[0].visualTransform.mode, 'cover');
  const before = store.getState();
  const cover = transformRect(before.segments[0].visualTransform, 9 / 16, 1600, 900);
  await act(async () => {
    before.previewTransform(id, rectTransform(resizeRect(cover, 'move', 16, 0), 1600, 900));
    before.commitTransform(before);
  });
  assert.equal(store.getState().segments[0].visualTransform.mode, 'cover');
  assert.equal(store.getState().dirtyRev, before.dirtyRev);
  assert.ok(!reset.props.disabled);
  await act(async () => reset.props.onClick());
  assert.equal(slider.props.value, 100);
  assert.equal(slider.props.max, 100);
  assert.doesNotMatch(renderToStaticMarkup(slider), /aria-label="减少尺寸调整"[^>]*disabled=""/);
  await act(async () => slider.props.onCommit(99));
  assert.equal(Math.round(slider.props.value), 99);
  assert.equal(editor.current()[0].data.clip.segments[0].visualTransform.height, 0.99);
  await view.render(null);
});

test('裁切铺满同一手势先进入手动范围再拖回起点，保留原模式和撤销栈', t => {
  const editor = workspace(t, graph(source('v', 'video')));
  const id = store.getState().segments[0].id;
  store.getState().setAspectRatio('16:9');
  store.getState().reportSourceRatio(id, 4 / 3);
  store.getState().fitVisualAxis(id, 'width');
  const before = store.getState();
  const cover = transformRect(before.segments[0].visualTransform, 4 / 3, 800, 450);
  const shrink = rectTransform(resizeRect(cover, 'se', -320, -240), 800, 450);
  before.previewTransform(id, shrink);
  assert.deepEqual(store.getState().segments[0].visualTransform, shrink);
  before.previewTransform(id, rectTransform(cover, 800, 450));
  before.commitTransform(before);
  assert.equal(editor.current()[0].data.clip.segments[0].visualTransform.mode, 'cover');
  assert.equal(store.getState().dirtyRev, before.dirtyRev);
  assert.equal(store.getState().past, before.past);
  before.previewTransform(id, shrink);
  before.commitTransform(before);
  assert.deepEqual(editor.current()[0].data.clip.segments[0].visualTransform, shrink);
  assert.equal(store.getState().past.length, before.past.length + 1);
});

test('分集仍允许跨画面偏移和超过原大小的手动构图', () => {
  const manual = { version: 1, mode: 'manual', center_x: -0.1, center_y: 1.9, width: 1.2, height: 1.5 };
  store.setState({ loaded: true, segments: [{ type: 'video', id: 'v', duration: 1, track: 'V1' }] });
  store.getState().previewTransform('v', manual);
  assert.equal(store.getState().segments[0].visualTransform, manual);
  store.getState().updateSegment('v', { visualTransform: manual });
  assert.equal(store.getState().segments[0].visualTransform, manual);
});

// 让 React 真挂载会话及快捷键监听，宿主只有无 UI 的事件容器，不启动浏览器。
function host(t) {
  const document = Object.assign(new EventTarget(), { getElementById: () => null });
  globalThis.window = Object.assign(new EventTarget(), { document, HTMLIFrameElement: class {} });
  globalThis.document = document;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const root = createRoot(Object.assign(new EventTarget(), { ownerDocument: document, tagName: 'DIV', nodeType: 1 }));
  t.after(async () => {
    await act(async () => root.unmount());
    delete globalThis.window;
    delete globalThis.document;
    delete globalThis.IS_REACT_ACT_ENVIRONMENT;
  });
  return { document, render: child => act(async () => root.render(child)) };
}

test('单次预览借用编辑器，重复渲染和重命名不重置游标，卸载恢复原分集', async t => {
  const view = host(t);
  store.setState({ projectId: 'storyboard', episodeId: 'episode', loaded: true, zoom: 128 });
  const before = store.getState();
  const nodes = graph(source('video', 'video'));
  const render = items => view.render(createElement(ClipWorkspace, {
    session: { id: 'c', preview: true }, nodes: items, canvasId: 'preview-canvas',
    setNodes() { assert.fail('预览不能修改工程'); },
  }));
  await render(nodes);
  assert.equal(store.getState().canvasId, 'preview-canvas');
  assert.equal(store.getState().projectId, null);
  assert.equal(store.getState().playing, true);
  store.getState().seek(2.5);
  await render(nodes.map(n => n.type === 'clip' ? { ...n, data: { ...n.data, label: '改名' } } : n));
  assert.equal(store.getState().cursor, 2.5);
  assert.equal(store.getState().name, '改名');
  await view.render(null);
  assert.equal(store.getState(), before);
});

test('快捷键在工作台生效，保存走画布回调，二级弹窗、忙碌或卸载后不响应', async t => {
  let saves = 0;
  const editor = workspace(t, graph(source('words', 'text', '第一行\n第二行')), async () => { saves++; });
  const view = host(t);
  let nestedDialog = false, busy = false;
  view.document.querySelector = selector => {
    if (!selector.includes('[role="dialog"]')) return null;
    if (!selector.includes('[role="dialog"]:not([data-clip-workspace])')
      || !selector.includes('[aria-modal="true"]:not([data-clip-workspace])')
      || !selector.includes(':not([aria-hidden="true"]')) return {};
    return nestedDialog || (busy && selector.includes('[aria-busy="true"]')) ? {} : null;
  };
  function Timeline() {
    useTimelineShortcuts();
    return null;
  }
  function press(key, modifiers) {
    const event = Object.assign(new Event('keydown', { cancelable: true }), { key, ...modifiers });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  }
  await view.render(createElement(Timeline));
  placeClipSource(editor.inputs()[0]);
  assert.equal(press('z', { metaKey: true }), true);
  assert.equal(store.getState().segments.length, 0);
  assert.equal(press('z', { ctrlKey: true, shiftKey: true }), true);
  assert.equal(store.getState().segments.length, 2);
  assert.equal(press('s', { ctrlKey: true }), true);
  assert.equal(saves, 1);
  nestedDialog = true;
  assert.equal(press('Delete'), false);
  nestedDialog = false;
  busy = true;
  assert.equal(press('s', { metaKey: true }), false);
  busy = false;
  await view.render(null);
  assert.equal(press('z', { metaKey: true }), false);
  assert.equal(saves, 1);
  assert.equal(store.getState().segments.length, 2);
});

test('远端只更新主轨、音量、隐藏和分辨率时，后续本地编辑保持新设置', t => {
  const editor = workspace(t, graph(source('v', 'video')));
  store.getState().select(store.getState().segments[0].id);
  store.getState().seek(2);
  store.getState().splitSelected();
  const updated = {resolution:'720p', mainTracks:{V:'V1',A:null,S:null}, trackSettings:{V1:{volume:0,hidden:true}}};
  editor.change(nodes => nodes.map(n => n.type === 'clip'
    ? {...n,data:{...n.data,clip:{...n.data.clip,...updated}}} : n));
  const state = store.getState();
  assert.equal(state.past.length,0);
  assert.deepEqual(state.trackSettings,updated.trackSettings);
  assert.equal(state.resolution,'720p');
  state.importSubtitles([{text:'验证',start:0,duration:1}]);
  const {resolution,mainTracks,trackSettings} = editor.current()[0].data.clip;
  assert.deepEqual({resolution,mainTracks,trackSettings},updated);
});
test('未指定音量时首次点击可静音', async () => {
  const { default: TrackControls } = await server.ssrLoadModule('/src/components/compositionEditor/TrackControls.jsx');
  const markup = renderToStaticMarkup(createElement(TrackControls,{track:'V1',settings:{excludeGaps:true}}));
  assert.match(markup,/aria-label="静音视频轨道"/);
});

test('外部仅改画幅也清除会还原旧画幅的撤销记录', t => {
  const editor = workspace(t, graph(source('v', 'video')));
  store.getState().select(store.getState().segments[0].id);
  store.getState().seek(2);
  store.getState().splitSelected();
  assert.equal(store.getState().past.length,1);
  editor.change(nodes => nodes.map(n => n.type === 'clip'
    ? {...n,data:{...n.data,clip:{...n.data.clip,aspectRatio:'21:9'}}} : n));
  store.getState().undo();
  assert.equal(store.getState().aspectRatio,'21:9');
  assert.equal(store.getState().segments.length,2);
});

test('工作台仅字幕或空轨可保存但不能导出，有音频后导出走独立入口，退出只保存', async t => {
  const view = host(t);
  const calls = [];
  let header;
  // 运行真实工作台的订阅和事件，宿主不挂载媒体播放器。
  function Probe({ nodes }) {
    const workspace = ClipWorkspace({
      session: { id: 'c' }, canvasId: 'canvas', nodes, setNodes: assert.fail,
      persist: async () => { calls.push('save'); return true; },
      close: () => calls.push('exit'), onExport: async id => calls.push(['export', id]),
    });
    header = workspace.props.children[0];
    return null;
  }
  const buttons = () => header.props.children.slice(2);
  const render = nodes => view.render(createElement(Probe, { nodes }));
  const nodes = graph();
  await render(nodes);
  assert.equal(buttons()[0].props.disabled, false);
  assert.equal(buttons()[1].props.disabled, true);
  const subtitle = graph();
  subtitle[0].data.clip.segments = [{ id: 's', type: 'subtitle', sourceId: null, track: 'S1', text: '旁白', start: 0, duration: 2 }];
  await render(subtitle);
  assert.match(renderToStaticMarkup(buttons()[1]), /disabled=""[^>]*>.*导出视频/);
  await act(async () => buttons()[0].props.onClick());
  await render(graph(source('audio', 'audio')));
  const submit = buttons()[1];
  assert.equal(submit.props.disabled, false);
  await act(async () => submit.props.onClick());
  assert.match(renderToStaticMarkup(header), /已提交导出/);
  await act(async () => buttons()[2].props.onClick());
  assert.deepEqual(calls, ['save', ['export', 'c'], 'save', 'exit']);
  await view.render(null);
});

test('素材箱探测失败项显示失败，禁用拖入与添加，保留断开入口', async t => {
  const view = host(t);
  const video = source('v', 'video');
  const asset = video.data.asset;
  delete asset.duration_ms;
  asset.clipMetadataError = { key: asset.asset_id, url: asset.url };
  let nodes = syncClips(linkClip(graph().concat(video), { source: 'v', target: 'c' }, true));
  let assets;
  function Probe() {
    const panel = ClipWorkspace({ session: { id: 'c' }, canvasId: 'canvas', nodes,
      setNodes: update => { nodes = syncClips(update(nodes)); } });
    assets = panel.props.children[1].props.children.props?.assets;
    return null;
  }
  await view.render(createElement(Probe));
  const html = renderToStaticMarkup(assets);
  assert.match(html, /无法读取时长/);
  assert.doesNotMatch(html, /正在读取时长/);
  const row = assets.props.children[1][0];
  assert.equal(row.props.draggable, false);
  const [, add, remove] = row.props.children;
  assert.equal(add.props.disabled, true);
  remove.props.onClick();
  assert.deepEqual(nodes[0].data.referenceInputs, []);
  assert.equal(nodes[1], video);
});

test('工作台本地视频读一次时长和尺寸，入箱不自动上轨，不再探测远程视频', async t => {
  const view = host(t);
  window.location = new URL('https://app.test');
  const probes = [], calls = [];
  view.document.createElement = kind => ({
    videoWidth: 640, videoHeight: 360, duration: 4.75, removeAttribute() {}, load() {},
    set src(url) { probes.push([kind, url]); queueMicrotask(() => this.onloadedmetadata()); },
  });
  const assetId = crypto.randomUUID();
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push(options.method);
    if (url === '/api/v1/assets/uploads') return Response.json({ assetId, uploadHeaders: {}, uploadUrl: '/put' });
    if (url === '/put') return new Response();
    assert.equal(url, '/api/v1/assets/' + assetId + '/complete');
    return Response.json({ assetId, status: 'ready', contentType: 'video/mp4', originalUrl: '/movie' });
  });
  let nodes = graph(), input;
  function Probe() {
    const panel = ClipWorkspace({ session: { id: 'c' }, canvasId: 'canvas', nodes,
      setNodes: update => { nodes = syncClips(update(nodes)); } });
    const assets = panel.props.children[1].props.children.props?.assets;
    input = assets?.props.children[0].props.children[1];
    return null;
  }
  await view.render(createElement(Probe));
  const file = new File(['file'], 'test.mp4', { type: 'video/mp4' });
  await act(async () => input.props.onChange({ target: { files: [file] } }));
  assert.deepEqual(calls, ['POST', 'PUT', 'POST']);
  assert.deepEqual(probes.map(([kind, url]) => [kind, url.startsWith('blob:')]), [['video', true]]);
  const [source] = clipSources(nodes, nodes[0]);
  assert.deepEqual([source.duration, source.ratio, source.pending], [4.75, '16:9', false]);
  assert.deepEqual(nodes[0].data.clip.segments, []);
});

test('其他剪辑换版失败时可以退回画布处理，真实保存失败仍留在工作台', async t => {
  const view = host(t);
  let header;
  const calls = [];
  function Probe({ nodes }) {
    const panel = ClipWorkspace({ session: { id: 'c' }, canvasId: 'canvas', nodes, setNodes: assert.fail,
      persist: async () => { calls.push('save'); throw new Error('连接中断'); }, close: () => calls.push('exit') });
    header = panel.props.children[0];
    return null;
  }
  const exit = () => act(async () => header.props.children.at(-1).props.onClick());
  const nodes = graph(source('ready', 'audio'));
  await view.render(createElement(Probe, { nodes }));
  await exit();
  assert.deepEqual(calls, ['save']);
  assert.match(renderToStaticMarkup(header), /连接中断/);
  const other = graph(source('v', 'video'));
  other[0].id = 'other';
  const asset = source('v', 'video').data.asset;
  delete asset.duration_ms;
  asset.clipMetadataError = { key: asset.asset_id, url: asset.url };
  other[1].data.asset = asset;
  await view.render(createElement(Probe, { nodes: syncClips(nodes.concat(other)) }));
  await exit();
  assert.deepEqual(calls, ['save', 'exit']);
});
