import test from 'node:test';
import assert from 'node:assert/strict';
import { createWaveformSession } from '../src/components/compositionEditor/CompositionWaveforms.js';
import { waveformPoints } from '../src/utils/CompositionWaveform.js';
import { flush } from './lib/workbench-hook-harness.mjs';
const wait = (ms = 10) => new Promise((resolve) => setTimeout(resolve, ms));
const rateLimit = () => Object.assign(new Error('波形请求过多'), { status: 429 });

test('增益、静音及同一峰值的蓝黄红高度分层', () => {
  const waveform = { status: 'ready', duration: 1, peaks: [0.25] };
  const flat = '0,100 0,100 100,100 100,100 100,100';
  assert.ok(waveformPoints({ duration: 1, volume: 2 }, waveform).includes('0,50'));
  assert.equal(waveform.peaks[0], 0.25);
  assert.equal(waveformPoints({ duration: 1, volume: 0 }, waveform), flat);
  assert.equal(waveformPoints({ duration: 1 }, waveform, { volume: 0 }), flat);
  assert.equal(waveformPoints({ duration: 1 }, waveform, { hidden: true }), flat);
  const threshold = 10 ** (-6 / 20);
  const height = (peak, level, volume = 1) => {
    const points = waveformPoints({ duration: 1, volume }, { ...waveform, peaks: [peak] }, {}, level);
    return 100 - Number(points.split(' ')[1].split(',')[1]);
  };
  for (const peak of [0, threshold - 0.000001, threshold, 0.999, 1]) {
    if (peak <= threshold) assert.equal(height(peak, 'normal'), height(peak, 'warning'));
    else assert.equal(height(peak, 'normal'), height(threshold, 'normal'));
    assert.equal(height(peak, 'danger'), height(peak, 'warning'));
  }
  // 超过0分贝时仅顶部露红，黄色止于满刻度，蓝色主体仍保留。
  assert.ok(height(0.75, 'danger', 2) > height(0.75, 'warning', 2));
  assert.equal(height(0.75, 'warning', 2), height(1, 'warning'));
  assert.equal(height(0.75, 'normal', 2), height(threshold, 'normal'));
  assert.equal(height(1, 'danger', 2), 100);
  for (const level of ['normal', 'warning', 'danger']) assert.equal(height(1, level, 0), 0);
  // 常见中低峰值获得足够高度，同时保留底噪、轻声、强声之间的差异。
  assert.ok(height(0.1, 'normal') > 55 && height(0.1, 'normal') < 65);
  assert.ok(height(0.001, 'normal') < 10);
  const peaks = [0, 0.001, 0.01, 0.05, 0.1, 0.25, 0.5];
  for (let i = 1; i < peaks.length; i++) assert.ok(height(peaks[i], 'normal') > height(peaks[i - 1], 'normal'));
  assert.ok(height(0.1, 'normal', 2) > height(0.1, 'normal'));
  assert.ok(height(0.1, 'normal', 0.5) < height(0.1, 'normal'));
});

test('裁剪与倍速映射源区间，静音为零，高低精度均可绘制', () => {
  const waveform = { status: 'ready', duration: 4, peaks: [0, 0.25, 0.5, 1] };
  assert.equal(waveformPoints({ offset: 1, duration: 1, speed: 2 }, waveform), '0,100 0,75 50,75 50,50 100,50 100,100 100,100');
  assert.equal(waveformPoints({ duration: 1 }, waveform), '0,100 0,100 100,100 100,100 100,100');
  assert.equal(waveformPoints({ offset: 5, duration: 1 }, waveform), '');
  assert.equal(waveformPoints({ duration: 1 }, { status: 'pending' }), '');
  for (const count of [96, 2048]) assert.ok(waveformPoints({ duration: 4 }, { ...waveform, peaks: Array(count).fill(0.5) }).includes('100,50'));
});

test('同素材请求去重，pending轮询到ready后停止', async () => {
  let reads = 0; const values = [];
  const session = createWaveformSession({ interval: 1, read: async () => ({ status: ++reads === 1 ? 'pending' : 'ready' }), publish: (id, v) => values.push(v.status) });
  try {
    session.sync(['a', 'a']); session.sync(['a']);
    await wait(25);
    assert.equal(reads, 2); assert.deepEqual(values, ['pending', 'pending', 'ready']);
    session.sync(['a']); await wait(); assert.equal(reads, 2);
  } finally { session.stop(); }
});

test('失败重试先ensure，连续重试只发送一次', async () => {
  const calls = []; let ready = false;
  const session = createWaveformSession({ read: async () => { calls.push('read'); return { status: ready ? 'ready' : 'failed' }; },
    ensure: async () => { calls.push('ensure'); ready = true; }, publish() {} });
  try {
    session.sync(['a']); await wait(); session.retry('a'); session.retry('a'); await wait();
    assert.deepEqual(calls, ['read', 'ensure', 'read']);
  } finally { session.stop(); }
});

test('离开取消进行中请求，迟到响应不得回写', async () => {
  let finish; let signal; const values = [];
  const session = createWaveformSession({ read: (id, s) => { signal = s; return new Promise((r) => { finish = r; }); }, publish: (id,v) => values.push(v.status) });
  session.sync(['a']); session.stop(); assert.equal(signal.aborted, true);
  finish({ status: 'ready' }); await wait(); assert.deepEqual(values, ['pending']);
});

test('并发上限及删除素材取消请求', async () => {
  const signals = [];
  const session = createWaveformSession({ concurrency: 2, read: (id, signal) => new Promise((resolve) => {
    signals.push(signal); signal.addEventListener('abort', () => resolve({ status: 'failed' }), { once:true });
  }), publish() {} });
  try {
    session.sync(['a','b','c']); assert.equal(signals.length,2);
    session.sync(['c']); await wait(); assert.equal(signals.length,3); assert.ok(signals[0].aborted);
  } finally { session.stop(); }
});

test('超时后停止轮询，可手动重试；会话变化丢弃响应', async () => {
  const values=[]; let current=true;
  const session=createWaveformSession({ interval:2, deadline:5, isCurrent:()=>current, read:async()=>({status:'pending'}), ensure:async()=>{}, publish:(id,v)=>values.push(v.status) });
  try {
    session.sync(['a']); await wait(30); assert.equal(values.at(-1),'timeout');
    const count=values.length; await wait(); assert.equal(values.length,count);
    current=false; session.retry('a'); assert.equal(values.length,count);
  } finally { session.stop(); }
});

test('13 个素材的请求及等待原任务合计最多占用四个槽位', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const ids = Array.from({ length: 13 }, (_, index) => `asset-${index}`);
  const active = new Set();
  const ready = [];
  const finishable = new Set();
  let peak = 0;
  const session = createWaveformSession({
    read: async (id) => {
      active.add(id);
      peak = Math.max(peak, active.size);
      if (!finishable.has(id)) return { status: 'pending' };
      active.delete(id);
      return { status: 'ready' };
    },
    publish: (id, value) => { if (value.status === 'ready') ready.push(id); },
  });
  t.after(() => session.stop());
  session.sync(ids);
  await flush();
  t.mock.timers.tick(2000);
  await flush();
  assert.deepEqual([...active], ids.slice(0, 4));

  for (const id of ids) {
    finishable.add(id);
    t.mock.timers.tick(2000);
    await flush();
  }
  assert.equal(peak, 4);
  assert.deepEqual(ready, ids);
  assert.equal(active.size, 0);
});

test('429 释放槽位，只在完整轮询间隔后重排并恢复', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 0 });
  const calls = [];
  const outcomes = [];
  const session = createWaveformSession({
    concurrency: 1,
    read: async (id, signal) => {
      calls.push({ id, at: Date.now(), signal });
      if (calls.length === 1) throw rateLimit();
      return { status: 'ready' };
    },
    publish: (id, value) => { if (value.status !== 'pending') outcomes.push([id, value.status]); },
  });
  t.after(() => session.stop());
  session.sync(['limited', 'other']);
  await flush();
  assert.deepEqual(calls.map(({ id }) => id), ['limited', 'other']);
  t.mock.timers.tick(1999);
  await flush();
  assert.equal(calls.length, 2);
  t.mock.timers.tick(1);
  await flush();
  assert.deepEqual(calls.map(({ id, at }) => [id, at]), [['limited', 0], ['other', 0], ['limited', 2000]]);
  assert.equal(calls[0].signal, calls[2].signal);
  assert.deepEqual(outcomes, [['other', 'ready'], ['limited', 'ready']]);
});

test('连续 429 不延长原截止时间，到期取消后无再次查询', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 0 });
  const calls = [];
  const values = [];
  const session = createWaveformSession({
    deadline: 5000,
    read: async (id, signal) => { calls.push({ at: Date.now(), signal }); throw rateLimit(); },
    publish: (id, value) => values.push(value.status),
  });
  t.after(() => session.stop());
  session.sync(['a']);
  await flush();
  for (const step of [2000, 2000, 1000, 2000]) {
    t.mock.timers.tick(step);
    await flush();
  }
  assert.deepEqual(calls.map(({ at }) => at), [0, 2000, 4000]);
  assert.ok(calls.every(({ signal }) => signal.aborted));
  assert.deepEqual(values, ['pending', 'timeout']);
});

test('删除素材及离开会话都取消 429 的待重排任务', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const signals = new Map();
  let reads = 0;
  const session = createWaveformSession({
    read: async (id, signal) => { reads++; signals.set(id, signal); throw rateLimit(); },
    publish() {},
  });
  t.after(() => session.stop());
  session.sync(['removed', 'stopped']);
  await flush();
  session.sync(['stopped']);
  assert.ok(signals.get('removed').aborted);
  assert.equal(signals.get('stopped').aborted, false);
  session.stop();
  assert.ok(signals.get('stopped').aborted);
  t.mock.timers.tick(4000);
  await flush();
  assert.equal(reads, 2);
});

test('截止时释放在途槽位，已到截止时间的排队素材不会启动', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 0 });
  const calls = [];
  const values = [];
  const session = createWaveformSession({
    concurrency: 1, deadline: 50,
    read: (id, signal) => { calls.push({ id, signal }); return new Promise(() => {}); },
    publish: (id, value) => { if (value.status !== 'pending') values.push([id, value.status]); },
  });
  t.after(() => session.stop());
  session.sync(['a', 'b', 'c']);
  t.mock.timers.tick(50);
  await flush();
  assert.deepEqual(calls.map(({ id }) => id), ['a']);
  assert.ok(calls[0].signal.aborted);
  assert.deepEqual(values, [['a', 'timeout'], ['b', 'timeout'], ['c', 'timeout']]);
});
