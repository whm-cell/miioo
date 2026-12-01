import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mockFetch } from './lib/mio-contract-harness.mjs';
import { createImagePreviewLoad } from '../src/utils/ImagePreviewLoad.js';
const tick = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
const delay = ms => new Promise(r => setTimeout(r, ms));
function setup(resolveSrc, timeoutMs = 30000) {
  const network = new EventTarget(); network.navigator = { onLine: true };
  const states = [];
  const session = createImagePreviewLoad({ src: 'asset://a', resolveSrc, timeoutMs, network, onChange: s => states.push(s) });
  const emit = name => { network.navigator.onLine = name === 'online'; network.dispatchEvent(new Event(name)); };
  return { session, states, emit, get state() { return states.at(-1); } };
}
test('手动重试创建新代次，旧图片事件不能覆盖新结果', async () => {
  let calls = 0; const h = setup(() => '/image?signature=' + ++calls);
  try {
    h.session.start(); await tick(); const old = h.state;
    old.onError(); assert.equal(h.state.status, 'error');
    h.session.retry(); h.session.retry(); await tick(); assert.equal(calls, 2);
    h.state.onLoad(); old.onError(); assert.equal(h.state.status, 'loaded');
    assert.equal(h.state.resolvedSrc, '/image?signature=2');
  } finally { h.session.dispose(); }
});
test('解析超时取消，迟到结果不回写；手动重试可成功', async () => {
  let resolve, signal; const h = setup((src, options) => { signal = options.signal; return new Promise(r => { resolve = r; }); }, 15);
  try {
    h.session.start(); await tick(); const first = resolve; const firstSignal = signal;
    await delay(30); assert.equal(h.state.message, '图片加载超时'); assert.equal(firstSignal.aborted, true);
    h.session.retry(); await tick(); first('/old'); await tick(); assert.equal(h.state.resolvedSrc, '');
    resolve('/new'); await tick(); h.state.onLoad(); assert.equal(h.state.status, 'loaded');
  } finally { h.session.dispose(); }
});
test('图片文件挂起也有等待上限', async () => {
  const h = setup(() => '/image', 10);
  try { h.session.start(); await tick(); await delay(25); assert.equal(h.state.status, 'error'); } finally { h.session.dispose(); }
});
test('联网事件不会无条件重试，断网恢复仅自动一次，之后仍可手动', async () => {
  let calls = 0; const h = setup(() => { calls++; throw Error('断网'); });
  try {
    h.session.start(); await tick(); h.emit('online'); await delay(20); assert.equal(calls, 1);
    h.emit('offline'); h.emit('online'); h.emit('online'); await delay(1100); assert.equal(calls, 2);
    h.emit('offline'); h.emit('online'); await delay(1100); assert.equal(calls, 2);
    h.session.retry(); await tick(); assert.equal(calls, 3);
  } finally { h.session.dispose(); }
});
test('恢复时请求尚未失败，后续失败也可消费一次恢复机会', async () => {
  const h = setup(() => '/image');
  try { h.session.start(); await tick(); h.emit('offline'); h.emit('online'); h.state.onError(); await delay(1100); assert.equal(h.state.attempt, 2); } finally { h.session.dispose(); }
});
test('成功图片不随联网刷新，卸载清理监听与迟到回执', async () => {
  const h = setup(() => '/image'); h.session.start(); await tick(); h.state.onLoad(); h.emit('offline'); h.emit('online');
  await delay(1100); assert.equal(h.state.attempt, 1);
  h.session.dispose(); const count = h.states.length; h.emit('offline'); h.emit('online'); h.state.onError(); h.session.start(); await tick(); assert.equal(h.states.length, count);
});
test('严格模式清理后的启动不发解析请求', async () => {
  let calls = 0; const h = setup(() => { calls++; }); h.session.dispose(); h.session.start(); await tick(); assert.equal(calls, 0);
});
const { resolveLiveMaterialReference } = await import('../src/api/liveMaterials.js');
const materialId = '00000000-0000-4000-8000-000000000001';
const resolved = originalUrl => ({ assets: [], materials: [{ materialId, available: true, previewUnavailable: false, originalUrl }] });

test('签发临时失败直接反馈，第二次预览重新签发', async () => {
  const calls = mockFetch([() => Response.json({ error: { code: 'ASSET_UNAVAILABLE', message: '断网' } }, { status: 503 }), resolved('/ok')]);
  await assert.rejects(resolveLiveMaterialReference(null, { materialId }), /断网/);
  assert.equal(await resolveLiveMaterialReference(null, { materialId }), '/ok');
  assert.ok(calls.every(call => call.url === '/api/v1/assets/resolve'));
});
test('不可预览及成功的短时签名地址都不缓存', async () => {
  const calls = mockFetch([
    { assets: [], materials: [{ materialId, available: true, previewUnavailable: true }] },
    resolved('/signed/1'), resolved('/signed/2'),
  ]);
  assert.equal(await resolveLiveMaterialReference(null, { materialId }), null);
  assert.equal(await resolveLiveMaterialReference(null, { materialId }), '/signed/1');
  assert.equal(await resolveLiveMaterialReference(null, { materialId }), '/signed/2');
  assert.equal(calls.length, 3);
});
test('历史上游引用无本地 ID 不请求或猜测；签发异常结构明确失败', async () => {
  const calls = mockFetch([{ items: [] }]);
  assert.equal(await resolveLiveMaterialReference('asset://legacy'), null);
  assert.equal(calls.length, 0);
  await assert.rejects(resolveLiveMaterialReference(null, { materialId }), /响应格式无效/);
  assert.deepEqual(JSON.parse(calls[0].options.body), { assetIds: [], materialIds: [materialId] });
});

test('缩略图失败自动回退原图，旧缩略图回执不覆盖原图', async () => {
  const network = new EventTarget(); network.navigator = { onLine: true };
  let state;
  const h = createImagePreviewLoad({ src: '/thumb', fallbackSrc: '/original', network, onChange: s => { state = s; } });
  try {
    h.start(); await tick(); const old = state; assert.equal(state.resolvedSrc, '/thumb');
    old.onError(); await tick(); assert.equal(state.resolvedSrc, '/original');
    old.onLoad(); assert.equal(state.status, 'loading'); state.onLoad(); assert.equal(state.status, 'loaded');
  } finally { h.dispose(); }
});
test('原图也失败后停止回退，手动重试继续原图，相同地址不循环', async () => {
  const network = new EventTarget(); network.navigator = { onLine: true };
  let state;
  const h = createImagePreviewLoad({ src: '/same', fallbackSrc: '/same', network, onChange: s => { state = s; } });
  try { h.start(); await tick(); state.onError(); await tick(); assert.equal(state.status, 'error'); assert.equal(state.attempt, 1); h.retry(); await tick(); assert.equal(state.resolvedSrc, '/same'); } finally { h.dispose(); }
});

test('缩略图和原图均失败后不会循环，重试仍用原图', async () => {
  const network = new EventTarget(); network.navigator = { onLine: true }; let state;
  const h = createImagePreviewLoad({ src: '/thumb', fallbackSrc: '/full', network, onChange: s => { state = s; } });
  try { h.start(); await tick(); state.onError(); await tick(); state.onError(); await tick(); assert.equal(state.status, 'error'); assert.equal(state.attempt, 2); h.retry(); await tick(); assert.equal(state.resolvedSrc, '/full'); } finally { h.dispose(); }
});
