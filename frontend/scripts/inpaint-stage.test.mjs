import assert from 'node:assert/strict';
import test from 'node:test';
import { act, createElement } from 'react';
import { createTestViteServer } from './lib/create-test-vite-server.mjs';
import { mountMedia } from './lib/media-dom.mjs';

// 真实组件和指针事件。只记录 Node 宿主缺失的 Canvas 2D 指令，不用模拟器判断像素质量。
function canvasRecorder(canvas) {
  const calls = [];
  const context = { calls, globalCompositeOperation: 'source-over' };
  for (const name of ['clearRect', 'drawImage', 'fillRect', 'arc', 'beginPath', 'moveTo', 'lineTo', 'fill', 'stroke']) {
    context[name] = (...args) => calls.push({ name, args, op: context.globalCompositeOperation, color: context.fillStyle });
  }
  context.getImageData = () => ({ data: Uint8Array.of(0, 0, 0, calls.some(c => c.name === 'fill') ? 255 : 0) });
  canvas.getContext = () => context;
  canvas.toDataURL = type => 'data:' + type;
  return context;
}

test('原图坐标涂抹每次只补一段，主题、取消、橡皮擦、撤销及清空分别还原底图和导出', async t => {
  const server = await createTestViteServer({ server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom' });
  t.after(() => server.close());
  const { default: Stage } = await server.ssrLoadModule('/src/components/image-edit/InpaintStage.jsx');
  const media = mountMedia(t);
  const old = { getComputedStyle: globalThis.getComputedStyle, MutationObserver: globalThis.MutationObserver,
    ResizeObserver: globalThis.ResizeObserver };
  t.after(() => Object.assign(globalThis, old));
  let themeReads = 0, themeChanged;
  globalThis.getComputedStyle = () => {
    themeReads++;
    return { getPropertyValue: key => { assert.equal(key, '--color-brand-main'); return themeReads === 1 ? '#123456' : '#abcdef'; } };
  };
  globalThis.MutationObserver = class {
    constructor(refresh) { themeChanged = refresh; }
    observe() {}
    disconnect() {}
  };
  globalThis.ResizeObserver = class {
    constructor(resize) { this.resize = resize; }
    observe(element) { element.clientWidth = element.clientHeight = 100; this.resize(); }
    disconnect() {}
  };
  const create = document.createElement;
  const canvases = [];
  document.createElement = type => {
    const element = create(type);
    if (type === 'canvas') { canvasRecorder(element); canvases.push(element); }
    return element;
  };
  const editorRef = { current: null };
  const committed = [];
  const initial = [{ tool: 'brush', size: 10, points: [{ x: 10, y: 10 }, { x: 15, y: 20 }] }];
  const render = (tool, strokes) => media.render(createElement(Stage, {
    imageUrl: '/original', zoom: 100, brushSize: 10, tool, strokes, editorRef,
    onStroke: stroke => committed.push(stroke), onReady: ready => assert.equal(ready, true),
  }));
  await render('brush', initial);
  const element = media.root.firstChild;
  element.setPointerCapture = element.releasePointerCapture = () => {};
  element.hasPointerCapture = () => true;
  const image = media.all('img')[0];
  image.naturalWidth = image.naturalHeight = 200;
  await media.fire(image, 'load');
  const [preview, base] = canvases.map(c => c.getContext('2d').calls);
  const pointer = (type, x) => act(async () => {
    const event = new Event('pointer' + type, { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'target', { value: element });
    Object.assign(event, { pointerId: 1, button: 0, clientX: x, clientY: 10 });
    for (let n = element; n; n = n.parentNode) n.dispatchEvent(event);
  });
  assert.equal(base.filter(c => c.name === 'stroke').length, 1);
  const count = base.length;
  preview.length = 0;
  await pointer('down', 5);
  for (const x of [10, 15, 20]) await pointer('move', x);
  assert.equal(themeReads, 1);
  assert.equal(base.length, count);
  assert.deepEqual(preview.filter(c => c.name === 'arc').map(c => c.args.slice(0, 3)), [[10, 20, 10]]);
  assert.deepEqual(preview.filter(c => c.name === 'moveTo').map(c => c.args), [[10, 20], [20, 20], [30, 20]]);
  assert.deepEqual(preview.filter(c => c.name === 'lineTo').map(c => c.args), [[20, 20], [30, 20], [40, 20]]);
  assert.ok(!preview.some(c => c.name === 'clearRect' || c.name === 'drawImage'));
  await pointer('up', 20);
  assert.equal(committed[0].points.length, 4);
  const strokes = [...initial, committed[0]];
  await render('eraser', strokes);
  const beforeErase = base.length;
  themeChanged();
  assert.equal(themeReads, 2);
  assert.equal(preview.at(-1).color, '#abcdef');
  await pointer('down', 12);
  await pointer('move', 14);
  assert.equal(preview.at(-1).op, 'destination-out');
  await pointer('cancel', 14);
  assert.equal(preview.findLast(c => c.name === 'drawImage').args[0], canvases[1]);
  assert.equal(base.length, beforeErase);
  assert.equal(committed.length, 1);
  await pointer('down', 12);
  await pointer('up', 12);
  await render('brush', [...strokes, committed[1]]);
  assert.equal(base.at(-1).op, 'destination-out');
  assert.equal(editorRef.current.exportMask(), 'data:image/png');
  const output = canvases.at(-1);
  assert.deepEqual([output.width, output.height], [200, 200]);
  const [fill, subtract] = output.getContext('2d').calls;
  assert.equal(fill.name, 'fillRect');
  assert.equal(fill.color, '#000');
  assert.equal(subtract.op, 'destination-out');
  assert.equal(subtract.args[0], canvases[1]);
  await render('brush', initial);
  assert.equal(base.at(-1).op, 'source-over');
  base.length = 0;
  await render('brush', []);
  assert.deepEqual(base.map(c => c.name), ['clearRect']);
  assert.equal(editorRef.current.exportMask(), null);
  assert.equal(themeReads, 2);
});
