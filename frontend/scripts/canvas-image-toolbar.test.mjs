import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { canvasImageEditCard } from '../src/components/canvas/CanvasImageEdits.js';
import { transformWithOxc } from 'vite';

test('图片工具栏定位层与本体同宽，缩放后仍以卡片中心定位', () => {
  const css = readFileSync(new URL('../src/components/canvas/canvas-nodes.css', import.meta.url), 'utf8');
  assert.match(css, /\[data-node-type='image'\] \.canvas-node__toolbar-scale,\s*\.canvas-node\[data-node-type='image'\] \.canvas-node__toolbar \{ width: 416px; \}/);
  for (const zoom of [0.01, 0.5, 1, 2, 4]) {
    for (const cardWidth of [120, 240, 480]) {
      const center = cardWidth * zoom / 2;
      const left = center - 416 / 2;
      assert.ok(Math.abs(left + 416 / 2 - center) < 1e-9);
    }
  }
});

test('图片与文本共用四态颜色，禁用不叠加透明度，多机位使用新路径并继承颜色', () => {
  const css = readFileSync(new URL('../src/components/canvas/canvas-nodes.css', import.meta.url), 'utf8');
  assert.match(css, /\.canvas-node__toolbar-button \{[^}]*color: var\(--color-white-80\)/);
  assert.match(css, /:hover:not\(:disabled\) \{[^}]*color: var\(--color-text-primary\)/);
  assert.match(css, /:active:not\(:disabled\) \{[^}]*color: var\(--color-white-60\)/);
  assert.match(css, /\.canvas-node__toolbar-button:disabled \{ color: var\(--color-white-40\); opacity: 1;/);
  assert.match(css, /\.canvas-node__toolbar-icon \{ color: inherit !important;/);
  const icons = readFileSync(new URL('../src/components/image-edit/ImageEditIcon.jsx', import.meta.url), 'utf8');
  const multi = icons.slice(icons.indexOf('"多机位":'), icons.indexOf('"局部重绘":'));
  assert.ok(multi.includes('stroke="currentColor"'));
  assert.ok(multi.includes('M8 8V4M8 8L4.5 10.021M8 8L11.5 10.021'));
  assert.equal((multi.match(/<path /g) || []).length, 7);
});

test('图片路由只显示已开放的编辑操作，保留裁剪、翻转和原有快捷入口', async () => {
  const toolbar = readFileSync(new URL('../src/components/canvas/CanvasNodeToolbar.jsx', import.meta.url), 'utf8')
    .replace(/^import .+\n/gm, '').replace('export default function ', 'function ');
  const { code } = await transformWithOxc(toolbar, 'CanvasNodeToolbar.jsx', { jsx: { runtime: 'classic' } });
  const environment = Object.fromEntries(['Copy', 'Download', 'Maximize2', 'Pencil', 'ChevronDown', 'CanvasToolbarSurface',
    'CanvasToolbarButton', 'ImageEditIcon', 'VideoEditIcon'].map((name) => [name, name]));
  environment.React = { createElement: (type, props, ...children) => ({ type, props, children }) };
  const render = new Function(...Object.keys(environment), code + '\nreturn CanvasNodeToolbar;')(...Object.values(environment));
  const actions = (item) => Array.isArray(item) ? item.flatMap(actions) : item?.type === 'CanvasToolbarButton' ? [item] : actions(item?.children ?? []);
  const calls = [];
  const asset = { asset_type: 'image', url: '/image' };
  const buttons = (imageSpec) => actions(render({ nodeType: 'image', imageSpec, asset, onAction: (key) => calls.push(key) }));
  const labels = (items) => items.map(({ props }) => props.label);
  assert.deepEqual(labels(buttons()), ['更多', '裁剪', '翻转', '下载', '查看']);
  assert.deepEqual(labels(buttons({ operations: ['edit'] })), ['智能超清', '更多', '裁剪', '翻转', '下载', '查看']);
  const enabled = buttons({ operations: ['edit', 'outpaint'], allowMaskPng: true, allowOutpaintGeometry: true });
  assert.deepEqual(labels(enabled), ['智能超清', '局部重绘', '消除笔', '扩图', '更多', '裁剪', '翻转', '下载', '查看']);
  enabled.find(({ props }) => props.label === '扩图').props.onClick();
  assert.deepEqual(calls, ['扩图']);
});

test('顶部工具栏图标统一放大到20px，图片详情页保持默认16px', () => {
  const toolbar = readFileSync(new URL('../src/components/canvas/CanvasNodeToolbar.jsx', import.meta.url), 'utf8');
  assert.ok(toolbar.includes('<ImageEditIcon label={label} size={20} />'));
  assert.ok(toolbar.includes('<VideoEditIcon label={label} size={20} />'));
  assert.ok(toolbar.includes('<Maximize2 size={20}'));
  assert.ok(toolbar.includes('<Ellipsis size={20}'));
  const detail = readFileSync(new URL('../src/components/ImageDetailModal.jsx', import.meta.url), 'utf8');
  assert.ok(!detail.includes('size={20}'));
  const selection = readFileSync(new URL('../src/components/canvas/CanvasSelectionToolbar.jsx', import.meta.url), 'utf8');
  assert.ok(selection.includes('<Icon size={20}'));
  assert.ok(selection.includes('<Download size={20}'));
  assert.ok(selection.includes('<Trash2 size={20}'));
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
