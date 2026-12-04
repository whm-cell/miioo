import test from 'node:test';
import assert from 'node:assert/strict';
import { mockFetch } from './lib/mio-contract-harness.mjs';

const { apiGetUserAnnouncements, apiGetLatestAnnouncementPopup, apiMarkAnnouncementRead } =
  await import('../src/api/Announcements.js');
const item = { id: 'sample', title: '标题', body: '纯文本', publishedAt: '2026-12-01T00:00:00Z', isRead: false };

test('Mio 公告分页使用 pageSize，保留原回执且每次重读', async () => {
  const page = { items: [item], page: 2, pageSize: 20, hasMore: false };
  const calls = mockFetch([page, page]);
  assert.deepEqual(await apiGetUserAnnouncements({ page: 2 }), page);
  await apiGetUserAnnouncements({ page: 2 });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, '/api/v1/announcements?page=2&pageSize=20');
});

test('公告标读编码路径并发送明确的空 JSON，未读弹窗允许为 null', async () => {
  const calls = mockFetch([{ ok: true }, { announcement: null }]);
  assert.deepEqual(await apiMarkAnnouncementRead('a/b'), { ok: true });
  assert.equal(calls[0].url, '/api/v1/announcements/a%2Fb/read');
  assert.equal(calls[0].options.method, 'POST');
  assert.equal(calls[0].options.body, '{}');
  assert.equal(calls[0].options.headers.get('content-type'), 'application/json');
  assert.equal(await apiGetLatestAnnouncementPopup(), null);
  assert.equal(calls[1].url, '/api/v1/announcements/latest-popup');
});

test('公告读操作保留 Mio 错误码和请求号', async () => {
  mockFetch([() => Response.json({
    error: { code: 'ANNOUNCEMENT_NOT_FOUND', message: '公告不存在或未发布', requestId: 'test-id' },
  }, { status: 404 })]);
  await assert.rejects(apiMarkAnnouncementRead('sample'), {
    status: 404, code: 'ANNOUNCEMENT_NOT_FOUND', message: '公告不存在或未发布', requestId: 'test-id',
  });
});
