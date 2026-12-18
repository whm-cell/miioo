import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { transformWithOxc } from 'vite';
import { getClonePresentation } from '../src/utils/VoiceClonePolicy.js';
const source = (await readFile(new URL('../src/components/creation/DubbingVoiceCard.jsx', import.meta.url), 'utf8')).replace(/^import .*;\n/gm, '').replace('export default function', 'function');
const { code } = await transformWithOxc(source, 'Card.jsx', { jsx: { runtime: 'classic', pragma: 'element' } });
const element = (type, props, ...children) => ({ type, props, children });
function setup(status) {
  const playback = { key: 'v:preview', status };
  let toggles = 0, retries = 0, selections = 0;
  const env = { element, useRef: value => ({ current: value }), useState: value => [typeof value === 'function' ? value() : value, () => {}], useEffect: () => {}, getVoicePreviewState: () => playback, stopVoicePreview: () => {}, subscribeVoicePreviewState: () => {}, toggleVoicePreview: () => { toggles++; }, retryVoicePreview: () => { retries++; }, FavoriteIcon: 'favorite', LoaderCircle: 'loader', RefreshCw: 'refresh' };
  env.getClonePresentation = getClonePresentation;
  const Card = new Function(...Object.keys(env), code + '\nreturn DubbingVoiceCard;')(...Object.values(env));
  const tree = Card({ voice: { id: 'v', audioUrl: '/v.mp3', tags: [] }, onSelect: () => { selections++; } });
  return { tree, playback, counts: () => ({ toggles, retries, selections }) };
}
test('加载中展示旋转指示，重复点击不会暂停等待', async () => {
  const h = setup('loading'), button = h.tree.children[0];
  assert.equal(button.children[0].type, 'loader');
  assert.equal(button.props['aria-busy'], true);
  await button.props.onClick({ stopPropagation() {} });
  assert.equal(h.counts().toggles, 0);
});
test('失败点击仅刷新，恢复就绪后主动点击才播放', async () => {
  const h = setup('error'), button = h.tree.children[0];
  assert.equal(button.children[0].type, 'refresh');
  await button.props.onClick({ stopPropagation() {} });
  assert.deepEqual(h.counts(), { retries: 1, toggles: 0, selections: 0 });
  const ready = setup('ready');
  await ready.tree.children[0].props.onClick({ stopPropagation() {} });
  assert.equal(ready.counts().toggles, 1);
});
test('键盘事件来自子按钮时不选择，卡片自身可用回车选择', () => {
  const h = setup('idle'); const parent = {}, child = {};
  for (const key of ['Enter', ' ']) h.tree.props.onKeyDown({ key, target: child, currentTarget: parent, preventDefault() { assert.fail('不得阻断子按钮'); } });
  assert.equal(h.counts().selections, 0);
  h.tree.props.onKeyDown({ key: 'Enter', target: parent, currentTarget: parent, preventDefault() {} });
  assert.equal(h.counts().selections, 1);
});
test('渲染后已开始加载的快速重复点击也不调用暂停', async () => {
  const h = setup('idle'); h.playback.status = 'loading';
  await h.tree.children[0].props.onClick({ stopPropagation() {} });
  assert.equal(h.counts().toggles, 0);
});

test('试听签名请求互斥且卸载后忽略迟到响应', async () => {
  const cleanups = [], calls = [], toggles = [];
  const env = {
    element, AbortController, getClonePresentation,
    FavoriteIcon: 'favorite', LoaderCircle: 'loader', RefreshCw: 'refresh',
    useState: initial => [typeof initial === 'function' ? initial() : initial, () => {}],
    useRef: value => ({ current: value }),
    useEffect: effect => cleanups.push(effect()),
    getVoicePreviewState: () => ({ key: '', status: 'idle' }),
    subscribeVoicePreviewState: () => () => {}, stopVoicePreview: () => {},
    retryVoicePreview: () => {}, toggleVoicePreview: async value => toggles.push(value),
    apiResolveVoicePreview: (_id, options) => new Promise(resolve => calls.push({ ...options, resolve })),
  };
  const Card = new Function(...Object.keys(env), code + ';return DubbingVoiceCard;')(...Object.values(env));
  const tree = Card({ voice: { id: 'v', previewAssetId: 'asset', tags: [] } });
  const click = () => tree.children[0].props.onClick({ stopPropagation() {} });
  const pending = click();
  await click();
  assert.equal(calls.length, 1);
  cleanups.forEach(cleanup => cleanup?.());
  assert.equal(calls[0].signal.aborted, true);
  calls[0].resolve('/late');
  await pending;
  assert.deepEqual(toggles, []);
});

test('官方试听优先使用同源地址，不签旧资产，缺试听的音色仍能选择', async () => {
  const played = [], selected = [];
  const env = {
    element, getClonePresentation, useRef: current => ({ current }), useEffect: () => {},
    useState: value => [typeof value === 'function' ? value() : value, () => {}],
    getVoicePreviewState: () => ({ key: '', status: 'idle' }), FavoriteIcon: 'favorite',
    toggleVoicePreview: ({ url }) => played.push(url),
    apiResolveVoicePreview: () => assert.fail('已有平台试听不得再签旧资产'),
  };
  const Card = new Function(...Object.keys(env), code + ';return DubbingVoiceCard;')(...Object.values(env));
  const voice = { id: 'v', voiceRef: 'v', tags: [], previewUrl: '/api/v1/audio/voices/v/preview',
    previewAssetId: 'old', audioUrl: '/old', modelRefs: ['甲', '乙'] };
  const tree = Card({ voice });
  await tree.children[0].props.onClick({ stopPropagation() {} });
  assert.deepEqual(played, [voice.previewUrl]);
  const silent = Card({ voice: { id: 'silent', tags: [], modelRefs: ['甲'] }, onSelect: item => selected.push(item.id) });
  assert.equal(silent.children[0].props.disabled, true);
  silent.props.onClick();
  assert.deepEqual(selected, ['silent']);
});

test('官方试听失败后仅重载一次，恢复后点击播放；切换卡片后回点亦可播放', async t => {
  const { hookFixture } = await import('./lib/workbench-hook-harness.mjs');
  const actions = [];
  let playback = {}, fail = true;
  const card = await hookFixture('../../src/components/creation/DubbingVoiceCard.jsx', 'DubbingVoiceCard', {
    element, getClonePresentation, FavoriteIcon: 'favorite', RefreshCw: 'refresh',
    getVoicePreviewState: () => playback, subscribeVoicePreviewState() {}, stopVoicePreview() {},
    retryVoicePreview(key) {
      actions.push('reload');
      if (playback.key === key) playback = { key, status: 'ready' };
    },
    toggleVoicePreview({ key, preloadOnly }) {
      actions.push(preloadOnly ? 'preload' : 'play');
      playback = { key, status: fail ? 'error' : 'playing' };
      if (fail) throw new Error('暂时不可用');
    },
  });
  t.after(() => card.unmount());
  const click = () => card.render({ voice: { id: 'a', previewUrl: '/api/v1/audio/voices/a/preview', tags: [] } })
    .children[0].props.onClick({ stopPropagation() {} });
  await click();
  fail = false;
  await click();
  await click();
  assert.deepEqual(actions, ['play', 'reload', 'play']);
  fail = true;
  await click();
  playback = { key: 'b:preview', status: 'playing' };
  fail = false;
  await click();
  assert.deepEqual(actions.slice(-2), ['play', 'play']);
});
