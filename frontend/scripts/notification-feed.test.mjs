import test from 'node:test';
import assert from 'node:assert/strict';
import { hookFixture, flush } from './lib/workbench-hook-harness.mjs';
import { apiGetNotificationDownloads } from '../src/api/user.js';
import { notificationKey, mergeConfirmedReads } from '../src/utils/NotificationReadState.js';

async function mount(fetchPage, activeTab = 'system') {
  const calls = [];
  const request = async (params) => { calls.push(params); return fetchPage(params); };
  const hook = await hookFixture('../../src/hooks/useNotificationFeed.js', 'useNotificationFeed', {
    apiGetNotifications: request, apiGetUserAnnouncements: request, notificationKey, mergeConfirmedReads,
  });
  const confirmedReads = { current: new Set() };
  const render = (open = true) => hook.render({ open, userId: 'u', activeTab, confirmedReads });
  return { feed: render(), render, calls, cleanup: hook.unmount, confirmedReads };
}

test('公告每次请求10条，追加去重并保留已读，末页停止请求', async () => {
  const h = await mount(async ({ page }) => ({ list: page === 1 ? [{ id: 'a', kind: 'announcement', unread: true }] : [{ id: 'a', kind: 'announcement' }, { id: 'b' }], total: 11 }));
  await flush();
  h.confirmedReads.current.add('announcement:a');
  await h.feed.loadNotifications();
  await h.feed.loadNotifications();
  assert.deepEqual(h.calls.map(({ page, pageSize }) => [page, pageSize]), [[1, 10], [2, 10]]);
  const { notifications } = h.render();
  assert.equal(notifications.length, 2);
  assert.equal(notifications[0].unread, false);
  h.cleanup();
});

test('创作日志下一页失败保留内容，重试同页', async () => {
  let fail = true;
  const h = await mount(async ({ page }) => {
    if (page === 2 && fail) { fail = false; throw new Error('失败'); }
    return { list: [{ id: String(page) }], hasMore: page === 1 };
  }, 'creation');
  await flush();
  await h.feed.loadNotifications();
  assert.equal(h.render().notifications.length, 1);
  assert.equal(h.render().loadError, true);
  await h.feed.loadNotifications();
  assert.deepEqual(h.calls.map(({ page }) => page), [1, 2, 2]);
  assert.equal(h.calls[0].type, 'creation_log');
  assert.equal(h.render().notifications.length, 2);
  h.cleanup();
});

test('在途重复触发不重复请求，关闭取消且不回写', async () => {
  let resolve;
  const h = await mount(() => new Promise((done) => { resolve = done; }));
  await h.feed.loadNotifications();
  assert.equal(h.calls.length, 1);
  h.render(false);
  assert.equal(h.calls[0].signal.aborted, true);
  resolve({ list: [{ id: 'old' }], total: 1 });
  await flush();
  assert.equal(h.render(false).notifications.length, 0);
  h.cleanup();
});

test('创作日志续页传回不透明游标，失败后保留同一游标重试', async () => {
  let attempts = 0;
  const h = await mount(async ({ page }) => {
    if (page === 2 && attempts++ === 0) throw new Error('offline');
    return { list: [{ id: String(page) }], hasMore: page === 1, nextCursor: page === 1 ? 'opaque-microseconds' : null };
  }, 'creation');
  await flush();
  await h.feed.loadNotifications();
  await h.feed.loadNotifications();
  assert.equal(h.calls[1].cursor, 'opaque-microseconds');
  assert.equal(h.calls[2].cursor, 'opaque-microseconds');
  assert.equal(h.render().notifications.length, 2);
  h.cleanup();
});

const file = { name: '云海.png', downloadUrl: 'https://files.example/cloud.png?sig=a%2Bb', expiresAt: '2026-12-22T10:00:00Z' };

test('原件链接按通知 ID 取回，不缓存，透传取消信号，允许空结果', async t => {
  const id = 'a/b ?#';
  const response = { notificationId: id, ttlSeconds: 86400, items: [file] };
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json(response));
  const controller = new AbortController();
  assert.deepEqual(await apiGetNotificationDownloads(id, { signal: controller.signal }), response);
  const [url, options] = fetch.mock.calls[0].arguments;
  assert.equal(url, '/api/v1/notifications/a%2Fb%20%3F%23/downloads');
  assert.equal(options.method ?? 'GET', 'GET');
  assert.equal(options.cache, 'no-store');
  controller.abort();
  assert.equal(options.signal.aborted, true);
  response.items = [];
  assert.deepEqual(await apiGetNotificationDownloads(id), response);
  assert.equal(fetch.mock.calls.length, 2);
});

test('下载响应归属、时效或任一原件字段异常时整次失败，不降级为空列表', async t => {
  const valid = { notificationId: 'n', ttlSeconds: 86400, items: [file] };
  const invalid = [
    null, {}, { ...valid, notificationId: 'other' }, { ...valid, ttlSeconds: '86400' },
    { ...valid, ttlSeconds: 0 }, { ...valid, items: {} }, { ...valid, items: [null] },
    { ...valid, items: [{ ...file, downloadUrl: 'javascript:void(0)' }] },
  ];
  for (const field of ['name', 'downloadUrl', 'expiresAt']) {
    for (const value of [undefined, 1, '  ']) invalid.push({ ...valid, items: [file, { ...file, [field]: value }] });
  }
  const fetch = t.mock.method(globalThis, 'fetch');
  for (const data of invalid) {
    fetch.mock.mockImplementation(async () => Response.json(data));
    await assert.rejects(apiGetNotificationDownloads('n'), /下载链接响应异常/, JSON.stringify(data));
  }
});
