import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('图片与视频超清仅默认态共用亮度补偿', () => {
  const css = read('src/components/canvas/canvas-nodes.css');
  const selector = (type) => `.canvas-node[data-node-type='${type}'] .canvas-node__toolbar-button[aria-label='智能超清']:not(:hover):not(:active):not(:disabled) svg`;
  assert.ok(css.includes(`${selector('image')},\n${selector('video')} { opacity: 0.75; }`));
});


test('视频音频共用固定尺寸定位与工具栏，视频编辑限制真实媒体类型', () => {
  const toolbar = read('src/components/canvas/CanvasNodeToolbar.jsx');
  assert.ok(toolbar.includes("const VIDEO_ACTIONS = ['选帧', '剪辑']"));
  assert.ok(toolbar.includes("asset?.asset_type !== 'video'"));
  assert.ok(toolbar.includes('<VideoEditIcon label={label} size={18} />'));
  const css = read('src/components/canvas/canvas-nodes.css');
  const sharedStyles = read('src/components/canvas/CanvasToolbarSurface.css');
  assert.match(sharedStyles, /width: max-content; padding: 0 16px;/);
  assert.match(sharedStyles, /gap: 8px;/);
  assert.doesNotMatch(css, /toolbar \{ width: \d+px/);

});

test('图标由详情与画布复用，颜色继承四态规则', () => {
  assert.ok(read('src/components/CreationVideoDetailModal.jsx').includes('<VideoEditIcon label="剪辑" />'));
  assert.doesNotMatch(read('src/components/video-edit/VideoEditIcon.jsx'), /#[A-Fa-f0-9]{6}/);
});
