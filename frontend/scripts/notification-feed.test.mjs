import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { notificationKey, mergeConfirmedReads } from '../src/utils/NotificationReadState.js';

async function mount(fetchPage, activeTab = 'system') {
  const states = [], effects = [], calls = [];
  const source = (await readFile(new URL('../src/hooks/useNotificationFeed.js', import.meta.url), 'utf8'))
    .replace(/^import .*;$/gm, '').replace('export default function', 'function');
  const request = async (params) => { calls.push(params); return fetchPage(params); };
  const useState = (value) => {
    const index = states.length;
    states.push(value);
    return [value, next => { states[index] = typeof next === 'function' ? next(states[index]) : next; }];
  };
  const hook = new Function('useState', 'useRef', 'useCallback', 'useEffect', 'apiGetNotifications',
    'apiGetUserAnnouncements', 'notificationKey', 'mergeConfirmedReads', source + '\nreturn useNotificationFeed;')(
    useState, current => ({ current }), fn => fn, fn => effects.push(fn), request, request, notificationKey, mergeConfirmedReads);
  const confirmedReads = { current: new Set() };
  const deletedIds = { current: new Set() };
  const feed = hook({ open: true, userId: 'u', activeTab, confirmedReads, deletedIds });
  const cleanup = effects[0]();
  return { feed, states, calls, cleanup, confirmedReads, deletedIds };
}
const flush = () => new Promise((resolve) => setImmediate(resolve));

test('公告每次请求10条，追加去重并保留已读，末页停止请求', async () => {
  const h = await mount(async ({ page }) => ({ items: page === 1 ? [{ id: 'a', isRead: false }] : [{ id: 'a', isRead: false }, { id: 'b', isRead: false }], hasMore: page === 1 }));
  await flush();
  h.confirmedReads.current.add('announcement:a');
  await h.feed.loadNotifications();
  await h.feed.loadNotifications();
  assert.deepEqual(h.calls.map(({ page, pageSize }) => [page, pageSize]), [[1, 10], [2, 10]]);
  assert.equal(h.states[0].length, 2);
  assert.equal(h.states[0][0].isRead, true);
  h.cleanup();
});

test('创作日志下一页失败保留内容，重试同页', async () => {
  let fail = true;
  const h = await mount(async ({ page }) => {
    if (page === 2 && fail) { fail = false; throw new Error('失败'); }
    return { items: [{ id: String(page), isRead: false }], hasMore: page === 1, nextCursor: page === 1 ? 'cursor-first' : null };
  }, 'creation');
  await flush();
  await h.feed.loadNotifications();
  assert.equal(h.states[0].length, 1);
  assert.equal(h.states[2], '失败');
  await h.feed.loadNotifications();
  assert.deepEqual(h.calls.map(({ page, cursor }) => [page, cursor]), [[1, undefined], [2, 'cursor-first'], [2, 'cursor-first']]);
  assert.equal(h.states[0].length, 2);
  h.cleanup();
});

test('在途重复触发不重复请求，卸载取消且不回写', async () => {
  let resolve;
  const h = await mount(() => new Promise((done) => { resolve = done; }));
  await h.feed.loadNotifications();
  assert.equal(h.calls.length, 1);
  h.cleanup();
  assert.equal(h.calls[0].signal.aborted, true);
  resolve({ items: [{ id: 'old', isRead: false }], hasMore: false });
  await flush();
  assert.equal(h.states[0].length, 0);
});
