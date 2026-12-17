import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { parseSync } from 'vite';
import { createTestViteServer } from './lib/create-test-vite-server.mjs';
import { getAssetPageKey } from '../src/utils/assetsBatchAdapter.js';

const read = path => readFileSync(new URL('../src/' + path, import.meta.url), 'utf8');
const source = read('components/assets/AssetsProjectPanel.jsx');
// 按声明选择分页回调，不执行相邻的主体定稿等无关 Hook。
const component = parseSync('AssetsProjectPanel.jsx', source).program.body
  .find(node => node.type === 'ExportDefaultDeclaration').declaration;
const callbacks = ['loadStoryboardPageCards', 'loadFirstPage', 'loadMorePage'];
const body = component.body.body.filter(node => callbacks.includes(node.declarations?.[0]?.id.name))
  .map(node => source.slice(node.start, node.end)).join('\n');

const pagination = read('hooks/useAssetPagination.js');
const hookBody = parseSync('useAssetPagination.js', pagination).program.body
  .filter(node => node.type !== 'ImportDeclaration')
  .map(node => node.declaration ?? node)
  .map(node => pagination.slice(node.start, node.end)).join('\n');
const bindPagination = new Function('useCallback', 'useState', hookBody + '\nreturn useAssetPagination;');

function panel(projectId, { apiGetStoryboards, ...dependencies }) {
  const generation = { current: 0 }, requests = [], errors = [];
  let assets = {}, pageMeta = {};
  const useCallback = fn => fn;
  // 真实分页 hook 每次写入新状态。重取回调以使用最新的 pageMeta，保留请求代际与并发锁。
  const useAssetPagination = bindPagination(useCallback, () => [pageMeta, update => { pageMeta = update(pageMeta); }]);
  const bindings = {
    ...dependencies, useCallback, getAssetPageKey, listGeneration: generation,
    morePending: { current: null }, visiblePageKey: { current: null },
    setAssetsMap: fn => { assets = typeof fn === 'function' ? fn(assets) : fn; }, setAssetsOwnerKey() {},
    invalidate() {}, K: { projectAssets: id => id }, applySubjectMeta() {},
    apiGetStoryboards: (id, options) => { requests.push(options); return apiGetStoryboards(id, options); },
    console: { error: (_message, error) => errors.push(error) },
  };
  const render = () => {
    const env = { ...bindings, ...useAssetPagination() };
    return new Function(...Object.keys(env), body + '\nreturn { loadFirstPage, loadMorePage };')(...Object.values(env));
  };
  return {
    first: () => render().loadFirstPage(projectId, 'storyboard'),
    more: () => render().loadMorePage(projectId, 'storyboard'),
    stop: () => generation.current++, requests, errors,
    state: () => ({ cards: assets.storyboard || [], meta: pageMeta[getAssetPageKey(projectId, 'storyboard')] }),
  };
}

function fixture(total, media = async (_project, id) => [{ id, url: 'image', media_type: 'image' }]) {
  return panel('p', {
    normalizeStoryboard: shot => shot, apiGetEpisodes: async () => [], apiListStoryboardMediaCandidates: media,
    apiGetStoryboards: async (_id, { offset, limit }) =>
      Array.from({ length: Math.max(0, Math.min(limit, total - offset)) }, (_, i) => ({ id: offset + i })),
  });
}

test('超过200条可加载后续页且结束', async () => {
  const f = fixture(401); await f.first(); await f.more(); await f.more(); await f.more();
  assert.equal(f.state().cards.length, 401);
  assert.deepEqual(f.state().cards.map(card => card.id), Array.from({ length: 401 }, (_, id) => id));
  assert.deepEqual(f.requests.map(r => r.offset), [0, 200, 400]);
  assert.equal(f.state().meta.hasMore, false);
});
test('满页需探测下一页，不能提前结束', async () => {
  const f = fixture(200); await f.first(); assert.equal(f.state().meta.hasMore, true);
  await f.more(); assert.equal(f.state().meta.hasMore, false);
});
test('没有媒体的页仍按原始分镜数前进', async () => {
  const f = fixture(201, async (_p, id) => id < 200 ? [] : [{ id, url: 'image' }]);
  await f.first(); assert.equal(f.state().cards.length, 0); assert.equal(f.state().meta.hasMore, true);
  await f.more(); assert.equal(f.state().cards[0].id, 200);
});
test('候选失败保留原页及偏移，重试不漏页', async () => {
  let fail = true;
  const f = fixture(201, async (_p, id) => { if (id === 200 && fail) throw new Error('网络'); return [{ id, url: 'image' }]; });
  await f.first(); await f.more();
  assert.equal(f.state().cards.length, 200); assert.equal(f.state().meta.cursor, 200);
  assert.equal(f.state().meta.failedPhase, 'more');
  assert.equal(f.state().meta.hasMore, true);
  assert.deepEqual(f.errors.map(error => error.message), ['网络']);
  fail = false; await f.more(); assert.equal(f.state().cards.length, 201);
  assert.deepEqual(f.requests.map(request => request.offset), [0, 200, 200]);
  assert.equal(f.state().meta.hasMore, false);
});
test('并发最多4，切换访问后不继续派发或写回', async () => {
  const pending = [];
  const f = fixture(201, (_p, id) => new Promise(resolve => pending.push(() => resolve([{ id, url: 'image' }]))));
  const read = f.first(); await new Promise(resolve => setImmediate(resolve));
  assert.equal(pending.length, 4); f.stop(); pending.forEach(resolve => resolve()); await read;
  assert.equal(pending.length, 4); assert.equal(f.state().cards.length, 0);
});

test('Mio 按集读取当前版本，跨空版本拼页后仍按原始镜头翻页，保留定稿和正确的集号', async t => {
  const server = await createTestViteServer({
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] }, appType: 'custom',
  });
  t.after(() => server.close());
  const { apiGetEpisodes } = await server.ssrLoadModule('/src/api/subject.js');
  const { apiGetStoryboards, apiListStoryboardMediaCandidates } = await server.ssrLoadModule('/src/api/storyboard.js');
  const { normalizeStoryboard } = await server.ssrLoadModule('/src/utils/storyboardDataAdapter.js');
  const id = i => '00000000-0000-4000-8000-' + String(i).padStart(12, '0');
  const projectId = id(1000);
  const episodes = [1, 3, 7].map(episodeNumber => ({ id: id(episodeNumber), projectId, episodeNumber }));
  const shots = Array.from({ length: 201 }, (_, i) => {
    const episode = i < 199 ? episodes[0] : episodes[2];
    return { id: id(i + 100), projectId, episodeId: episode.id, setId: id(20 + episode.episodeNumber), revision: 1,
      shotNumber: i < 199 ? i + 1 : i - 198, sortOrder: i, durationSeconds: 4, creationForm: { references: [] },
      ...(i === 199 ? { finalVideoCandidateId: id(900), finalVideoAssetId: id(901) } : {}) };
  });
  const episodeReads = [], candidateReads = [], signatures = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(options.credentials, 'include');
    if (url !== '/api/v1/assets/resolve') assert.equal(options.method ?? 'GET', 'GET');
    if (url === '/api/v1/drama-projects/' + projectId + '/episodes') return Response.json({ items: episodes });
    const episode = episodes.find(entry => url === '/api/v1/drama-episodes/' + entry.id + '/storyboard');
    if (episode) {
      episodeReads.push(episode.episodeNumber);
      if (episode.episodeNumber === 3) return Response.json({ set: null, shots: [] });
      return Response.json({ set: { id: id(20 + episode.episodeNumber), projectId, episodeId: episode.id, revision: 1 },
        shots: shots.filter(shot => shot.episodeId === episode.id) });
    }
    if (url === '/api/v1/assets/resolve') {
      const { dramaProjectId, assetIds } = JSON.parse(options.body);
      signatures.push([options.method, dramaProjectId, assetIds]);
      return Response.json({ assets: assetIds.map(assetId => assetId === id(902) ? { assetId, available: false }
        : { assetId, available: true, originalUrl: 'https://media.invalid/signed/' + assetId, posterUrl: 'https://media.invalid/poster/' + assetId }) });
    }
    const shotId = url.match(/^\/api\/v1\/drama-shots\/([^/]+)\/candidates$/)?.[1];
    if (!shotId) throw new Error('意外请求 ' + url);
    candidateReads.push(shotId);
    const items = [];
    if (shotId === shots[199].id) items.push(
      { id: id(899), shotId, assetId: id(898), mediaType: 'image' },
      { id: id(900), shotId, assetId: id(901), mediaType: 'video' },
    );
    if (shotId === shots[200].id) items.push(
      { id: id(903), shotId, assetId: id(902), mediaType: 'video' },
      { id: id(904), shotId, assetId: id(905), mediaType: 'image' },
    );
    return Response.json({ revision: 1, finalImageCandidateId: null, finalVideoCandidateId: shotId === shots[199].id ? id(900) : null, items });
  });
  const f = panel(projectId, { apiGetEpisodes, apiGetStoryboards, apiListStoryboardMediaCandidates, normalizeStoryboard });
  await f.first();
  assert.deepEqual(f.errors, []);
  assert.deepEqual(episodeReads, [1, 3, 7]);
  assert.equal(f.state().meta.cursor, 200);
  assert.equal(f.state().meta.hasMore, true);
  assert.deepEqual(f.state().cards.map(card => card.name), ['第7集_分镜01']);
  const [first] = f.state().cards;
  assert.equal(first.storyboard.backendId, shots[199].id);
  assert.equal(first.videoUrl, 'https://media.invalid/signed/' + id(901));
  assert.equal(first.candidates.at(-1).is_finalized, true);
  await f.more();
  assert.deepEqual(f.requests.map(({ offset, limit }) => [offset, limit]), [[0, 200], [200, 200]]);
  assert.deepEqual(f.errors, []);
  assert.deepEqual(candidateReads, shots.map(shot => shot.id));
  assert.deepEqual(f.state().cards.map(card => card.name), ['第7集_分镜01', '第7集_分镜02']);
  assert.deepEqual(f.state().cards[1].candidates.map(item => item.assetId), [id(905)]);
  assert.equal(f.state().meta.hasMore, false);
  assert.equal(f.state().meta.cursor, 201);
  assert.ok(signatures.every(([method, owner]) => method === 'POST' && owner === projectId));
  assert.deepEqual(new Set(signatures.flatMap(([, , ids]) => ids)), new Set([id(898), id(901), id(902), id(905)]));
});
