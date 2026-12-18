import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { hookFixture } from './lib/workbench-hook-harness.mjs';
import { workbenchGeometry } from '../src/components/image-edit/ImageEditPixels.js';
import { validateExpansion } from '../src/utils/MediaEditPolicy.js';

// 直接检查组件中的纯计算函数，无需浏览器或额外测试运行器。
const source = readFileSync(new URL('../src/components/image-edit/OutpaintModal.jsx', import.meta.url), 'utf8');
const start = source.indexOf('function getAreaLimitWidth(');
const end = source.indexOf('function getDisplayState(', start);
assert.ok(start >= 0 && end > start);
const getAreaLimitWidth = new Function(`${source.slice(start, end)}; return getAreaLimitWidth;`)();
const resizeStart = source.indexOf('function getNextCanvas(');
const resizeEnd = source.indexOf('function RatioButton(', resizeStart);
assert.ok(resizeStart >= 0 && resizeEnd > resizeStart);
const getNextCanvas = new Function(`${source.slice(resizeStart, resizeEnd)}; return getNextCanvas;`)();

function close(actual, expected) {
  assert.ok(Math.abs(actual - expected) < 1e-8, `${actual} != ${expected}`);
}

for (const [width, height] of [[948, 1659], [1659, 948], [1000, 1000]]) {
  test(`原比例 ${width}x${height}：默认框合法，面积上限为三倍`, () => {
    const ratio = width / height;
    const maximum = getAreaLimitWidth(ratio, { width, height });
    assert.ok(maximum > width * 1.5);
    close(maximum, width * Math.sqrt(3));
    close(maximum ** 2 / ratio / (width * height), 3);
  });
}

test('显示图片缩放后，上限同比变化', () => {
  const ratio = 948 / 1659;
  const base = getAreaLimitWidth(ratio, { width: 948, height: 1659 });
  for (const zoom of [0.5, 0.9, 1.1, 2, 4]) {
    close(getAreaLimitWidth(ratio, { width: 948 * zoom, height: 1659 * zoom }), base * zoom);
  }
});

test('固定比例保留面积上限和既有宽度因子限制', () => {
  for (const ratio of [16 / 9, 9 / 16, 4 / 3, 3 / 4, 1]) {
    const width = getAreaLimitWidth(ratio, { width: 948, height: 1659 });
    close(width, Math.min(948 * 3, Math.sqrt(3 * ratio * 948 * 1659)));
    assert.ok(width ** 2 / ratio <= 3 * 948 * 1659 + 1e-8);
  }
});

test('八方向向内越过最小边界时保持尺寸并标记裁剪提示', () => {
  for (const [handle, dx, dy] of [
    ['e', -100, 0], ['w', 100, 0], ['n', 0, 100], ['s', 0, -100],
    ['ne', -100, 100], ['nw', 100, 100], ['se', -100, -100], ['sw', 100, -100],
  ]) {
    const next = getNextCanvas({ width: 150 }, handle, dx, dy, 1, 100, 200);
    assert.deepEqual(next.canvas, { width: 100, height: 100 });
    assert.equal(next.crossedMinimum, true);
    assert.equal(next.reachedMaximum, false);
  }
});

test('恰好贴边、静止和向外拖动不标记裁剪提示', () => {
  for (const [width, dx] of [[150, -25], [100, 0], [100, 10], [150, 100]]) {
    assert.equal(getNextCanvas({ width }, 'e', dx, 0, 1, 100, 200).crossedMinimum, false);
  }
  assert.equal(getNextCanvas({ width: 100 }, 'e', -1, 0, 1, 100, 200).crossedMinimum, true);
});

async function outpaint(t, workbench) {
  const path = '../../src/components/image-edit/OutpaintModal.jsx';
  const node = {
    clientWidth: 900, clientHeight: 600,
    getBoundingClientRect: () => ({ width: 900, height: 600 }),
    addEventListener(name, handler) { this[name] = handler; },
    removeEventListener(name) { delete this[name]; },
  };
  let preview, load, changeRatio, submit, saved, handle;
  const environment = {
    element(type, props, ...children) {
      if (props?.className === 'outpaint-stage') props.ref.current = node;
      if (props?.className === 'outpaint-image-loader') load = props.onLoad;
      if (props?.className === 'outpaint-handle handle-e') handle = props;
      if (type.name === 'OutpaintStage') preview = props;
      if (type.name === 'RatioButton') changeRatio = props.onClick;
      if (type === 'footer') submit = props.onSubmit;
      return { type, props, children };
    },
    OriginalRatioIcon: 'icon', RatioIcon: 'icon', TextField: 'prompt', ImageEditChrome: 'chrome',
    ImageEditComparison: 'comparison', ImageEditFooter: 'footer',
    ResizeObserver: class { observe() {} disconnect() {} },
    useImageEditSubmission: () => ({ comparison: {}, submit: options => { saved = options; } }),
    showGlobalToast: message => assert.fail(message), workbenchGeometry, validateExpansion,
  };
  const modal = await hookFixture(path, 'OutpaintModal', environment);
  const stage = await hookFixture(path, 'OutpaintStage', environment);
  t.after(() => { stage.unmount(); modal.unmount(); });
  const render = () => modal.render({ card: { imageUrl: '/test.png' }, onSave: { workbench } });
  render();
  load({ currentTarget: { naturalWidth: 1000, naturalHeight: 1000 } });
  function refresh() {
    render();
    stage.render(preview);
    render(); // 应用缩放 effect 收敛后的编辑框。
    return stage.render(preview);
  }
  refresh();
  return {
    zoomOut(count) {
      for (let i = 0; i < count; i++) {
        node.wheel({ deltaY: 1, preventDefault() {} });
        refresh();
      }
      return preview.imageZoom;
    },
    ratio(value) { changeRatio(value); refresh(); },
    shrink() {
      const event = { button: 0, pointerId: 1, clientX: 0, clientY: 0,
        preventDefault() {}, stopPropagation() {}, currentTarget: { setPointerCapture() {}, hasPointerCapture: () => false } };
      handle.onPointerDown(event);
      handle.onPointerMove({ ...event, clientX: -12 });
      handle.onPointerUp(event);
      refresh();
    },
    width: () => preview.canvas.width,
    save() { saved = null; submit(); return saved.geometry; },
  };
}

test('工作台滚轮缩到 0.5 后按显示尺寸收缩，仍能向内拖动并提交有效像素边距', async t => {
  const editor = await outpaint(t, true);
  close(editor.zoomOut(7), 0.5);
  close(editor.width(), 500 * Math.sqrt(3));
  const before = editor.save();
  assert.deepEqual(before, { left: 366, right: 366, top: 366, bottom: 366 });
  editor.shrink();
  const after = editor.save();
  assert.ok(after.left > 0 && after.left < before.left);
});

test('工作台 16:9 缩到 0.729 后可提交，切换比例无需再滚动', async t => {
  const editor = await outpaint(t, true);
  editor.ratio(16 / 9);
  close(editor.zoomOut(3), 0.729);
  const wide = editor.save();
  assert.ok(wide.left > 0);
  editor.shrink();
  assert.ok(editor.save().left < wide.left);
  editor.ratio(9 / 16);
  const tall = editor.save();
  assert.ok(tall.top > 0);
  editor.shrink();
  assert.ok(editor.save().top < tall.top);
  editor.ratio(null);
  assert.ok(editor.save().left > 0);
});

test('普通画布保留未缩放原图的最小框和切换比例语义', async t => {
  const editor = await outpaint(t, false);
  editor.zoomOut(7);
  close(editor.width(), 1000);
  editor.ratio(16 / 9);
  close(editor.width(), 1000 * 16 / 9);
  assert.equal(editor.save().left, 389);
});
