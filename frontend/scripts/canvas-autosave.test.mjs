import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { createCanvasAutosave } from '../src/components/canvas/CanvasAutosave.js';
import { hasCanvasLocalUploadDraft } from '../src/components/canvas/CanvasAssets.js';

function setup() {
  const timers = new Map();
  const errors = [];
  const states = [];
  let id = 0;
  const saver = createCanvasAutosave({
    onState: state => states.push(state),
    schedule: (fn, delay) => { assert.equal(delay, 1000); timers.set(++id, fn); return id; },
    cancel: (key) => timers.delete(key), onError: (error) => errors.push(error),
  });
  const tick = async () => {
    const jobs = [...timers.values()]; timers.clear();
    jobs.forEach((fn) => fn());
    for (let i = 0; i < 10; i++) await Promise.resolve();
  };
  return { saver, timers, errors, states, tick };
}

test('实际Hook接线：刷新保护、页面离开先保存、后退取消及清理', async () => {
  const source = readFileSync(new URL('../src/components/canvas/UseCanvasAutosave.js', import.meta.url), 'utf8')
    .replace(/^import .*;$/gm, '').replace('export function', 'function');
  const effects = [];
  const listeners = new Map();
  const ref = { current: null };
  const messages = [];
  let restored = '';
  const use = runInNewContext(source + ';useCanvasAutosave', {
    useState: () => ['idle', () => {}], useLayoutEffect: (fn) => effects.push(fn), useRef: () => ref, createCanvasAutosave,
    hasCanvasLocalUploadDraft, canvasSaveKey: (document) => JSON.stringify(document),
    serializeCanvasDocument: (nodes) => ({ nodes }),
    showGlobalToast: (...args) => messages.push(args),
    window: { location: { href: '/canvas/a' }, confirm: () => false, history: { pushState: (_, __, url) => { restored = url; } },
      addEventListener: (name, fn) => listeners.set(name, fn), removeEventListener: (name) => listeners.delete(name) },
  });
  const acknowledgeRef = { current: null };
  const hook = use({ enabled: true, nodes: [], edges: [], viewport: {}, persist: async () => true, acknowledgeRef });
  const cleanup = effects[0](); effects[1]();
  ref.current.update('edited', true, async () => { ref.current.acknowledge('edited'); return true; });
  let prevented = false;
  listeners.get('beforeunload')({ preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
  let stopped = false;
  listeners.get('popstate')({ stopImmediatePropagation() { stopped = true; } });
  assert.equal(stopped, true); assert.equal(restored, '/canvas/a');
  let left = false;
  await hook.leave(() => { left = true; });
  assert.equal(left, true); assert.equal(ref.current.dirty(), false);
  assert.equal(messages.length, 1);
  cleanup(); assert.equal(listeners.size, 0);
});

test('替换的本地文件上传中或失败时触发离页保护且不会保存临时文件', async () => {
  const source = readFileSync(new URL('../src/components/canvas/UseCanvasAutosave.js', import.meta.url), 'utf8')
    .replace(/^import .*;$/gm, '').replace('export function', 'function');
  const effects = [], messages = [], listeners = new Map();
  const controller = { current: null };
  const use = runInNewContext(source + ';useCanvasAutosave', {
    useState: () => ['idle', () => {}], useLayoutEffect: (effect) => effects.push(effect), useRef: () => controller,
    createCanvasAutosave, hasCanvasLocalUploadDraft, canvasSaveKey: (doc) => JSON.stringify(doc),
    serializeCanvasDocument: () => ({ records: [{ id: 'image' }] }),
    showGlobalToast: (...args) => messages.push(args),
    window: { location: { href: '/canvas/a' }, addEventListener: (event, handler) => listeners.set(event, handler),
      removeEventListener: (event) => listeners.delete(event) },
  });
  const node = { id: 'image', data: { asset: { url: '/old' } } };
  const props = { enabled: true, nodes: [node], edges: [], viewport: {},
    persist: async () => assert.fail('有本地文件时离页不能保存'), acknowledgeRef: { current: null } };
  use(props);
  const cleanup = effects[0](); effects[1]();
  for (const uploadStatus of ['uploading', 'error']) {
    props.nodes = [{ ...node, data: { ...node.data, pendingCanvasUpload: { asset: { uploadStatus, url: 'blob:local' } } } }];
    const host = use(props);
    effects.at(-1)();
    let prevented = false;
    listeners.get('beforeunload')({ preventDefault() { prevented = true; } });
    assert.equal(prevented, true);
    assert.equal(controller.current.dirty(), true);
    await host.leave(() => assert.fail('本地上传草稿仍在时应保留页面'));
    assert.match(messages.at(-1)[1], /未保存/);
  }
  cleanup();
});

test('初始加载不保存，连续编辑合并为一秒后保存最新内容', async () => {
  const { saver, timers, tick } = setup();
  const saved = [];
  const update = (key) => saver.update(key, true, async () => { saved.push(key); saver.acknowledge(key); return true; });
  update('initial');
  assert.equal(timers.size, 0);
  update('node1'); update('node2');
  assert.equal(timers.size, 1);
  assert.equal(saver.dirty(), true);
  await tick();
  assert.deepEqual(saved, ['node2']);
  assert.equal(saver.dirty(), false);
  update('node2');
  assert.equal(timers.size, 0);
});

test('保存中继续编辑，旧响应不能清除新编辑；后续提交不并发', async () => {
  const { saver, tick } = setup();
  let release;
  let calls = 0;
  saver.update('initial', true, () => {});
  saver.update('first', true, async () => { calls++; await new Promise((resolve) => { release = resolve; }); saver.acknowledge('first'); return true; });
  await tick();
  saver.update('second', true, async () => { calls++; saver.acknowledge('second'); return true; });
  await tick();
  assert.equal(calls, 1);
  release();
  for (let i = 0; i < 10; i++) await Promise.resolve();
  assert.equal(saver.dirty(), true);
  await tick();
  assert.equal(calls, 2);
  assert.equal(saver.dirty(), false);
});

test('最后一个保存回执立即核对延迟快照，纯选择只保留成功提示的计时器', async () => {
  const { saver, timers, states, tick } = setup();
  let reads = 0;
  saver.acknowledge('v0');
  saver.start();
  saver.start();
  saver.update(() => { reads++; return 'v1'; }, true, () => assert.fail('纯选择不应再提交'));
  saver.acknowledge('v0');
  assert.equal(reads, 0);
  assert.equal(states.at(-1), 'saving');
  saver.acknowledge('v1');
  assert.equal(states.at(-1), 'success');
  assert.equal(reads, 1);
  assert.equal(timers.size, 1);
  await tick();
  assert.equal(states.at(-1), 'idle');
  assert.equal(saver.dirty(), false);
  assert.equal(reads, 1);
});

test('回执核对延迟快照时保留新编辑的待保存状态和序列化错误', () => {
  const { saver, states, errors } = setup();
  saver.start();
  saver.update(() => 'v2', true, () => {});
  saver.acknowledge('v1');
  assert.equal(states.at(-1), 'pending');
  const failure = new Error('序列化失败');
  saver.start();
  saver.update(() => { throw failure; }, true, () => {});
  saver.acknowledge('v2');
  assert.equal(states.at(-1), 'error');
  assert.deepEqual(errors, [failure]);
  assert.equal(saver.dirty(), true);
});

test('保存 V1 失败时保留 V2 的自动保存，409 冲突仍停止自动提交', async () => {
  for (const status of [503, 409]) {
    const { saver, errors, timers, tick } = setup();
    const writes = [];
    saver.acknowledge('v0');
    saver.update(() => 'v1', true, async () => {
      saver.start();
      writes.push('v1');
      saver.update(() => 'v2', true, async () => {
        saver.start();
        writes.push('v2');
        saver.acknowledge('v2');
      });
      saver.fail();
      throw Object.assign(new Error('保存失败'), { status });
    });
    await tick();
    assert.equal(errors[0].status, status);
    assert.equal(timers.size, status === 409 ? 0 : 1);
    await tick();
    assert.deepEqual(writes, status === 409 ? ['v1'] : ['v1', 'v2']);
    assert.equal(saver.dirty(), status === 409);
  }
});

test('失败提示并保留未保存状态，主动重试成功才解除', async () => {
  const { saver, errors, tick, timers } = setup();
  let fails = true;
  saver.update('initial', true, () => {});
  saver.update('edited', true, async () => {
    if (fails) throw new Error('断网');
    saver.acknowledge('edited'); return true;
  });
  await tick();
  assert.equal(errors.length, 1);
  assert.equal(saver.dirty(), true);
  assert.equal(timers.size, 0);
  fails = false;
  assert.equal(await saver.flush(), true);
  assert.equal(saver.dirty(), false);
});

test('离开时等待在途回执，不清除后续编辑的防抖，不把纯选择当作未保存', async () => {
  const { saver, tick, timers } = setup();
  let release;
  const writes = [];
  saver.acknowledge('a');
  saver.update(() => 'b', true, async () => {
    writes.push('b');
    await new Promise(resolve => { release = resolve; });
    saver.acknowledge('b');
  });
  await tick();
  saver.update(() => 'c', true, async () => { writes.push('c'); saver.acknowledge('c'); });
  assert.equal(saver.dirty(), true);
  const leaving = saver.flush();
  release();
  await leaving;
  assert.equal(saver.dirty(), true);
  assert.equal(timers.size, 1);
  await tick();
  assert.deepEqual(writes, ['b', 'c']);
  saver.update(() => 'c', true, () => assert.fail('仅选择时不应保存'));
  await tick();
  assert.equal(saver.dirty(), false);
});

test('上传或生成未就绪不保存，恢复就绪后补存；销毁后不提交', async () => {
  const { saver, tick } = setup();
  let calls = 0;
  saver.update('initial', true, () => {});
  const save = async () => { calls++; saver.acknowledge('edited'); return true; };
  saver.update('edited', false, save);
  assert.equal(await saver.flush(), false);
  assert.equal(saver.dirty(), true);
  saver.update('edited', true, save);
  await tick();
  assert.equal(calls, 1);
  saver.update('new', true, save);
  saver.dispose();
  await tick();
  assert.equal(calls, 1);
});

test('状态绑定真实请求，成功保持一秒；新修改立即取消成功态', async () => {
  const states = []; const jobs = new Map(); let id = 0;
  const saver = createCanvasAutosave({ onState: (state) => states.push(state),
    schedule: (fn) => { jobs.set(++id, fn); return id; }, cancel: (key) => jobs.delete(key) });
  saver.update('initial', true, () => {});
  saver.update('edited', false, () => {});
  assert.equal(states.at(-1), 'pending');
  saver.start(); assert.equal(states.at(-1), 'saving');
  saver.acknowledge('edited'); assert.equal(states.at(-1), 'success');
  for (const fn of [...jobs.values()]) fn(); jobs.clear();
  assert.equal(states.at(-1), 'idle');
  saver.start(); saver.acknowledge('edited');
  saver.update('next', false, () => {});
  assert.equal(states.at(-1), 'pending'); assert.equal(jobs.size, 0);
  saver.start(); saver.fail(); assert.equal(states.at(-1), 'error');
  saver.update('next', false, () => {}); assert.equal(states.at(-1), 'error');
  saver.start(); assert.equal(states.at(-1), 'saving');
  saver.acknowledge('next'); assert.equal(states.at(-1), 'success');
  saver.dispose(); assert.equal(jobs.size, 0);
});

test('旧保存完成不能覆盖更新修改，销毁后迟到结果不能更新图标', () => {
  const states = [];
  const saver = createCanvasAutosave({ onState: (state) => states.push(state) });
  saver.update('initial', false, () => {});
  saver.update('first', false, () => {}); saver.start();
  saver.update('second', false, () => {}); saver.acknowledge('first');
  assert.equal(states.at(-1), 'pending');
  saver.start(); saver.dispose(); const count = states.length;
  saver.acknowledge('second'); saver.fail();
  assert.equal(states.length, count);
});

test('失败后纯选择不重试，撤销至保存基线清除错误，重做可再次保存', async () => {
  const states = [];
  let timer, writes = 0;
  const saver = createCanvasAutosave({
    schedule: fn => (timer = fn), cancel: id => { if (timer === id) timer = null; },
    onState: state => states.push(state), onError: error => assert.equal(error.status, 413),
  });
  const edit = async key => {
    saver.update(() => key, true, async () => {
      saver.start();
      if (++writes === 1) {
        saver.fail();
        throw Object.assign(new Error('超过限制'), { status: 413 });
      }
      saver.acknowledge(key);
    });
    timer();
    await new Promise(resolve => setImmediate(resolve));
  };
  saver.acknowledge('a');
  await edit('b');
  await edit('b');
  assert.equal(writes, 1);
  assert.equal(states.at(-1), 'error');
  await edit('a');
  assert.equal(states.at(-1), 'idle');
  await edit('b');
  assert.equal(writes, 2);
  assert.equal(states.at(-1), 'success');
});

test('真实 Hook 只在防抖与离开检查按需序列化，暂停期间仍拦截，禁用取消排队', async () => {
  const { serializeCanvasDocument } = await import('../src/components/canvas/CanvasDocument.js');
  const keySource = readFileSync(new URL('../src/components/canvas/UseCanvasServerState.js', import.meta.url), 'utf8');
  const canvasSaveKey = runInNewContext(keySource.match(/export (function canvasSaveKey[\s\S]*?\n})/)[1] + ';canvasSaveKey');
  const source = readFileSync(new URL('../src/components/canvas/UseCanvasAutosave.js', import.meta.url), 'utf8')
    .replace(/^import .*;$/gm, '').replace('export function', 'function');
  const effects = [], listeners = new Map(), states = [], jobs = new Set(), ref = { current: null };
  let serializations = 0, writes = 0, exits = 0;
  const use = runInNewContext(source + ';useCanvasAutosave', {
    useState: () => ['idle', state => states.push(state)], useLayoutEffect: fn => effects.push(fn), useRef: () => ref,
    createCanvasAutosave: args => createCanvasAutosave({ ...args,
      schedule: fn => { jobs.add(fn); return fn; }, cancel: fn => jobs.delete(fn) }),
    hasCanvasLocalUploadDraft, canvasSaveKey,
    serializeCanvasDocument: (...args) => { serializations++; return serializeCanvasDocument(...args); },
    showGlobalToast: () => {},
    window: { location: { href: '/canvas' }, confirm: () => false, history: { pushState() {} },
      addEventListener: (name, fn) => listeners.set(name, fn), removeEventListener: name => listeners.delete(name) },
  });
  const acknowledgeRef = { current: null };
  const props = { enabled: false, nodes: [], acknowledgeRef, persist: async () => {
    writes++;
    acknowledgeRef.current(serializeCanvasDocument(props.nodes));
  } };
  const render = fields => {
    const hook = use(Object.assign(props, fields));
    effects.at(-1)();
    return hook;
  };
  use(props);
  const cleanup = effects[0]();
  effects[1]();
  const draft = x => [{ id: 'n', type: 'text', position: { x, y: 0 }, data: {} }];
  render({ nodes: draft(0) });
  assert.equal(ref.current.dirty(), false);
  acknowledgeRef.current(serializeCanvasDocument(props.nodes));
  render({ enabled: true });
  assert.equal(serializations, 0);
  assert.equal(states.includes('pending'), false);
  await ref.current.flush();
  assert.equal(states.includes('pending'), false);
  assert.equal(writes, 0);
  serializations = 0;
  for (let i = 1; i <= 20; i++) render({ nodes: draft(i) });
  assert.equal(serializations, 0);
  assert.equal(jobs.size, 1);
  for (const job of jobs) job();
  jobs.clear();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(serializations, 1);
  assert.equal(writes, 1);
  const hook = render({ nodes: draft(21), paused: true });
  let prevented = 0;
  listeners.get('beforeunload')({ preventDefault() { prevented++; } });
  listeners.get('popstate')({ stopImmediatePropagation() { prevented++; } });
  await hook.leave(() => exits++);
  assert.equal(prevented, 2);
  assert.equal(exits, 0);
  assert.equal(serializations, 2);
  assert.equal(writes, 1);
  const resumed = render({ paused: false, nodes: draft(22) });
  await resumed.leave(() => exits++);
  assert.equal(exits, 1);
  assert.equal(writes, 2);
  assert.equal(serializations, 3);
  states.length = 0;
  render({ nodes: [{ ...draft(22)[0], selected: true }] });
  assert.equal(states.includes('pending'), false);
  assert.equal(await ref.current.flush(), true);
  assert.equal(states.includes('pending'), false);
  assert.equal(writes, 2);
  assert.equal(serializations, 4);
  render({ nodes: draft(23) });
  render({ enabled: false });
  assert.equal(jobs.size, 0);
  assert.equal(ref.current.dirty(), false);
  assert.equal(serializations, 4);
  cleanup();
});
