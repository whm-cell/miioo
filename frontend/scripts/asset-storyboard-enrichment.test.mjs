import assert from 'node:assert/strict';
import test from 'node:test';
import { deferred, mockFetch, request } from './lib/mio-contract-harness.mjs';

const { enrichWithStoryboards } = await import('../src/api/assets.js');
const uuid = value => `a0000000-0000-4000-8000-${String(value).padStart(12, '0')}`;
const projectId = uuid(1);
const asset = { id: uuid(2), category: 'storyboard', asset_type: 'image', file_url: '/final.png', is_primary: false };
const overview = (shots = []) => ({ media: { shots } });
const finalShot = { shotId: uuid(3), imageAssetId: asset.id, videoAssetId: uuid(4) };

test.beforeEach(() => request.setAuthSession({ userId: 'asset-user', sessionId: 'asset-session' }));

test('空输入、非分镜分类和已失效读取不会请求总览', async () => {
  const calls = mockFetch([]);
  assert.deepEqual(await enrichWithStoryboards(projectId, [], true), []);
  assert.deepEqual(await enrichWithStoryboards(projectId, [asset], false), [asset]);
  await assert.rejects(enrichWithStoryboards(projectId, [asset], true, { isCurrent: () => false }), { name: 'AbortError' });
  assert.equal(calls.length, 0);
});

test('万级镜头只读一次 Mio 总览，也能找到最后一个镜头的定稿', async () => {
  const shots = Array.from({ length: 9999 }, (_, index) => ({
    shotId: uuid(index + 20), imageAssetId: null, videoAssetId: null,
  }));
  const calls = mockFetch([overview([...shots, finalShot])]);
  assert.equal((await enrichWithStoryboards(projectId, [asset], true))[0].is_primary, true);
  assert.deepEqual(calls.map(call => call.url), [`/api/v1/drama-projects/${projectId}/overview`]);
  assert.equal(calls[0].options.method ?? 'GET', 'GET');
});

test('总览读取失败向上抛错，下一次读取可正常补全', async () => {
  const calls = mockFetch([
    () => Response.json({ error: { code: 'UNAVAILABLE', message: '总览暂不可用' } }, { status: 503 }),
    overview([finalShot]),
  ]);
  await assert.rejects(enrichWithStoryboards(projectId, [asset], true), { status: 503 });
  assert.equal((await enrichWithStoryboards(projectId, [asset], true))[0].is_primary, true);
  assert.equal(calls.length, 2);
});

for (const change of ['scope', 'account']) {
  test(`总览读取期间 ${change} 改变时拒绝发布旧数据`, async () => {
    const pending = deferred();
    const calls = mockFetch([() => pending.promise]);
    let current = true;
    const result = enrichWithStoryboards(projectId, [asset], true, change === 'scope' ? { isCurrent: () => current } : {});
    const rejected = assert.rejects(result, { name: 'AbortError' });
    if (change === 'scope') current = false;
    else request.setAuthSession({ userId: 'other-user', sessionId: 'other-session' });
    pending.resolve(Response.json(overview([finalShot])));
    await rejected;
    assert.equal(calls.length, 1);
  });
}

test('异常总览响应不会当作成功空分镜', async () => {
  mockFetch([{ media: {} }]);
  await assert.rejects(enrichWithStoryboards(projectId, [asset], true), /响应格式异常/);
});

test('定稿按稳定资产编号补全，保留原主标记、已有比例、其他分类和输入', async () => {
  const items = [
    asset, { ...asset, id: uuid(5), assetId: finalShot.videoAssetId, asset_type: 'video', ratio: '9:16' },
    { ...asset, id: uuid(6), file_url: '/other.png', is_primary: true, ratio: '16:9' },
    { ...asset, id: uuid(7), file_url: asset.file_url },
    { ...asset, category: 'character' },
  ];
  const original = structuredClone(items);
  mockFetch([overview([finalShot])]);
  const result = await enrichWithStoryboards(projectId, items, true);
  assert.deepEqual(result.map(item => item.is_primary), [true, true, true, false, false]);
  assert.equal(result[1].ratio, '9:16');
  assert.equal(result[2].ratio, '16:9');
  assert.equal(result[4], items[4]);
  assert.deepEqual(items, original);
});

test('成功空分镜保留原资产主标记', async () => {
  mockFetch([overview()]);
  assert.equal((await enrichWithStoryboards(projectId, [{ ...asset, is_primary: true }], true))[0].is_primary, true);
});
