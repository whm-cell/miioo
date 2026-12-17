import assert from 'node:assert/strict';
import test from 'node:test';
import { deferred, mockFetch, request } from './lib/mio-contract-harness.mjs';

const { getDramaMedia, apiDownloadDramaAsset, resolveProjectCover } = await import('../src/api/project.js');
const { apiListDramaShotCandidatesBatch } = await import('../src/api/dramaStoryboard.js');
const id = () => crypto.randomUUID();
const read = (project, ids, signal) => getDramaMedia(project, ids, { signal, reuse: true });
const asset = assetId => ({
  assetId, available: true, expiresIn: 600, contentType: 'image/jpeg',
  originalUrl: 'https://original.test/' + assetId, thumbnailUrl: 'https://thumb.test/' + assetId,
  downloadUrl: 'https://download.test/' + assetId,
});
const payload = (...assets) => ({ assets, materials: [] });
const body = call => JSON.parse(call.options.body);

test('同项目按资产去重，从请求发起计时，剩余 30 秒重签，卡片和下载各取正确地址', async t => {
  let now = 1_000_000;
  t.mock.method(Date, 'now', () => now);
  const [project, a, b] = [id(), id(), id()];
  const calls = mockFetch([
    () => { now += 8000; return Response.json(payload(asset(a))); },
    payload(asset(b)), payload(asset(a)),
    payload(asset(a)), () => new Response('', { status: 403 }),
    payload({ ...asset(a), downloadUrl: 'https://download.test/fresh' }), () => new Response('original'),
  ]);
  await read(project, [a, a]);
  assert.deepEqual(body(calls[0]).assetIds, [a]);
  assert.equal((await resolveProjectCover({ id: project, coverAssetId: a })).cover, asset(a).thumbnailUrl);
  now += 561000;
  const media = await read(project, [a, b]);
  assert.deepEqual(body(calls[1]).assetIds, [b]);
  assert.equal(media.get(a).expiresIn, 31);
  now += 1000;
  await read(project, [a, b]);
  assert.deepEqual(body(calls[2]).assetIds, [a]);
  const file = await apiDownloadDramaAsset(project, a);
  assert.equal(await file.text(), 'original');
  assert.deepEqual(calls.slice(3).map(call => call.url), [
    '/api/v1/assets/resolve', asset(a).downloadUrl, '/api/v1/assets/resolve', 'https://download.test/fresh',
  ]);
  assert.equal(calls[4].options.credentials, 'omit');
});

test('缺封面或预览片的视频复用 20 秒，返回真实签名余量，下一次读取只重签缺项', async t => {
  let now = 1_000_000;
  t.mock.method(Date, 'now', () => now);
  const project = id();
  const ids = [id(), id(), id()];
  const [noPoster, noPreview, ready] = ids.map(assetId => ({
    ...asset(assetId), contentType: 'video/mp4', thumbnailUrl: null,
    posterUrl: '/poster/' + assetId, previewVideoUrl: '/preview/' + assetId,
  }));
  const calls = mockFetch([
    payload({ ...noPoster, posterUrl: null }, { ...noPreview, previewVideoUrl: null }, ready),
    payload(noPoster, noPreview),
  ]);
  await read(project, ids);
  now += 19_999;
  const cached = await read(project, ids);
  assert.equal(calls.length, 1);
  assert.equal(cached.get(noPoster.assetId).posterUrl, null);
  assert.equal(cached.get(noPreview.assetId).previewVideoUrl, null);
  assert.deepEqual([...cached.values()].map(item => item.expiresIn), [580, 580, 580]);
  now += 1;
  const refreshed = await read(project, ids);
  assert.deepEqual(calls.map(call => body(call).assetIds), [ids, ids.slice(0, 2)]);
  assert.equal(refreshed.get(noPoster.assetId).posterUrl, noPoster.posterUrl);
  assert.equal(refreshed.get(noPreview.assetId).previewVideoUrl, noPreview.previewVideoUrl);
  now += 21_000;
  assert.deepEqual([...(await read(project, ids)).values()].map(item => item.expiresIn), [579, 579, 559]);
  assert.equal(calls.length, 2);
});

test('缺派生视频的复用窗口不越过 30 秒签名安全余量', async t => {
  let now = 1_000_000;
  t.mock.method(Date, 'now', () => now);
  const project = id(), videoId = id();
  const video = { ...asset(videoId), contentType: 'video/mp4', expiresIn: 40, thumbnailUrl: null };
  const calls = mockFetch([payload(video), payload({ ...video, expiresIn: 30 }), payload(video)]);
  await read(project, [videoId]);
  now += 9000;
  assert.equal((await read(project, [videoId])).get(videoId).expiresIn, 31);
  assert.equal(calls.length, 1);
  now += 1000;
  assert.equal((await read(project, [videoId])).get(videoId).expiresIn, 30);
  assert.equal((await read(project, [videoId])).get(videoId).expiresIn, 40);
  assert.equal(calls.length, 3);
});

test('交叠请求只合签缺项，单卡取消不撤销其他消费者，失败和不可用不缓存', async () => {
  const [project, a, b, c] = [id(), id(), id(), id()];
  const reply = deferred(), controller = new AbortController();
  const calls = mockFetch([
    () => reply.promise, payload(asset(c)), () => Response.json({}, { status: 403 }),
    payload({ assetId: b, available: false }), payload(asset(b)),
  ]);
  const exiting = read(project, [a], controller.signal);
  const remaining = read(project, [a, c]);
  controller.abort();
  reply.resolve(Response.json(payload(asset(a))));
  await assert.rejects(exiting, { name: 'AbortError' });
  assert.deepEqual([...(await remaining).keys()], [a, c]);
  assert.deepEqual(calls.map(call => body(call).assetIds), [[a], [c]]);
  await assert.rejects(read(project, [b]));
  assert.equal((await read(project, [b])).size, 0);
  assert.equal((await read(project, [b])).get(b).originalUrl, asset(b).originalUrl);
  assert.equal(calls.length, 5);
});

test('切项目、换账号和登出清空，迟到的签名不能进入新会话或持久化存储', async () => {
  const [a, p, other] = [id(), id(), id()];
  const late = deferred(), started = deferred();
  const calls = mockFetch([payload(asset(a)), payload(asset(a)), payload(asset(a)),
    () => { started.resolve(); return late.promise; }, payload(asset(a)), payload(asset(a))]);
  request.setAuthSession({ userId: id(), sessionId: id() });
  await read(p, [a]);
  await read(other, [a]);
  await read(p, [a]);
  request.setAuthSession({ userId: id(), sessionId: id() });
  const old = read(p, [a]);
  await started.promise;
  request.clearAuthSession();
  late.resolve(Response.json(payload(asset(a))));
  await assert.rejects(old, { name: 'AbortError' });
  await read(p, [a]);
  request.setAuthSession({ userId: id(), sessionId: id() });
  await read(p, [a]);
  assert.deepEqual(calls.map(call => body(call).dramaProjectId), [p, other, p, p, p, p]);
  for (const storage of [localStorage, sessionStorage]) {
    for (let i = 0; i < storage.length; i++) assert.doesNotMatch(storage.getItem(storage.key(i)), /https:\/\/(thumb|original|download)\.test/);
  }
  request.clearAuthSession();
});

test('候选批量读取跨镜去重，201 个不同资产复用现有 200 上限分块', async () => {
  const ids = Array.from({ length: 201 }, id);
  const shots = [id(), id()];
  const groups = [ids.slice(0, 108), ids.slice(102)];
  const calls = mockFetch([
    { shots: Object.fromEntries(groups.map((group, index) => [shots[index], {
      revision: 1, items: group.map(assetId => ({ id: id(), mediaType: 'image', assetId })),
    }])) },
    ...[0, 200].map(start => payload(...ids.slice(start, start + 200).map(asset))),
  ]);
  const result = await apiListDramaShotCandidatesBatch(id(), [...shots, shots[0]]);
  assert.equal(result[shots[1]][0].url, asset(ids[102]).originalUrl);
  assert.equal(result[shots[0]][102].thumbnail_url, asset(ids[102]).thumbnailUrl);
  assert.equal(calls.length, 3);
  assert.deepEqual(body(calls[0]), { shotIds: shots });
  assert.deepEqual(calls.slice(1).map(call => body(call).assetIds), [ids.slice(0, 200), ids.slice(200)]);
});
