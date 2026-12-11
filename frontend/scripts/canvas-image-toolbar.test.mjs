import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { hookFixture } from './lib/workbench-hook-harness.mjs';
import { canvasImageEditCard } from '../src/components/canvas/CanvasImageEdits.js';
import { EDIT_MODE_LABELS, OUTPAINT_SCENE, SMART_UPSCALE_SCENE } from '../src/utils/MediaEditPolicy.js';
import { IMAGE_EDIT_SCENES, isUnsupportedScene } from '../src/utils/ProviderModelMessages.js';
import * as parameters from '../src/utils/WorkbenchParameters.js';
import { transformWithOxc } from 'vite';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const toolbar = read('../src/components/canvas/CanvasNodeToolbar.jsx')
  .replace(/^import .+\n/gm, '').replace('export default function ', 'function ');
const { code } = await transformWithOxc(toolbar, 'CanvasNodeToolbar.jsx', { jsx: { runtime: 'classic' } });
const environment = Object.fromEntries(['Copy', 'Download', 'Maximize2', 'Pencil', 'ChevronDown', 'CanvasToolbarSurface',
  'CanvasToolbarButton', 'ImageEditIcon', 'VideoEditIcon'].map((name) => [name, name]));
Object.assign(environment, { IMAGE_EDIT_SCENES, isUnsupportedScene, EDIT_MODE_LABELS });
environment.React = { createElement: (type, props, ...children) => ({ type, props, children }) };
const render = new Function(...Object.keys(environment), code + '\nreturn CanvasNodeToolbar;')(...Object.values(environment));
const actions = (item) => Array.isArray(item) ? item.flatMap(actions) : item?.type === 'CanvasToolbarButton' ? [item] : actions(item?.children ?? []);
const asset = { asset_type: 'image', url: '/image' };
const model = (metadata) => ({ modelRef: 'canvas-image', image: {
  parameters: { allowedAspectRatios: [], allowedSizes: null, defaultSize: null, maxN: 1, maxReferenceImages: 2 },
  adaptation: { metadata: { image: metadata } },
} });
const geometry = { unit: 'pixels', edges: ['left', 'top', 'right', 'bottom'] };
const imageButtons = (props = {}) => actions(render({ nodeType: 'image', asset, ...props }));
const available = { available: true };
const allScenes = { 'image.inpaint': available, [SMART_UPSCALE_SCENE]: available, [OUTPAINT_SCENE]: available };

test('图片工具栏随可用操作变化，按自身宽度和反向缩放定位到卡片中心', () => {
  const layout = read('../src/components/canvas/canvas-nodes.css');
  const surface = read('../src/components/canvas/CanvasToolbarSurface.css');
  const shell = read('../src/components/canvas/CanvasNodeShell.jsx');
  const positioning = layout.match(/\.canvas-node__toolbar-scale \{([^}]*)\}/)?.[1];
  assert.equal(imageButtons().length, 5);
  assert.equal(imageButtons({ imageEditScenes: allScenes }).length, 9);
  assert.match(surface, /\.canvas-node__toolbar \{[^}]*width: max-content;/);
  assert.match(positioning, /left: 50%;[^}]*width: max-content;/);
  assert.match(positioning, /transform: translateX\(-50%\) scale\(var\(--canvas-inverse-zoom, 1\)\)/);
  assert.match(positioning, /transform-origin: top center;/);
  assert.match(shell, /'--canvas-inverse-zoom': 1 \/ \(data\?\.viewportZoom \|\| 1\)/);
});

test('图片与文本共用四态颜色，禁用不叠加透明度，多机位使用新路径并继承颜色', () => {
  const css = read('../src/components/canvas/CanvasToolbarSurface.css');
  for (const nodeType of ['image', 'text']) {
    const tree = render({ nodeType, asset, content: '文本' });
    assert.equal(tree.type, 'CanvasToolbarSurface');
    assert.equal(tree.props.className, 'canvas-node__toolbar--content');
  }
  assert.match(css, /\.canvas-node__toolbar-button \{[^}]*color: var\(--color-white-80\)/);
  assert.match(css, /:hover:not\(:disabled\) \{[^}]*color: var\(--color-text-primary\)/);
  assert.match(css, /:active:not\(:disabled\) \{[^}]*color: var\(--color-white-60\)/);
  assert.match(css, /\.canvas-node__toolbar-button:disabled \{ color: var\(--color-white-40\); opacity: 1;/);
  assert.match(css, /\.canvas-node__toolbar-icon \{ color: inherit !important;/);
  const icons = read('../src/components/image-edit/ImageEditIcon.jsx');
  const multi = icons.slice(icons.indexOf('"多机位":'), icons.indexOf('"局部重绘":'));
  assert.ok(multi.includes('stroke="currentColor"'));
  assert.ok(multi.includes('M8 8V4M8 8L4.5 10.021M8 8L11.5 10.021'));
  assert.equal((multi.match(/<path /g) || []).length, 7);
});

test('图片工具栏按开放场景显示操作，保留裁剪、翻转和快捷入口', () => {
  const calls = [];
  const buttons = (props) => imageButtons({ ...props, onAction: (key) => calls.push(key) });
  const labels = (items) => items.map(({ props }) => props.label);
  assert.deepEqual(labels(buttons()), ['更多', '裁剪', '翻转', '下载', '查看']);
  assert.deepEqual(labels(buttons({ imageEditScenes: { [OUTPAINT_SCENE]: { available: false } } })),
    ['更多', '裁剪', '翻转', '下载', '查看']);
  assert.deepEqual(labels(buttons({ imageEditScenes: { [OUTPAINT_SCENE]: available } })), ['扩图', '更多', '裁剪', '翻转', '下载', '查看']);
  const enabled = buttons({ imageEditScenes: allScenes });
  assert.deepEqual(labels(enabled), ['智能超清', '局部重绘', '消除笔', '扩图', '更多', '裁剪', '翻转', '下载', '查看']);
  enabled.find(({ props }) => props.label === '扩图').props.onClick();
  assert.deepEqual(calls, ['扩图']);
});

test('重绘、消除笔、智能超清与扩图分别跟随同一次目录的场景状态', async () => {
  const capable = model({ modes: ['generate', 'edit', 'outpaint'], mask: { format: 'png' }, geometry });
  const generateOnly = model({ modes: ['generate'], async: { operations: ['generate'], maxQueries: 6, maxAgeSeconds: 60 } });
  const supportedSizes = ['4K'];
  let directory;
  const reads = [];
  const hook = await hookFixture('../../src/components/canvas/UseCanvasMediaControls.js', 'useCanvasMediaControls', {
    ...parameters, useMemo: compute => compute(), useCreationParamsState: () => ({}),
    useWorkbenchVideoCapabilities: () => ({}), useWorkbenchModelDirectory(type, active) {
      assert.equal(type, 'image');
      assert.equal(active, true);
      reads.push(type);
      return directory;
    },
  });
  const visible = (row, scenes) => {
    directory = { models: row ? [row] : [], defaultModel: row, scenes };
    const previous = reads.length;
    const { capabilities, imageEditScenes, requestModel } = hook.render('image', undefined, undefined, true);
    assert.deepEqual(reads.slice(previous), ['image']);
    assert.strictEqual(requestModel, row?.modelRef);
    if (row === capable) {
      assert.deepEqual(capabilities.operations, ['generate', 'edit', 'outpaint']);
      assert.equal(capabilities.allowMaskPng, true);
      assert.equal(capabilities.allowOutpaintGeometry, true);
    }
    assert.strictEqual(imageEditScenes, scenes);
    return imageButtons({ imageEditScenes }).map(item => item.props.label);
  };
  for (const scenes of [undefined,
    ...['SCENE_NOT_ENABLED', 'SCENE_MODEL_UNAVAILABLE', 'PROVIDER_NOT_CONFIGURED', 'PROVIDER_DISABLED', 'PROVIDER_AUTH_REJECTED']
      .map(reason => ({ 'image.inpaint': { available: false, reason }, [SMART_UPSCALE_SCENE]: { available: false, reason }, [OUTPAINT_SCENE]: { available: false, reason } })),
  ]) {
    assert.deepEqual(visible(capable, scenes), ['更多', '裁剪', '翻转', '下载', '查看']);
  }
  for (const row of [generateOnly, null]) {
    assert.deepEqual(visible(row, { 'image.inpaint': { available: true } }),
      ['局部重绘', '消除笔', '更多', '裁剪', '翻转', '下载', '查看']);
    assert.deepEqual(visible(row, { [SMART_UPSCALE_SCENE]: { available: true, supportedSizes } }),
      ['智能超清', '更多', '裁剪', '翻转', '下载', '查看']);
    assert.deepEqual(visible(row, { [OUTPAINT_SCENE]: { available: true } }),
      ['扩图', '更多', '裁剪', '翻转', '下载', '查看']);
  }
  hook.unmount();
});

test('自定义服务商不可用原因保留对应编辑按钮，点击通过图片编辑入口处理', () => {
  const calls = [];
  const unsupported = { available: false, reason: 'SCENE_CUSTOM_PROVIDER_UNSUPPORTED' };
  for (const [key, expected] of [
    ['image.inpaint', ['局部重绘', '消除笔']],
    [SMART_UPSCALE_SCENE, ['智能超清']],
    [OUTPAINT_SCENE, ['扩图']],
  ]) {
    const buttons = imageButtons({
      imageEditScenes: { [key]: unsupported },
      onAction: (label) => calls.push(label),
    });
    assert.deepEqual(buttons.map(({ props }) => props.label), [...expected, '更多', '裁剪', '翻转', '下载', '查看']);
    for (const button of buttons.slice(0, expected.length)) {
      assert.equal(button.props.disabled, false);
      button.props.onClick();
    }
  }
  assert.deepEqual(calls, ['局部重绘', '消除笔', '智能超清', '扩图']);
});

test('顶部操作图标统一使用 18px，更多箭头和图片详情页默认使用 16px', () => {
  const menuAnchors = [];
  const rect = { left: 5, bottom: 10 };
  const images = imageButtons({ imageEditScenes: { [OUTPAINT_SCENE]: available }, moreOpen: true, onMore: anchor => menuAnchors.push(anchor) });
  const videos = actions(render({ nodeType: 'video', asset: { asset_type: 'video', url: '/video' } }));
  for (const [items, label, icon] of [
    [images, '扩图', 'ImageEditIcon'], [videos, '剪辑', 'VideoEditIcon'],
    [images, '下载', 'Download'], [images, '查看', 'Maximize2'],
  ]) {
    const button = items.find(({ props }) => props.label === label);
    assert.equal(button.children.find(({ type }) => type === icon)?.props.size, 18);
  }
  const more = images.find(({ props }) => props.label === '更多');
  assert.equal(more.children.find(({ type }) => type === 'ChevronDown')?.props.size, 16);
  assert.equal(more.props['aria-haspopup'], 'menu');
  assert.equal(more.props['aria-expanded'], true);
  more.props.onClick({ currentTarget: { getBoundingClientRect: () => rect } });
  assert.deepEqual(menuAnchors, [rect]);

  const detail = read('../src/components/ImageDetailModal.jsx');
  const icons = read('../src/components/image-edit/ImageEditIcon.jsx');
  assert.match(icons, /function ImageEditIcon\(\{ label, size = 16 \}\)/);
  assert.doesNotMatch(detail, /<ImageEditIcon[^>]+size=/);
  const selection = read('../src/components/canvas/CanvasSelectionToolbar.jsx');
  assert.ok(selection.includes('<Icon size={18}'));
  assert.ok(selection.includes('<Download size={18}'));
  assert.ok(selection.includes('<Trash2 size={18}'));
});

test('详情与画布使用同一图标组件且图标继承状态颜色', () => {
  const icons = readFileSync(new URL('../src/components/image-edit/ImageEditIcon.jsx', import.meta.url), 'utf8');
  const detail = readFileSync(new URL('../src/components/ImageDetailModal.jsx', import.meta.url), 'utf8');
  assert.equal((detail.match(/<ImageEditIcon label=/g) || []).length, 7);
  assert.ok(!icons.includes('#FFFFFFCC'));
  assert.ok(icons.includes('color="currentColor"'));
});

test('编辑适配优先原图且不使用节点编号伪造资产编号', () => {
  const card = canvasImageEditCard({ url: '/preview.png', original_url: '/original.png', asset_id: 'asset-1' });
  assert.equal(card.imageUrl, '/original.png');
  assert.equal(card.asset_id, 'asset-1');
  assert.equal(canvasImageEditCard({ url: '/local.png' }).creationAssetId, undefined);
});
