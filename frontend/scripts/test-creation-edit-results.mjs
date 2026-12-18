import assert from 'node:assert/strict';
import test from 'node:test';
import { flush, hookFixture } from './lib/workbench-hook-harness.mjs';
import { deferred, mockFetch, request } from './lib/mio-contract-harness.mjs';
import { creationEditScope, visibleCreationEdits } from '../src/components/creation/CreationEditResults.js';

const pending = { id: 'pending:1', pending: true };
const result = { id: 'pending:1', backendId: 'asset-result', originalUrl: '/original.png', imageUrl: '/original.png' };
assert.deepEqual(visibleCreationEdits([pending], []), [pending]);
assert.deepEqual(visibleCreationEdits([result], []), [result]);
assert.deepEqual(visibleCreationEdits([result], [{ type: 'image', status: 'done', backendId: 'asset-result', imageUrl: '/thumbnail.webp' }]), []);
assert.deepEqual(visibleCreationEdits([result], [{ type: 'image', status: 'done', originalUrl: '/original.png' }]), []);
assert.deepEqual(visibleCreationEdits([result], [{ type: 'image', status: 'done', backendId: 'different' }]), [result]);
assert.notEqual(creationEditScope({ id: 'first', imageUrl: '/1' }), creationEditScope({ id: 'second', imageUrl: '/2' }));
assert.equal(creationEditScope({ assetId: 'asset', backendId: 'record' }), 'creation:asset');
console.log('创作编辑结果测试通过：占位、即时结果、资产去重、缩略图与原图去重、逐卡归属');

const creation = await import('../src/api/creation.js');
const videoEdit = await import('../src/api/VideoEdit.js');
const { submitWorkbenchUpscale } = await import('../src/stores/videoEditStore.js');
const { apiListAssetHistory, resolveAssets } = await import('../src/api/assets.js');
const { apiGetLiveMaterialAsset } = await import('../src/api/liveMaterials.js');
const history = await import('../src/utils/WorkbenchHistory.js');
const jobs = await import('../src/utils/CreationPendingStore.js');
const messages = await import('../src/utils/ProviderModelMessages.js');

async function workbench(ownerId) {
  window.location = { search: '?tab=video' };
  request.setAuthSession({ userId: ownerId, sessionId: 'upscale-session' });
  const cursor = await hookFixture('../../src/components/assets/useAssetCursor.js', 'useAssetCursor', request);
  const listing = await hookFixture('../../src/components/creation/useWorkbenchHistory.js', 'useWorkbenchHistory', {
    ...history, apiListAssetHistory, resolveAssets, apiGetLiveMaterialAsset, useAssetCursor: cursor.render,
  });
  const generation = await hookFixture('../../src/components/creation/useCreationGeneration.js', 'useCreationGeneration', {
    ...creation, ...request, ...jobs, ...messages,
  });
  const views = {};
  const notices = [];
  const page = await hookFixture('../../src/pages/CreationPage.jsx', 'AccountCreationPage', {
    ...videoEdit, submitWorkbenchUpscale, getAuthRequestSignal: request.getAuthRequestSignal,
    useWorkbenchHistory: listing.render, useCreationGeneration: generation.render,
    useWorkbenchModelDirectory: () => ({}), useAssetDownloads: () => ({}),
    useCreationStore: { getState: () => ({ setAccount() {} }) }, showGlobalToast: (message, kind) => notices.push({ message, kind }),
    listAcceptedWorkbenchImageEdits: async () => [], settleAcceptedWorkbenchImageEdit() {},
    Fragment: 'fragment', CreationWorkspace: 'workspace', CreationPageOverlays: 'overlays',
    VideoEditSubmissionContext: { Provider: 'videoEdit' }, AssetDownloadProgress: 'downloads',
    element(type, props) { views[type] = props; },
  });
  return {
    notices,
    render() { page.render({ ownerId, isLoggedIn: true }); return views; },
    unmount() { page.unmount(); generation.unmount(); listing.unmount(); cursor.unmount(); },
  };
}

test('工作台超清关窗后刷新只续查原视频任务，登记后刷新视频历史并展示视频结果', async t => {
  const ownerId = 'upscale-owner';
  const id = crypto.randomUUID();
  const source = { assetId: crypto.randomUUID(), mediaType: 'video', historyId: crypto.randomUUID(),
    available: true, preview: { originalUrl: '/source.mp4' } };
  const assetId = crypto.randomUUID();
  const playbackUrl = '/enhanced.mp4';
  const options = { mode: 'upscale', resolution: '4k' };
  const originalJob = deferred();
  const calls = mockFetch([
    { items: [source] }, { assets: [{ assetId: source.assetId, available: true, originalUrl: '/signed.mp4' }], materials: [] },
    { id, state: 'accepted' }, { id, state: 'processing' },
    () => originalJob.promise,
    { items: [] }, { assetId, playbackUrl },
    { items: [{ historyId: crypto.randomUUID(), taskId: id, mediaType: 'video', assetId,
      available: true, preview: { originalUrl: playbackUrl } }] },
  ]);
  const first = await workbench(ownerId);
  first.render();
  await flush();
  const { grid } = first.render().workspace;
  await grid.onOpen(grid.cards[0]);
  const view = first.render();
  assert.equal(view.overlays.videoDetail.originalUrl, '/signed.mp4');
  const submitted = view.videoEdit.value(view.overlays.videoDetail, options);
  view.overlays.onVideoDetailClose();
  await flush();
  assert.equal(first.render().overlays.videoDetail, null);
  const [saved] = jobs.readWorkbenchPending(ownerId);
  assert.equal(saved.id, id);
  assert.equal(saved.type, 'video');
  assert.deepEqual(saved.edit, { kind: 'video', mode: 'upscale', sourceId: source.assetId });
  assert.equal(first.render().workspace.grid.jobs[0].id, id);
  first.unmount();
  await assert.rejects(submitted, { name: 'AbortError' });

  const restored = await workbench(ownerId);
  t.after(restored.unmount);
  restored.render();
  await flush();
  await assert.rejects(restored.render().videoEdit.value(source, options), /查看原任务/);
  assert.equal(calls.length, 6);
  originalJob.resolve(Response.json({ id, state: 'completed', outputs: [{ status: 'registered', assetId }] }));
  await flush();
  const { editResult } = restored.render().overlays;
  assert.equal(editResult.type, 'video');
  assert.equal(editResult.video_url, playbackUrl);
  assert.deepEqual(jobs.readWorkbenchPending(ownerId), []);
  await flush();
  const [card] = restored.render().workspace.grid.cards;
  assert.equal(card.assetId, assetId);
  assert.equal(card.type, 'video');
  const list = 'GET /api/v1/asset-history?mediaType=video&source=workbench&limit=20';
  const poll = 'GET /api/v1/compute/videos/' + id;
  assert.deepEqual(calls.map(({ url, options }) => (options.method ?? 'GET') + ' ' + url), [
    list, 'POST /api/v1/assets/resolve', 'POST /api/v1/compute/videos', poll,
    poll, list, 'GET /api/v1/assets/' + assetId, list,
  ]);
});

test('未知任务只允许核对原任务，另一段视频仍可超清并给出视频成功提示', async t => {
  const unknown = crypto.randomUUID();
  const id = crypto.randomUUID();
  const assetId = crypto.randomUUID();
  const calls = mockFetch([
    { items: [] }, { id: unknown, state: 'accepted' }, { id: unknown, state: 'unknown' },
    { id, state: 'accepted' }, { id, state: 'completed', outputs: [{ status: 'registered', assetId }] },
    { assetId, playbackUrl: '/upscaled.mp4' },
  ]);
  const page = await workbench('unknown-owner');
  t.after(page.unmount);
  const source = { assetId: crypto.randomUUID() };
  const options = { mode: 'upscale', resolution: '1080p' };
  page.render();
  await flush();
  await assert.rejects(page.render().videoEdit.value(source, options));
  await page.render().videoEdit.value(source, options);
  assert.equal(calls.length, 3);
  assert.match(page.notices.at(-1).message, /原任务/);
  await page.render().videoEdit.value({ assetId: crypto.randomUUID() }, options);
  assert.equal(page.notices.at(-1).kind, 'success');
  assert.match(page.notices.at(-1).message, /超清视频/);
});

test('工作台超清 408 未收到受理号，关窗和重新进入均不重发', async t => {
  const owner = 'uncertain-owner';
  const source = { assetId: crypto.randomUUID() };
  const options = { mode: 'upscale', resolution: '1080p' };
  const calls = mockFetch([
    { items: [] }, () => Response.json({ error: { code: 'VIDEO_ADMISSION_UNKNOWN' } }, { status: 408 }),
    { items: [] },
  ]);
  const page = await workbench(owner);
  page.render();
  await flush();
  await assert.rejects(page.render().videoEdit.value(source, options), /提交结果待确认/);
  await assert.rejects(page.render().videoEdit.value(source, options), /上次超清/);
  page.unmount();
  const reloaded = await workbench(owner);
  t.after(reloaded.unmount);
  reloaded.render();
  await flush();
  await assert.rejects(reloaded.render().videoEdit.value(source, options), /上次超清/);
  assert.equal(calls.filter(call => call.options.method === 'POST').length, 1);
});

test('会话存储写满时工作台仍保留当前账号提交未决状态', async t => {
  const { recoverVideoEdits } = await import('../src/stores/videoEditStore.js');
  const owner = 'full-storage';
  recoverVideoEdits(owner);
  const source = { assetId: crypto.randomUUID() };
  const options = { mode: 'upscale', resolution: '4k' };
  t.mock.method(sessionStorage, 'setItem', () => { throw new DOMException('full', 'QuotaExceededError'); });
  const calls = mockFetch([{ items: [] }, () => { throw new TypeError('connection lost'); }]);
  const page = await workbench(owner);
  t.after(page.unmount);
  page.render();
  await flush();
  await assert.rejects(page.render().videoEdit.value(source, options), /提交结果待确认/);
  await assert.rejects(page.render().videoEdit.value(source, options), /上次超清/);
  assert.equal(calls.length, 2);
});
