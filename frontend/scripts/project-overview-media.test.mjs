import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { createTestViteServer } from './lib/create-test-vite-server.mjs';
import { createOverviewPageController } from '../src/utils/projectOverviewPageController.js';
import { projectOverviewMedia } from '../src/utils/projectOverviewMedia.js';
import { projectOverviewShots } from '../src/utils/projectOverviewShots.js';

const server = await createTestViteServer({ server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom' });
after(() => server.close());
const { apiReadOverviewCategory, apiRefreshOverviewMedia } = await server.ssrLoadModule('/src/api/ProjectOverviewMedia.js');
const { createAssetManagementApi } = await server.ssrLoadModule('/src/api/assetManagement.js');
const resource = (assetId, positionId) => ({ kind: 'business_reference', context: { type: 'drama_project', id: 'p' }, assetId, positionId });
const video = {
  assetId: 'v', mediaType: 'video', candidateId: 'c', displayPrompt: '缓慢推进', createdAt: 'candidate-date',
  generation: { modelName: '模型一', resolution: '720p', ratio: '4:3', durationSeconds: 5, generateAudio: false,
    mode: 'full', completedAt: 'generation-date', references: [{ assetId: 'a', role: 'reference_audio', mediaType: 'audio' }] },
  resource: resource('v', 'episode/e/shot-candidate/s'),
};
const preview = { assetId: 'v', available: true, originalUrl: '/raw', posterUrl: '/poster', previewVideoUrl: '/play',
  expiresIn: 600, durationSeconds: 4.98 };
function responses(t, ...items) {
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (path, { method, body }) => {
    requests.push({ path, method, body: body && JSON.parse(body) });
    return Response.json(items.shift());
  });
  t.after(() => assert.equal(items.length, 0));
  return requests;
}

test('V1 分镜保留未定稿和失效空位，游标切页，重签按本页输出去重，完成时间与候选分开', async t => {
  const shot = { id: 's', episodeId: 'e', name: '第1集 镜头1', finalizedMedia: video };
  const requests = responses(t, { items: [shot, { id: 'blank', episodeId: 'e', finalizedMedia: null },
    { ...shot, id: 's2', finalizedMedia: { ...video, resource: resource('v', 'episode/e/shot-candidate/s2') } }], nextCursor: 'a+b' },
    { assets: [preview] }, { items: [{ ...shot, id: 's3', finalizedMedia: { ...video, resource: resource('v', 'episode/e/shot-candidate/s3') } }], nextCursor: null },
    { assets: [{ assetId: 'v', available: false }] }, { assets: [{ ...preview, previewVideoUrl: '/renew' }] });
  let current;
  const controller = createOverviewPageController({ projectId: 'p', episodeId: 'e', readPage: apiReadOverviewCategory,
    onChange: value => { current = value.storyboards; } });
  await controller.read('storyboards');
  assert.equal(current.error, '');
  assert.equal(current.cursor, 'a+b');
  await controller.read('storyboards', current.cursor);
  assert.equal(current.cursor, null);
  assert.equal(requests[0].path, '/api/v1/drama-projects/p/overview/media?section=storyboards&limit=10&episodeId=e');
  assert.deepEqual(requests[1], { path: '/api/v1/assets/resolve', method: 'POST', body: { assetIds: ['v'], dramaProjectId: 'p' } });
  assert.match(requests[2].path, /cursor=a%2Bb/);
  const rows = projectOverviewShots(current.items).map(item => projectOverviewMedia(item, 'storyboards'));
  assert.equal(rows.length, 4);
  assert.equal(rows[1], null);
  assert.equal(rows[3], null);
  const media = rows[0];
  assert.deepEqual(media.resource, video.resource);
  assert.deepEqual([media.createdAt, media.candidateCreatedAt, media.prompt, media.ratio, media.resolution,
    media.duration, media.refMode, media.sound, media.poster_url, media.url, media.original_url],
    ['generation-date', 'candidate-date', '缓慢推进', '4:3', '720p', 5, 'full', false, '/poster', '/play', '/raw']);
  assert.equal(await apiRefreshOverviewMedia(media), media);
  assert.equal((await apiRefreshOverviewMedia({ ...media, expiresAt: 0 })).url, '/renew');
  assert.equal(requests.length, 5);
  controller.dispose();
});

test('音频和成片不带分集参数，保留音色和零声调，成片禁存', async t => {
  const clip = { id: 'clip', assetId: 'a', mediaType: 'audio', transcript: '原对白', voiceRef: 'voice',
    speed: 1.2, modelRef: 'model', voiceSnapshot: { name: '主角', source: 'system' }, parameters: { pitch: 0, volume: 1 },
    resource: resource('a', 'episode/e/shot-audio/s') };
  const render = { id: 'r', mediaType: 'video', assetId: 'v', versionName: 'V1', completedAt: 'export-date',
    resource: resource('v', 'episode/e/render/r') };
  const calls = responses(t, { items: [clip], nextCursor: null }, { assets: [{ ...preview, assetId: 'a',
    originalUrl: '/voice', previewVideoUrl: null }] }, { items: [render], nextCursor: null }, { assets: [preview] });
  const args = { projectId: 'p', episodeId: 'e', limit: 55 };
  const read = async section => projectOverviewMedia((await apiReadOverviewCategory({ ...args, section })).items[0], section);
  const audio = await read('audio');
  assert.deepEqual([audio.url, audio.prompt, audio.voiceSnapshot.name, audio.parameters.pitch, audio.speed, audio.createdAt],
    ['/voice', '原对白', '主角', 0, 1.2, undefined]);
  const film = await read('exports');
  assert.deepEqual([film.historicalExport, film.name, film.createdAt], [true, 'V1', 'export-date']);
  assert.equal(film.duration, undefined);
  assert.equal(calls[0].path, '/api/v1/drama-projects/p/overview/media?section=audio&limit=10');
  assert.equal(calls[2].path, '/api/v1/drama-projects/p/overview/media?section=exports&limit=10');
});

test('项目或输出不匹配时不签名，不以候选编号猜来源', async t => {
  const rows = [{ ...video, assetId: 'wrong' }, { ...video, resource: null },
    { ...video, resource: { ...video.resource, context: { type: 'drama_project', id: 'other' } } }];
  const calls = responses(t, ...rows.map(finalizedMedia => ({ items: [{ id: 's', episodeId: 'e', finalizedMedia }], nextCursor: null })));
  for (const _row of rows) await assert.rejects(apiReadOverviewCategory({ projectId: 'p', section: 'storyboards', episodeId: 'e' }), /来源不匹配/);
  assert.equal(calls.length, rows.length);
});

test('业务位置原样用于单个下载、清单和个人库，回执必须属于同一资产', async () => {
  let mismatch = true;
  const calls = [];
  const api = createAssetManagementApi({ writeStorage: () => undefined, request: async (path, { body }) => {
    calls.push({ path, body });
    return { items: [{ libraryItemId: 'copy', assetId: mismatch ? 'other' : 'v' }] };
  } });
  const source = video.resource;
  await api.downloads.resolve(source);
  await api.downloads.manifest([source]);
  await assert.rejects(api.library.save([source], 'folder'), /不匹配/);
  mismatch = false;
  const saved = await api.library.save([source], 'folder');
  assert.equal(saved.items[0].result.libraryItemId, 'copy');
  assert.deepEqual(calls[0], { path: '/v1/downloads/resolve', body: { source } });
  assert.deepEqual(calls[1], { path: '/v1/downloads/manifest', body: { items: [source] } });
  assert.equal(calls[2].path, '/v1/personal-library/saves');
  assert.equal(calls[2].body.targetFolderId, 'folder');
  assert.deepEqual(calls[2].body.sources, [source]);
  assert.equal(calls[2].body.requestId, calls[3].body.requestId);
});
