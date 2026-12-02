import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { deferred, mockFetch, request } from './lib/mio-contract-harness.mjs';
import { flush, hookFixture } from './lib/workbench-hook-harness.mjs';
import { creationHistoryPrefix } from '../src/utils/CreationHistoryScope.js';

const storeSource = readFileSync(new URL('../src/stores/creationStore.js', import.meta.url), 'utf8');
function createStore() {
  let state;
  const create = init => {
    state = init(update => { state = { ...state, ...(typeof update === 'function' ? update(state) : update) }; });
    return { getState: () => state };
  };
  return new Function('create', 'dedupeByMediaAliases', 'getCreationAssetMediaAliases',
    storeSource.replace(/^import .*;\n/gm, '').replace('export const', 'const') + '\nreturn useCreationStore;')(
    create, items => items, () => [],
  );
}
const row = id => ({ id, cards: [{ id, status: 'done' }] });
test('账号键不认领旧键，不同账号及特殊字符不碰撞', () => {
  assert.notEqual(creationHistoryPrefix('甲', 'image'), creationHistoryPrefix('乙', 'image'));
  assert.notEqual(creationHistoryPrefix('a:b', 'image'), creationHistoryPrefix('a%3Ab', 'image'));
  assert.throws(() => creationHistoryPrefix(null, 'image'));
});
test('换账号清除结果、收藏、等待及分页，同账号不重置', () => {
  const store = createStore();
  store.getState().setAccount('甲');
  store.getState().addGeneration('image', row('甲的图片'));
  store.getState().toggleFavorite('甲的收藏');
  store.getState().updateHistoryMeta('video', { page: 8, loading: true, error: '旧错误' });
  store.getState().setAccount('甲');
  assert.equal(store.getState().generationsByTab.image.length, 1);
  store.getState().setAccount('乙');
  assert.deepEqual(store.getState().generationsByTab, { image: [], video: [], dubbing: [], music: [] });
  assert.equal(store.getState().favorites.size, 0);
  assert.equal(store.getState().pendingFavoriteToggles.size, 0);
  assert.deepEqual(store.getState().historyMeta.video, { page: 0, loading: false, initialized: false, hasMore: true });
  store.getState().setAccount(null);
  assert.equal(store.getState().ownerId, null);
});
const { apiListAssetHistory } = await import('../src/api/assets.js');
const activeCursor = () => hookFixture('../../src/components/assets/useAssetCursor.js', 'useAssetCursor', request);
const scopeId = mediaType => ({ userId: 'user-a', sessionId: 'session-' + mediaType });

for (const mediaType of ['image', 'video', 'audio']) {
  test(mediaType + ' 历史按同一账号和访问代际核验，拒绝迟到响应', async () => {
    request.setAuthSession(scopeId(mediaType));
    const wait = deferred();
    const calls = mockFetch([() => wait.promise]);
    const hook = await activeCursor();
    const read = page => apiListAssetHistory({ ...page, source: 'workbench', mediaType });
    hook.render(read, { queryKey: mediaType });
    await flush();
    request.setAuthSession({ userId: 'user-a', sessionId: 'new-' + mediaType });
    wait.resolve(Response.json({ items: [{ historyId: 'old' }], nextCursor: 'opaque' }));
    await flush();
    assert.deepEqual(hook.render(read, { queryKey: mediaType }).items, []);
    assert.match(calls[0].url, /source=workbench/);
    hook.unmount();
  });
}

test('清空触发修订后，旧分页被取消；同一新版分页请求只发送一次', async () => {
  request.setAuthSession(scopeId('clear'));
  const previous = deferred();
  let reads = 0;
  const read = () => {
    reads++;
    return reads === 1 ? previous.promise : Promise.resolve({ items: [{ historyId: 'new' }], nextCursor: null });
  };
  const hook = await activeCursor();
  hook.render(read, { queryKey: 'image', revision: 0 });
  await flush();
  hook.render(read, { queryKey: 'image', revision: 1 });
  hook.render(read, { queryKey: 'image', revision: 1 });
  await flush();
  previous.resolve({ items: [{ historyId: 'deleted' }], nextCursor: null });
  await flush();
  assert.deepEqual(hook.render(read, { queryKey: 'image', revision: 1 }).items, [{ historyId: 'new' }]);
  assert.equal(reads, 2);
  hook.unmount();
});
