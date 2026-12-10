import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { transformWithOxc } from 'vite';
import { supportsCanvasImageEdit } from '../src/components/canvas/CanvasExecutionParams.js';
import { EDIT_MODE_LABELS } from '../src/utils/MediaEditPolicy.js';

const readSource = (name) => readFile(new URL(`../src/components/canvas/${name}`, import.meta.url), 'utf8');
const toolbar = await readSource('CanvasNodeToolbar.jsx');
const shell = await readSource('CanvasNodeShell.jsx');
const textNode = await readSource('TextCanvasNode.jsx');
const actions = await readSource('UseCanvasNodeActions.js');
const presence = await readSource('CanvasCreationPresence.jsx');
const styles = await readSource('canvas-nodes.css') + await readSource('CanvasToolbarSurface.css');
const button = await readSource('CanvasToolbarButton.jsx');

const element = (type, props, ...children) => ({ type, props: props ?? {}, children });
async function component(name, source, imports) {
  const jsx = source.replace(/^import .+\n/gm, '').replace('export default function ', 'function ');
  const { code } = await transformWithOxc(jsx, name + '.jsx', { jsx: { runtime: 'classic', pragma: 'element' } });
  return new Function('element', ...Object.keys(imports), code + '\nreturn ' + name)(element, ...Object.values(imports));
}

function descendants(node, predicate) {
  if (Array.isArray(node)) return node.flatMap(child => descendants(child, predicate));
  if (!node || typeof node !== 'object') return [];
  return [...(predicate(node) ? [node] : []), ...descendants(node.children, predicate)];
}

const toolbarComponents = ['Copy', 'Download', 'Maximize2', 'Pencil', 'ChevronDown', 'CanvasToolbarSurface', 'CanvasToolbarButton', 'ImageEditIcon', 'VideoEditIcon'];
const Toolbar = await component('CanvasNodeToolbar', toolbar, {
  ...Object.fromEntries(toolbarComponents.map(name => [name, name])), supportsCanvasImageEdit, EDIT_MODE_LABELS,
});

test('上下间距均位于反向缩放层内，固定为8屏幕像素', () => {
  assert.match(styles, /\.canvas-node__toolbar-scale \{[^}]*top: 24px;[^}]*scale\(var\(--canvas-inverse-zoom, 1\)\) translateY\(calc\(-100% - 32px\)\)/);
  assert.match(styles, /\.canvas-creation-scale \{[^}]*padding-top: 8px;[^}]*scale\(var\(--canvas-inverse-zoom, 1\)\)/);
  assert.match(styles, /\.canvas-creation-panel \{[^}]*margin-top: 0;/);
  for (const zoom of [0.01, 0.5, 1, 1.5, 2, 4]) {
    const inverseZoom = 1 / zoom;
    const toolbarBottom = 24 * zoom + (-42 - 32 + 42) * inverseZoom * zoom;
    const headerTop = 24 * zoom - 24;
    assert.ok(Math.abs(headerTop - toolbarBottom - 8) < 1e-9);
    assert.ok(Math.abs(8 * inverseZoom * zoom - 8) < 1e-9);
  }
});

test('标题随画布缩放，宽度匹配卡片并保留省略', async () => {
  const header = await readSource('CanvasNodeHeader.jsx');
  const names = await readSource('CanvasEditableName.css');
  assert.ok(!header.includes('--canvas-header-inverse-zoom'));
  assert.ok(!styles.includes('--canvas-header-inverse-zoom'));
  assert.ok(styles.includes('translateY(-24px)'));
  assert.ok(names.includes('text-overflow: ellipsis'));
});

test('工具栏与输入框随节点激活，展开的编辑框失去选中后仍保留', async () => {
  const state = [];
  const actions = [];
  let cursor = 0;
  const components = Object.fromEntries(['CanvasCreationPresence', 'CanvasCreationPanel', 'CanvasNodeHeader', 'CanvasLocalUpload',
    'CanvasNodePorts', 'CanvasNodeResultControls', 'CanvasNodeToolbar'].map(name => [name, name]));
  const Shell = await component('CanvasNodeShell', shell, {
    ...components,
    useState(initial) {
      const index = cursor++;
      if (!(index in state)) state[index] = initial;
      return [state[index], value => { state[index] = value; }];
    },
    useEffect() {},
    useAvailableModels: () => ({ models: [] }),
    getCanvasTextModels: () => [],
    useCanvasMediaSize: () => null,
    useCanvasMediaControls: () => ({ inpaintAvailable: true, outpaintAvailable: true, upscaleAvailable: true, upscaleSizes: ['3K'] }),
  });
  function inspect({ selected, creationPanelOpen, viewportZoom = 2 }, [toolbarOpen, inputOpen]) {
    cursor = 0;
    const tree = Shell({ nodeType: 'image', selected, data: { creationPanelOpen, viewportZoom,
      asset: { asset_type: 'image', url: '/preview' }, onToolbarAction: (...args) => actions.push(args) } });
    const regions = descendants(tree, ({ type }) => type === 'CanvasCreationPresence');
    assert.equal(regions.length, 2);
    const [toolbarPresence, inputPresence] = regions;
    assert.equal(toolbarPresence.props.open, toolbarOpen);
    assert.equal(inputPresence.props.open, inputOpen);
    const [toolbarScale] = descendants(tree, ({ props }) => props.className === 'canvas-node__toolbar-scale');
    assert.equal(toolbarScale.children[0], toolbarPresence);
    assert.equal(toolbarScale.props.inert, !toolbarOpen);
    assert.equal(toolbarPresence.props.className, 'canvas-node__toolbar-presence');
    const [toolbar] = descendants(toolbarPresence, ({ type }) => type === 'CanvasNodeToolbar');
    assert.equal(toolbar.props.inpaintAvailable, true);
    assert.equal(toolbar.props.outpaintAvailable, true);
    assert.equal(toolbar.props.upscaleAvailable, true);
    if (toolbarOpen) {
      const [outpaint] = descendants(Toolbar(toolbar.props), ({ type, props }) => type === 'CanvasToolbarButton' && props.label === '扩图');
      assert.equal(outpaint.props.disabled, false);
      outpaint.props.onClick();
    }
    const [inputScale] = inputPresence.children;
    assert.equal(inputScale.props.className, 'canvas-creation-scale');
    for (const scale of [toolbarScale, inputScale]) assert.equal(scale.props.style['--canvas-inverse-zoom'], 1 / viewportZoom);
    const [panel] = descendants(inputScale, ({ type }) => type === 'CanvasCreationPanel');
    return panel.props;
  }
  inspect({ selected: false, creationPanelOpen: true }, [false, false]);
  inspect({ selected: true, creationPanelOpen: false }, [false, false]);
  inspect({ selected: true, creationPanelOpen: true, viewportZoom: 0.5 }, [true, true]).onExpandedChange(true);
  assert.deepEqual(actions, [['扩图', { modelRef: undefined, spec: undefined,
    inpaintAvailable: true, outpaintAvailable: true, upscaleAvailable: true, upscaleSizes: ['3K'] }]]);
  const expanded = inspect({ selected: false, creationPanelOpen: false }, [false, true]);
  assert.equal(expanded.expanded, true);
  expanded.onExpandedChange(false);
  assert.equal(inspect({ selected: false, creationPanelOpen: false }, [false, false]).expanded, false);
  assert.match(styles, /\.canvas-node__toolbar-presence \{[^}]*transform-origin: bottom center;[^}]*transform: scale\(0.3\); opacity: 0;/);
  assert.match(styles, /\.canvas-creation-presence \{[^}]*transform-origin: top center;[^}]*transform: scale\(0.3\); opacity: 0;/);
});

test('工具栏与输入框共用入场和退出动画，关闭立即停止交互', async () => {
  let present, effect, reduced = false;
  const animations = [];
  const current = { transform: 'scale(1)', opacity: '1' };
  const ref = { current: {
    animate(frames, options) {
      let finish;
      const finished = new Promise(resolve => { finish = resolve; });
      animations.push({ frames, options, finish });
      return { finished };
    },
  } };
  const Presence = await component('CanvasCreationPresence', presence, {
    useState(initial) {
      present ??= initial;
      return [present, value => { present = value; }];
    },
    useRef: () => ref,
    useEffect: next => { effect = next; },
    window: { matchMedia: query => {
      assert.equal(query, '(prefers-reduced-motion: reduce)');
      return { matches: reduced };
    } },
    getComputedStyle: () => current,
  });
  const open = Presence({ open: true, children: '工具' });
  assert.equal(open.props.inert, false);
  assert.equal(open.props['aria-hidden'], false);
  effect();
  assert.equal(animations[0].options.duration, 300);
  assert.deepEqual(animations[0].frames.at(-1), { transform: 'scale(1)', opacity: 1 });

  const exiting = Presence({ open: false, children: '工具' });
  assert.equal(exiting.props.inert, true);
  assert.equal(exiting.props['aria-hidden'], true);
  effect();
  assert.equal(animations[1].options.duration, 200);
  assert.deepEqual(animations[1].frames.at(-1), { transform: 'scale(0.3)', opacity: 0 });
  animations[1].finish();
  await Promise.resolve();
  assert.equal(Presence({ open: false, children: '工具' }), null);

  reduced = true;
  Presence({ open: true, children: '工具' });
  Presence({ open: true, children: '工具' });
  effect();
  assert.equal(animations[2].options.duration, 0);
});

test('工具栏复用透明图标按钮，18px 动作图标不收缩且保留悬停提示', async () => {
  const ToolbarButton = await component('CanvasToolbarButton', button, { Button: 'Button', IconButton: 'IconButton', Tooltip: 'Tooltip' });
  const tree = Toolbar({ nodeType: 'text', content: '正文' });
  const [edit, copy, more, download] = descendants(tree, ({ type }) => type === 'CanvasToolbarButton');
  for (const [action, iconType, size] of [[edit, 'Pencil', 18], [copy, 'Copy', 18], [more, 'ChevronDown', 16], [download, 'Download', 18]]) {
    const [icon] = descendants(action, ({ type }) => type === iconType);
    assert.equal(icon.props.size, size);
    assert.equal(icon.props.className, 'shrink-0');
  }
  const labeled = ToolbarButton({ ...edit.props, children: edit.children });
  assert.equal(labeled.type, 'Button');
  assert.equal(labeled.props.variant, 'link');
  const tooltip = ToolbarButton({ ...download.props, children: download.children });
  assert.equal(tooltip.type, 'Tooltip');
  assert.deepEqual(tooltip.props, { label: '下载内容', variant: 'canvas', placement: 'top' });
  const [control] = descendants(tooltip, ({ type }) => type === 'IconButton');
  assert.equal(control.props.variant, 'link');
  assert.equal(control.props['aria-label'], '下载内容');
});

test('空白正文禁止复制下载，但编辑与更多保留入口', () => {
  assert.match(toolbar, /Boolean\(content\?\.trim\(\)\)/);
  assert.match(toolbar, /disabled=\{isDisabled\(key\)\}/);
  assert.match(toolbar, /!enabled \|\| \(key !== 'edit' && !hasContent\)/);
  assert.match(textNode, /if \(!data\?\.content\?\.trim\(\)\) return/);
  assert.match(toolbar, /label="更多" aria-haspopup="menu"/);
});

test('更多按按钮屏幕坐标打开共用菜单，单选当前卡片并保持激活', () => {
  const more = actions.slice(actions.indexOf('onMore:'), actions.indexOf('onContextMenu:'));
  assert.match(more, /setCanvasSelection\(current, \[nodeId\], true\)/);
  assert.match(more, /setMenu\(\{ id: nodeId, x: rect.right - 200, y: rect.bottom \+ 8 \}\)/);
  assert.match(toolbar, /onMore\?\.\(event.currentTarget.getBoundingClientRect\(\)\)/);
});

test('图标按住时使用白色60%，覆盖悬停色且不影响禁用态', () => {
  assert.match(styles, /\.canvas-node__toolbar-button:active:not\(:disabled\) \{ color: var\(--color-white-60\); \}/);
  assert.ok(styles.indexOf('.canvas-node__toolbar-button:active') > styles.indexOf('.canvas-node__toolbar-button:hover'));
});

test('节点外壳不插入节点编号，动作名称直接传至文本节点', () => {
  assert.match(toolbar, /onClick=\{\(\) => onAction\?\.\(key\)\}/);
  assert.match(shell, /<CanvasNodeToolbar[^>]*onAction=\{onToolbarAction\}/);
  assert.match(textNode, /onToolbarAction: handleToolbarAction/);
  assert.match(textNode, /const handleToolbarAction = \(action\) =>/);
  for (const action of ['edit', 'copy', 'download']) {
    assert.ok(toolbar.includes(`key: '${action}'`));
    assert.ok(textNode.includes(`action === '${action}'`));
  }
});
