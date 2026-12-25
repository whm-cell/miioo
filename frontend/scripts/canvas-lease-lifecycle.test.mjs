import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { createCanvasEditLease } from '../src/components/canvas/CanvasEditLease.js';
import { createCanvasSaveSession } from '../src/components/canvas/CanvasSaveSession.js';

const drain = () => new Promise(resolve => setImmediate(resolve));
const hash = value => createHash('sha256').update(value).digest('hex');

test('只读无心跳，接管使用最新持有人，续约失效后不再写，重新确认后只释放新凭证一次', async t => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'] });
  const calls = [];
  const results = [
    { granted: false, holderId: hash('first') }, { granted: false, holderId: hash('second') },
    { granted: true }, { granted: true }, { granted: false },
    { granted: false, holderId: hash('third') }, { granted: true }, { granted: false },
  ];
  let state;
  const session = createCanvasEditLease('c', async (id, body, options) => {
    assert.equal(id, 'c');
    calls.push({ ...body, options });
    return results.shift();
  }, next => { state = next; }, () => true);
  await session.enter();
  assert.equal(state.kind, 'readonly');
  t.mock.timers.tick(60_000);
  assert.equal(calls.length, 1);
  await session.enter(true);
  assert.equal(calls[1].expectedHolderId, hash('first'));
  assert.equal(state.holderId, hash('second'));
  await session.enter(true);
  assert.equal(calls[2].expectedHolderId, hash('second'));
  const old = state.editor;
  assert.ok(old.current());
  t.mock.timers.tick(19_999);
  assert.equal(calls.length, 3);
  t.mock.timers.tick(1);
  await drain();
  assert.equal(calls[3].token, old.token);
  t.mock.timers.tick(20_000);
  await drain();
  assert.equal(state.kind, 'readonly');
  assert.equal(state.holderId, hash('third'));
  assert.equal(state.message, '画布已在别处打开');
  assert.equal(old.current(), false);
  t.mock.timers.tick(60_000);
  assert.equal(calls.length, 6);
  await session.enter(true);
  assert.equal(calls[6].expectedHolderId, hash('third'));
  const fresh = state.editor;
  assert.notEqual(fresh.token, old.token);
  old.lost();
  assert.ok(fresh.current());
  session.dispose();
  session.dispose();
  assert.equal(fresh.current(), false);
  assert.equal(calls[7].token, fresh.token);
  assert.equal(calls[7].options.keepalive, false);
  assert.deepEqual(calls.map(call => call.action),
    ['acquire', 'takeover', 'takeover', 'renew', 'renew', 'acquire', 'takeover', 'release']);
});

test('已离开的会话只释放迟到的成功授权，不开启心跳或覆盖新会话', async () => {
  const pending = Promise.withResolvers();
  const calls = [];
  const states = [];
  const lease = createCanvasEditLease('c', async (_, body) => {
    calls.push(body);
    return body.action === 'acquire' ? pending.promise : { granted: false };
  }, state => states.push(state.kind), () => true);
  const open = lease.enter();
  lease.dispose();
  pending.resolve({ granted: true });
  await open;
  assert.deepEqual(states, ['acquiring']);
  assert.deepEqual(calls.map(c => c.action), ['acquire', 'release']);
  assert.equal(calls[0].token, calls[1].token);
});

test('409 失权立即暂停，核权确认已有他人编辑，旧队列不读远端合并或重试', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const actions = [];
  let state;
  const lease = createCanvasEditLease('c', async (_, body) => {
    actions.push(body.action);
    return actions.length === 1 ? { granted: true } : { granted: false, holderId: 'b'.repeat(64) };
  }, next => { state = next; }, () => true);
  await lease.enter();
  const { editor } = state;
  const pending = Promise.withResolvers();
  const session = createCanvasSaveSession(async () => {
    actions.push('save');
    await pending.promise;
    editor.lost();
    throw Object.assign(new Error('失权'), { status: 409, code: 'CANVAS_EDIT_LOST' });
  }, undefined, { current: editor.current, read: async () => actions.push('read') });
  session.remember('c', { records: [] });
  const queued = Promise.allSettled([
    session.save('c', 1, { records: [] }), session.save('c', 1, { records: [] }),
    session.mutate(() => actions.push('mutate')), session.recover(),
  ]);
  pending.resolve();
  assert.deepEqual((await queued).map(r => r.status), Array(4).fill('rejected'));
  assert.equal(state.kind, 'readonly');
  assert.equal(editor.current(), false);
  t.mock.timers.tick(60_000);
  lease.dispose();
  assert.deepEqual(actions, ['acquire', 'save', 'acquire']);
});

test('接管先读完所有在途任务，未受理文本不重发，已受理任务只查询', async () => {
  const { listCanvasPending, takeOverCanvasNodes, followCanvasExecutions } = await import('../src/components/canvas/CanvasExecutionRecovery.js');
  const states = ['old', 'accepted'].map(nodeId => ({ nodeId, outputVersion: 0 }));
  const jobs = [{ canvasId: 'c', nodeId: 'accepted', executionId: 'e', status: 'running' }];
  const calls = [];
  const args = { canvasId: 'c', states, signal: new AbortController().signal, current: () => true,
    list: async (_, { cursor }) => {
      calls.push(cursor);
      return cursor ? { items: jobs } : { items: [], nextCursor: 'next' };
    } };
  const initialPending = await listCanvasPending(args);
  const nodes = states.map(({nodeId}) => ({ id: nodeId, type: 'text', data: {
    content: '保留正文', textSubmission: { status: 'preparing', clientSubmissionId: nodeId },
  } }));
  const restored = takeOverCanvasNodes(nodes, initialPending);
  assert.equal(restored[0].data.content, '保留正文');
  assert.equal(restored[0].data.textSubmission, undefined);
  assert.equal(restored[1].data.textSubmission, undefined);
  assert.deepEqual(restored[1].data.generationTaskIds, ['e']);
  await followCanvasExecutions({ ...args, initialPending, wait: async () => {},
    get: async (_, id) => { calls.push(id); return { ...jobs[0], status: 'succeeded' }; },
    apply: async (_, id) => calls.push(id), report: assert.fail });
  assert.deepEqual(calls, [undefined, 'next', null, 'e', 'accepted']);
});

const key = 'mio:canvas-edit-handoff:c';
function tabStorage(entries) {
  const items = new Map(entries);
  return {
    items, getItem: name => items.get(name) ?? null,
    setItem: (name, value) => items.set(name, value), removeItem: name => items.delete(name),
  };
}

for (const order of ['先释放', '迟到', '丢失', '期间换人']) {
  test(`同页刷新一次性交接，旧 release ${order}，复制标签不能继承编辑权`, async t => {
    t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: 1000 });
    const storage = tabStorage();
    const calls = [];
    const release = Promise.withResolvers();
    let owner;
    const request = async (id, body, options) => {
      calls.push({ id, body, options });
      const { action, token, expectedHolderId } = body;
      if (action === 'release') {
        if (options.keepalive && order !== '先释放') await release.promise;
        if (token !== owner) return { granted: false };
        owner = undefined;
      } else if (action === 'renew') {
        return { granted: token === owner };
      } else {
        if (owner && !(action === 'takeover' && expectedHolderId === hash(owner))) {
          return { granted: false, holderId: hash(owner) };
        }
        owner = token;
      }
      return { granted: true };
    };
    const open = async tab => {
      const page = {};
      page.session = createCanvasEditLease('c', request, state => { page.state = state; }, () => true,
        { storage: tab, getUserId: () => 'user' });
      t.after(() => page.session.dispose());
      await page.session.enter();
      return page;
    };
    const original = await open(storage);
    const first = original.state.editor;
    assert.equal(storage.items.size, 0);
    const copy = await open(tabStorage(storage.items));
    assert.equal(copy.state.kind, 'readonly');
    assert.equal(copy.state.holderId, hash(first.token));
    assert.equal(calls[1].body.action, 'acquire');
    t.mock.timers.tick(20_000);
    await drain();
    assert.equal(original.state.editor, first);
    assert.equal(storage.items.size, 0);
    original.session.preparePageHide();
    original.session.dispose();
    assert.equal(first.current(), false);
    assert.equal(calls.length, 4);
    assert.deepEqual(calls[3], { id: 'c', body: { action: 'release', token: first.token }, options: { keepalive: true } });
    assert.deepEqual(JSON.parse(storage.getItem(key)), { userId: 'user', holderId: hash(first.token), expiresAt: 81000 });
    assert.ok(!storage.getItem(key).includes(first.token));
    if (order === '期间换人') owner = 'another';
    const next = await open(storage);
    assert.equal(storage.items.size, 0);
    assert.deepEqual(calls[4].body, { action: 'takeover', token: calls[4].body.token, expectedHolderId: hash(first.token) });
    assert.notEqual(calls[4].body.token, first.token);
    if (order !== '丢失') release.resolve();
    await drain();
    if (order === '期间换人') {
      assert.equal(next.state.kind, 'readonly');
      assert.equal(next.state.holderId, hash('another'));
      assert.equal(owner, 'another');
    } else {
      assert.equal(next.state.editor.entry, 'acquire');
      assert.equal(next.state.editor.token, owner);
    }
    next.session.dispose();
    assert.equal(storage.items.size, 0);
  });
}

test('交接在首请求前删除，账号变化、空账号、过期、损坏、非小写摘要均只普通申请', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: 1000 });
  const valid = { userId: 'user', holderId: 'a'.repeat(64), expiresAt: 2000 };
  for (const record of [{ ...valid, userId: 'other' }, { ...valid, expiresAt: 1000 }, { ...valid, userId: '' },
    { ...valid, holderId: 'A'.repeat(64) }, { ...valid, holderId: 'bad' }, null]) {
    const storage = tabStorage([[key, record ? JSON.stringify(record) : '{']]);
    const calls = [];
    const lease = createCanvasEditLease('c', async (_, body) => {
      calls.push([body.action, storage.items.size]);
      return { granted: true };
    }, () => {}, () => true, { storage, getUserId: () => record?.userId === '' ? '' : 'user' });
    await lease.enter();
    lease.dispose();
    assert.deepEqual(calls, [['acquire', 0], ['release', 0]]);
  }
});

test('无摘要能力或存储受限仍能编辑，鉴权已变化也同步尝试释放一次', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  for (const restricted of [false, true]) {
    const storage = tabStorage();
    if (restricted) storage.getItem = storage.setItem = () => { throw new DOMException('denied', 'SecurityError'); };
    let signedIn = true;
    let state;
    const calls = [];
    const lease = createCanvasEditLease('c', async (_, body, options) => {
      calls.push([body.action, options?.keepalive]);
      return { granted: true };
    }, next => { state = next; }, () => signedIn, {
      storage, getUserId: () => 'me', digest: restricted ? hash : async () => undefined,
    });
    await lease.enter();
    assert.equal(state.kind, 'editing');
    signedIn = false;
    lease.preparePageHide();
    lease.preparePageHide();
    assert.deepEqual(calls, [['acquire', undefined], ['release', true]]);
    assert.equal(storage.items.size, 0);
  }
});

test('连续回焦与联网共用一次核权，近期确认跳过，后台过期只普通申请新令牌', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: 1000 });
  const calls = [];
  const changes = [];
  const renewal = Promise.withResolvers();
  const lease = createCanvasEditLease('c', async (_, body) => {
    calls.push(body);
    return body.action === 'renew' ? renewal.promise : { granted: true };
  }, next => changes.push(next), () => true);
  t.after(() => lease.dispose());
  await lease.enter();
  const first = changes.at(-1).editor;
  t.mock.timers.tick(14_999);
  await lease.verify();
  assert.equal(calls.length, 1);
  t.mock.timers.setTime(100_000);
  const probe = lease.verify();
  assert.equal(lease.verify(), probe);
  assert.equal(lease.retry(), probe);
  assert.equal(calls.length, 2);
  renewal.resolve({ granted: false });
  await probe;
  const next = changes.at(-1).editor;
  assert.deepEqual(changes.map(s => s.reason || s.kind), ['acquiring', 'editing', 'background', 'editing']);
  assert.deepEqual(calls.map(c => c.action), ['acquire', 'renew', 'acquire']);
  assert.equal(calls[1].token, first.token);
  assert.notEqual(next.token, first.token);
  assert.match(next.token, /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
  assert.equal(next.entry, 'reacquire');
  assert.equal(first.current(), false);
  next.lost(first.token);
  first.lost();
  await lease.verify();
  assert.ok(next.current());
  assert.equal(calls.length, 3);
});

test('断网与 5xx 暂停心跳，手动重连后原令牌续期，旧 editor 不复活', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: 1000 });
  const calls = [];
  const failures = [new TypeError('offline'), Object.assign(new Error('503'), { status: 503 })];
  let state;
  const lease = createCanvasEditLease('c', async (_, body) => {
    calls.push(body);
    if (body.action === 'renew' && failures.length) throw failures.shift();
    return { granted: true };
  }, next => { state = next; }, () => true);
  t.after(() => lease.dispose());
  await lease.enter();
  const first = state.editor;
  t.mock.timers.tick(20_000);
  await drain();
  assert.deepEqual(state, { kind: 'verifying', reason: 'network', message: '网络暂时不可用，已暂停保存' });
  assert.equal(first.current(), false);
  t.mock.timers.tick(120_000);
  assert.equal(calls.length, 2);
  await lease.verify();
  assert.equal(state.reason, 'network');
  await lease.retry();
  assert.equal(state.editor.entry, 'reacquire');
  assert.equal(state.editor.token, first.token);
  assert.equal(first.current(), false);
  assert.deepEqual(calls.map(c => c.action), ['acquire', 'renew', 'renew', 'renew']);
  const resumed = state.editor;
  lease.offline();
  assert.equal(state.reason, 'network');
  assert.equal(resumed.current(), false);
  await lease.verify();
  assert.equal(state.kind, 'editing');
});

test('核权未完成时的 pagehide 仅交接未过期的摘要，迟到续约不会激活页面', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: 1000 });
  for (const elapsed of [10_000, 60_000]) {
    const storage = tabStorage();
    const renew = Promise.withResolvers();
    let state;
    const calls = [];
    const lease = createCanvasEditLease('c', async (_, body) => {
      calls.push(body.action);
      return body.action === 'renew' ? renew.promise : { granted: true };
    }, next => { state = next; }, () => true, { storage, getUserId: () => 'me' });
    await lease.enter();
    const first = state.editor;
    lease.offline();
    const probe = lease.verify();
    t.mock.timers.tick(elapsed);
    lease.preparePageHide();
    assert.equal(storage.items.has(key), elapsed < 60_000);
    assert.deepEqual(calls, ['acquire', 'renew', 'release']);
    renew.resolve({ granted: true });
    await probe;
    assert.equal(first.current(), false);
    assert.equal(state.kind, 'verifying');
  }
});

test('归档、未登录、不存在、取消及非法回执不冒充占用或瞬时网络故障', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  for (const reply of [401, 404, 409, new DOMException('cancelled', 'AbortError'), { granted: false },
    { granted: false, holderId: 'illegal' }, {}]) {
    let state;
    const lease = createCanvasEditLease('c', async () => {
      if (typeof reply === 'number') throw Object.assign(new Error('拒绝'), { status: reply });
      if (reply instanceof Error) throw reply;
      return reply;
    }, next => { state = next; }, () => true);
    await lease.enter();
    assert.equal(state.kind, 'lost');
    lease.dispose();
  }
});

test('恢复申请遇断网，先续约核实未知回执，已授权不自锁，未授权才再次普通申请', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: 1000 });
  for (const accepted of [true, false]) {
    let owner, state;
    const storage = tabStorage();
    const calls = [];
    const lease = createCanvasEditLease('c', async (_, body) => {
      calls.push(body);
      if (body.action === 'renew') return { granted: owner === body.token };
      if (body.action === 'release') return { granted: true };
      if (owner) return { granted: false, holderId: hash(owner) };
      if (calls.length === 3) {
        if (accepted) owner = body.token;
        throw Object.assign(new Error('断网'), { isNetworkError: true });
      }
      owner = body.token;
      return { granted: true };
    }, next => { state = next; }, () => true, { storage, getUserId: () => 'me' });
    t.after(() => lease.dispose());
    await lease.enter();
    owner = undefined;
    lease.offline();
    await lease.verify();
    assert.equal(state.reason, 'network');
    await lease.retry();
    assert.equal(state.kind, 'editing');
    assert.equal(state.editor.entry, 'reacquire');
    assert.equal(state.editor.token, owner);
    assert.deepEqual(calls[3], { action: 'renew', token: calls[2].token });
    assert.deepEqual(calls.map(c => c.action), ['acquire', 'renew', 'acquire', 'renew', ...(accepted ? [] : ['acquire'])]);
    lease.preparePageHide();
    assert.equal(JSON.parse(storage.getItem(key)).holderId, hash(owner));
  }
});

for (const entry of ['acquire', 'takeover']) {
  for (const granted of [true, false]) {
    test(entry + ' 回执断网，' + (granted ? '续约确认' : '空闲后普通申请') + ' 保留首次入场意图且不自动接管', async t => {
      const calls = [];
      let state;
      const lease = createCanvasEditLease('c', async (_, body) => {
        calls.push(body);
        if (entry === 'takeover' && calls.length === 1) return { granted: false, holderId: 'a'.repeat(64) };
        if (body.action === entry && calls.filter(c => c.action === entry).length === 1) throw new TypeError('断网');
        if (body.action === 'renew') return { granted };
        return { granted: true };
      }, next => { state = next; }, () => true);
      t.after(() => lease.dispose());
      await lease.enter();
      if (entry === 'takeover') {
        assert.equal(state.kind, 'readonly');
        await lease.enter(true);
      }
      assert.equal(state.reason, 'network');
      const uncertain = calls.at(-1);
      await lease.retry();
      assert.equal(state.editor.entry, entry);
      assert.deepEqual(calls.slice(calls.indexOf(uncertain) + 1).map(c => c.action), granted ? ['renew'] : ['renew', 'acquire']);
      assert.equal(calls.find(c => c.action === 'renew').token, uncertain.token);
      lease.offline();
      await lease.verify();
      assert.equal(state.editor.entry, 'reacquire');
    });
  }
}

test('真实租约页首次断网不挂文档，普通重连保留实例，手动接管断网后只重挂一次', async t => {
  const React = await import('react');
  const { act, createElement, useEffect } = React;
  const { createRoot } = await import('react-dom/client');
  const { readFile } = await import('node:fs/promises');
  const { transformWithOxc } = await import('vite');
  const source = await readFile(new URL('../src/pages/CanvasPage.jsx', import.meta.url), 'utf8');
  const page = source.slice(source.indexOf('function CanvasLeasePage('), source.indexOf('function CanvasSession('));
  const { code } = await transformWithOxc(page, 'CanvasLeasePage.jsx', { jsx: { runtime: 'classic' } });
  const document = new EventTarget();
  globalThis.document = document;
  globalThis.window = Object.assign(new EventTarget(), { document, HTMLIFrameElement: class {} });
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const root = createRoot(Object.assign(new EventTarget(), { nodeType: 1, tagName: 'DIV', ownerDocument: document }));
  t.after(async () => {
    await act(async () => root.unmount());
    delete globalThis.document;
    delete globalThis.window;
    delete globalThis.IS_REACT_ACT_ENVIRONMENT;
  });
  const mounted = [], calls = [];
  const results = [null, { granted: true }, { granted: true }, { granted: false },
    { granted: false, holderId: hash('other') }, null, { granted: true }];
  const scope = {
    React, useEffect, useState: React.useState, useRef: React.useRef, useCallback: React.useCallback,
    createCanvasEditLease: t.mock.fn(createCanvasEditLease), getAuthSessionGeneration: () => 1, getAuthSessionUserId: () => 'u',
    async apiCanvasEditLease(_, { action }) {
      calls.push(action);
      if (action === 'release') return { granted: true };
      const result = results.shift();
      if (!result) throw new TypeError('断网');
      return result;
    },
    Button: 'button', CertificationDialog: 'dialog',
    CanvasSession({ editor }) {
      useEffect(() => { mounted.push(editor?.entry); }, []);
      return null;
    },
  };
  const LeasePage = new Function(...Object.keys(scope), code + '; return CanvasLeasePage;')(...Object.values(scope));
  // 保留真实组件的 key 和挂载周期，只截取提示条和确认弹窗的交互入口。
  let controls, session;
  function Probe() {
    const tree = LeasePage({ canvasId: 'c' });
    const children = React.Children.toArray(tree.props.children);
    session = children.find(child => child.type === scope.CanvasSession);
    controls = children.flatMap(child => [child, ...React.Children.toArray(child.props?.children)]);
    return session || null;
  }
  await act(async () => root.render(createElement(Probe)));
  // dispatchEvent 不等待异步监听器。等待真实 verify 返回的 Promise，包含 Web Crypto 摘要。
  const verify = t.mock.method(scope.createCanvasEditLease.mock.calls[0].result, 'verify');
  const event = type => act(async () => {
    window.dispatchEvent(new Event(type));
    if (type === 'online') await verify.mock.calls.at(-1).result;
  });
  const click = label => act(async () => controls.find(c => c.props?.children === label).props.onClick());
  assert.equal(session, undefined);
  assert.deepEqual(mounted, []);
  await event('online');
  assert.deepEqual(mounted, ['acquire']);
  await event('offline');
  await click('重新连接');
  assert.equal(session.props.editor.entry, 'reacquire');
  assert.deepEqual(mounted, ['acquire']);
  await event('offline');
  await event('online');
  assert.equal(session.props.leaseKind, 'readonly');
  await click('在此编辑');
  await act(async () => controls.find(c => c.type === 'dialog').props.onConfirm());
  assert.equal(session.props.leaseKind, 'verifying');
  assert.deepEqual(mounted, ['acquire']);
  await event('online');
  assert.deepEqual(mounted, ['acquire', 'takeover']);
  assert.deepEqual(calls, ['acquire', 'renew', 'renew', 'renew', 'acquire', 'takeover', 'renew']);
});
