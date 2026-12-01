import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createContext, SourceTextModule, SyntheticModule } from 'node:vm';

async function load(body, status = 200) {
  const calls = [];
  const invalidated = [];
  const context = createContext({ URLSearchParams, console });
  const stub = (exports) => new SyntheticModule(Object.keys(exports), function () {
    for (const [key, value] of Object.entries(exports)) this.setExport(key, value);
  }, { context });
  const modules = {
    './request.js': stub({ authFetch: async (url, options) => { calls.push({ url, options }); return new Response(JSON.stringify(body), { status }); } }),
    './error.js': stub({ getDisplayErrorMessage: (data, fallback) => data?.detail || fallback }),
    '../utils/cache.js': stub({ invalidate: (key) => invalidated.push(key) }),
    '../utils/cacheKeys.js': stub({ K: { announcementPopupPrefix: () => 'announcement:latest-popup:' } }),
  };
  const source = await readFile(new URL('../src/api/Announcements.js', import.meta.url), 'utf8');
  const api = new SourceTextModule(source, { context, initializeImportMeta: (meta) => { meta.env = { VITE_API_BASE_URL: 'https://example.test' }; } });
  await api.link((specifier) => modules[specifier]);
  await api.evaluate();
  return { api: api.namespace, calls, invalidated };
}

test('公告列表保留分页元数据、过滤无编号项，未读读取不缓存', async () => {
  const state = await load({ list: [{ id: '1', content: '正文', is_read: false }, {}], total: 41, page: 2, page_size: 20 });
  const result = await state.api.apiGetUserAnnouncements({ page: 2 });
  assert.equal(result.total, 41);
  assert.equal(result.page, 2);
  assert.equal(result.list.length, 1);
  assert.equal(result.list[0].unread, true);
  await state.api.apiGetUserAnnouncements({ page: 2 });
  assert.equal(state.calls.length, 2);
  assert.match(state.calls[0].url, /page=2&page_size=20/);
});
test('成功标记公告已读会编码编号并使弹窗缓存失效', async () => {
  const state = await load({ is_read: true });
  assert.deepEqual(await state.api.apiMarkAnnouncementRead('a/b'), { is_read: true });
  assert.equal(state.calls[0].url, 'https://example.test/api/announcements/a%2Fb/read');
  assert.equal(state.calls[0].options.method, 'POST');
  assert.equal(state.calls[0].options.body, undefined);
  assert.deepEqual(state.invalidated, ['announcement:latest-popup:']);
});
test('公告已读错误透传且不失效缓存', async () => {
  const state = await load({ detail: '公告不存在或未发布' }, 404);
  await assert.rejects(state.api.apiMarkAnnouncementRead('1'), /公告不存在或未发布/);
  assert.equal(state.invalidated.length, 0);
});
test('最新弹窗无候选正常返回空', async () => {
  const state = await load({ announcement: null });
  assert.equal(await state.api.apiGetLatestAnnouncementPopup(), null);
  assert.match(state.calls[0].url, /force=false/);
});
