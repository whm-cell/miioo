import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { crc32 } from 'node:zlib';
import { act, createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { createTestViteServer } from './lib/create-test-vite-server.mjs';
import { mountMedia } from './lib/media-dom.mjs';
import { deferred, mockFetch, request } from './lib/mio-contract-harness.mjs';
import { assetWorkspacePath, readAssetWorkspaceQuery } from '../src/utils/AssetWorkspaceRoute.js';
import { assetCardPreviewUrl, materialImportReceipt, restoredAssetMessage } from '../src/components/assets/AssetLibraryUtils.js';
import { reconcileAssetSelection, selectAllLoadedAssets } from '../src/hooks/useAssetSelection.js';
import { createAssetDownloadStage, recoverAssetDownloadStages, saveAssetDownload } from '../src/utils/AssetDownloadOutput.js';

const assets = await import('../src/api/assets.js');
const downloads = await import('../src/api/download.js');
const user = await import('../src/api/user.js');
const { default: useStorageUsage } = await import('../src/hooks/useStorageUsage.js');

const id = value => `a0000000-0000-4000-8000-${value.toString(16).padStart(12, '0')}`;
const body = call => JSON.parse(call.options.body);
const query = url => Object.fromEntries(new URL(url, 'https://mio.test').searchParams);
const cos = name => `https://private-cos.test/${name}`;
const historySource = historyId => ({ kind: 'generation_history', historyId });
const librarySource = libraryItemId => ({ kind: 'item', libraryItemId });

test('resolveAssets 去重后按共用 200 项上限分批，并完整映射不同签名和媒体状态', async () => {
  const assetIds = Array.from({ length: 201 }, (_, index) => id(index + 1));
  const materialIds = Array.from({ length: 201 }, (_, index) => id(index + 1000));
  const preview = {
    available: true, contentType: 'video/mp4', size: 234, originalUrl: cos('original'),
    downloadUrl: cos('attachment'), thumbnailUrl: cos('thumbnail'), posterUrl: cos('poster'),
    previewVideoUrl: cos('preview'), hlsUrl: '/api/v1/compute/hls/test/master.m3u8',
    width: 720, height: 1280, durationSeconds: 0, transcript: '文稿', expiresIn: 300,
  };
  function resolve(call) {
    const input = body(call);
    return Response.json({
      assets: input.assetIds.map((assetId) => assetId === assetIds[1] ? { assetId, available: false } : { assetId, ...preview }),
      materials: input.materialIds.map((materialId) => {
        if (materialId === materialIds[0]) return { materialId, available: true, previewUnavailable: true };
        if (materialId === materialIds[1]) return { materialId, available: false };
        return { materialId, assetId: assetIds[0], ...preview, previewUnavailable: false, upstreamAssetId: 'not-exposed' };
      }),
    });
  }
  const calls = mockFetch([resolve, resolve, resolve]);
  const scope = id(801);
  const result = await assets.resolveAssets({
    assetIds: [...assetIds, assetIds[0].toUpperCase()], materialIds: [...materialIds, materialIds[0]], canvasId: scope,
  });
  assert.deepEqual(calls.map(call => call.url), Array(3).fill('/api/v1/assets/resolve'));
  assert.deepEqual(calls.map(call => [body(call).assetIds.length, body(call).materialIds.length]), [[200, 0], [1, 199], [0, 2]]);
  assert.ok(calls.every(call => body(call).canvasId === scope && call.options.credentials === 'include'));
  assert.deepEqual(result.assets.map(entry => entry.assetId), assetIds);
  assert.deepEqual(result.materials.map(entry => entry.materialId), materialIds);
  assert.deepEqual(result.assets[0], { assetId: assetIds[0], ...preview });
  assert.deepEqual(result.assets[1], { assetId: assetIds[1], available: false });
  assert.deepEqual(result.materials.slice(0, 2), [
    { materialId: materialIds[0], available: true, previewUnavailable: true },
    { materialId: materialIds[1], available: false },
  ]);
  assert.deepEqual(result.materials[2], { materialId: materialIds[2], assetId: assetIds[0], ...preview, previewUnavailable: false });
});

test('resolveAssets 拒空请求、无效 UUID 和多个上下文，透传互斥上下文', async () => {
  const calls = mockFetch(Array(2).fill({ assets: [], materials: [] }));
  await assert.rejects(assets.resolveAssets({}), /请选择/);
  await assert.rejects(assets.resolveAssets({ assetIds: ['old-id'] }), /UUID/);
  await assert.rejects(assets.resolveAssets({ assetIds: [id(1)], historyId: id(2), canvasId: id(3) }), /一个/);
  await assets.resolveAssets({ materialIds: [id(12)], dramaProjectId: id(2) });
  await assets.resolveAssets({ assetIds: [id(1)], historyId: id(3) });
  assert.deepEqual(calls.map(body), [
    { assetIds: [], materialIds: [id(12)], dramaProjectId: id(2) },
    { assetIds: [id(1)], materialIds: [], historyId: id(3) },
  ]);
});

test('生成历史使用原游标和完成时间，删除和清空使用独立的稳定写入契约', async () => {
  const historyId = id(1);
  const listed = {
    items: [{ historyId, completedAt: '2026-12-02T05:06:07.123456Z' }, { historyId: id(2), completedAt: null }],
    nextCursor: 'Yg+/=',
  };
  const deletion = { items: [{ historyId, recycleBatchId: id(3) }] };
  const calls = mockFetch([listed, deletion, deletion, { clearedCount: 3 }]);
  assert.deepEqual(await assets.apiListAssetHistory({ cursor: listed.nextCursor, mediaType: 'image', source: 'workbench', limit: 19 }), listed);
  assert.equal(calls[0].options.method, undefined);
  assert.deepEqual(query(calls[0].url), { mediaType: 'image', source: 'workbench', cursor: listed.nextCursor, limit: '19' });
  const payload = { requestId: id(4), historyIds: [historyId] };
  assert.deepEqual(await assets.apiDeleteAssetHistory(payload), deletion);
  assert.deepEqual(await assets.apiDeleteAssetHistory(payload), deletion);
  assert.deepEqual(await assets.apiClearAssetHistory({ mediaType: 'video' }), { clearedCount: 3 });
  assert.deepEqual(calls.slice(1).map(call => [call.options.method, call.url]), [
    ['POST', '/api/v1/asset-history/deletions'], ['POST', '/api/v1/asset-history/deletions'], ['POST', '/api/v1/asset-history/clear'],
  ]);
  assert.deepEqual(body(calls[1]), payload);
  assert.deepEqual(body(calls[2]), payload);
  assert.match(body(calls[3]).requestId, /^[0-9a-f-]{14}4[0-9a-f-]{21}$/);
  assert.deepEqual({ ...body(calls[3]), requestId: null }, { source: 'workbench', mediaType: 'video', requestId: null });
  assert.throws(() => assets.apiDeleteAssetHistory({ historyIds: [historyId, historyId] }), /重复/);
});

test('个人库读取、目录改名、文件改名、移动、复制、删除、保存和搜索使用契约路径及载荷', async () => {
  const folderId = id(3);
  const item = { kind: 'item', libraryItemId: id(4), baseRevision: 2 };
  const folder = { kind: 'folder', folderId, baseRevision: 3 };
  const files = { items: [{ name: '后端返回的最终名称.png', libraryItemId: id(7) }] };
  const calls = mockFetch([{}, {}, {}, {}, {}, {}, {}, {}, {}, files, {}]);
  await assets.apiListPersonalLibraryNodes({ folderId: null, cursor: 'r+/=', limit: 40 });
  await assets.apiListPersonalLibraryNodes({ folderId });
  await assets.apiGetPersonalLibraryFolder(folderId);
  await assets.apiCreatePersonalLibraryFolder({ parentId: null, name: '我的图像' });
  await assets.apiRenamePersonalLibraryFolder(folderId, { baseRevision: 3, name: '图库' });
  await assets.apiRenamePersonalLibraryItem(item.libraryItemId, { baseRevision: 2, name: '角度.png' });
  await assets.apiMovePersonalLibraryNodes({ requestId: id(5), targetFolderId: null, items: [folder, item] });
  await assets.apiCopyPersonalLibraryNodes({ requestId: id(6), targetFolderId: folderId, items: [item] });
  await assets.apiDeletePersonalLibraryNodes({ requestId: id(8), items: [item] });
  const sources = [
    historySource(id(9)),
    { kind: 'business_reference', assetId: id(10), context: { type: 'canvas', id: id(11) }, positionId: 'node:source' },
    { kind: 'project_upload', assetId: id(10), context: { type: 'drama_project', id: id(12) }, positionId: 'subject:source' },
  ];
  assert.deepEqual(await assets.apiSavePersonalLibraryItems({ requestId: id(13), targetFolderId: folderId, sources }), files);
  await assets.apiSearchPersonalLibrary({ q: '图%_\\片', cursor: 'c+/=', limit: 20 });
  const base = '/api/v1/personal-library';
  assert.deepEqual(calls.map(call => [call.options.method ?? 'GET', call.url.split('?')[0]]), [
    ['GET', `${base}/nodes`], ['GET', `${base}/nodes`], ['GET', `${base}/folders/${folderId}`],
    ['POST', `${base}/folders`], ['PATCH', `${base}/folders/${folderId}`], ['PATCH', `${base}/items/${item.libraryItemId}`],
    ['POST', `${base}/moves`], ['POST', `${base}/copies`], ['POST', `${base}/deletions`], ['POST', `${base}/saves`], ['GET', `${base}/search`],
  ]);
  assert.deepEqual(query(calls[0].url), { cursor: 'r+/=', limit: '40' });
  assert.deepEqual(query(calls[1].url), { folderId });
  assert.deepEqual(query(calls[10].url), { q: '图%_\\片', cursor: 'c+/=', limit: '20' });
  assert.deepEqual(calls.slice(3, 10).map(body), [
    { parentId: null, name: '我的图像' }, { name: '图库', baseRevision: 3 }, { name: '角度.png', baseRevision: 2 },
    { requestId: id(5), targetFolderId: null, items: [folder, item] },
    { requestId: id(6), targetFolderId: folderId, items: [item] },
    { requestId: id(8), items: [item] },
    { requestId: id(13), targetFolderId: folderId, sources },
  ]);
});

test('个人库上传支持 5 种空 MIME 后缀、20 MiB 边界和私有 PUT，完成与取消保持服务端终态', async () => {
  const file = new File(['abc'], '录音.MP3');
  const signing = { assetId: id(77), uploadUrl: cos('upload'), uploadHeaders: { 'x-cos-acl': 'private' }, expiresIn: 300 };
  const completed = { status: 'completed', item: { assetId: id(77), libraryItemId: id(87), name: '录音.MP3', revision: 1 } };
  const canceled = { status: 'cancelled', assetId: id(88) };
  const calls = mockFetch([
    () => Response.json({ items: [signing] }, { status: 201 }),
    ({ options }) => {
      assert.equal(options.body.type, 'audio/mpeg');
      assert.equal(options.body.size, 3);
      return new Response(null);
    },
    completed, canceled, completed,
  ]);
  const files = [
    { name: 'a.jpg', type: '', size: 1 },
    { name: 'a.JPEG', type: '', size: 2 },
    { name: 'a.PNG', type: '', size: 3 },
    { name: 'a.MP4', type: 'video/mp4', size: 20 * 1024 ** 2 },
    file,
  ];
  assert.deepEqual(await assets.apiStartPersonalLibraryUploads({ files, targetFolderId: null }), { items: [signing] });
  assert.deepEqual(body(calls[0]), {
    targetFolderId: null, files: [
      { filename: 'a.jpg', contentType: 'image/jpeg', size: 1 }, { filename: 'a.JPEG', contentType: 'image/jpeg', size: 2 },
      { filename: 'a.PNG', contentType: 'image/png', size: 3 }, { filename: 'a.MP4', contentType: 'video/mp4', size: 20971520 },
      { filename: '录音.MP3', contentType: 'audio/mpeg', size: 3 },
    ],
  });
  await assets.putPersonalLibraryUpload(file, signing);
  assert.equal(calls[1].url, signing.uploadUrl);
  assert.equal(calls[1].options.method, 'PUT');
  assert.equal(calls[1].options.credentials, 'omit');
  assert.deepEqual(calls[1].options.headers, signing.uploadHeaders);
  assert.deepEqual(await assets.apiCompletePersonalLibraryUpload(id(77)), completed);
  assert.deepEqual(await assets.apiCancelPersonalLibraryUpload(id(88)), canceled);
  assert.deepEqual(await assets.apiCancelPersonalLibraryUpload(id(77)), completed);
  assert.deepEqual(body(calls[2]), {});
  assert.equal(calls[2].url, `/api/v1/personal-library/uploads/${id(77)}/complete`);
  assert.equal(calls[3].url, `/api/v1/personal-library/uploads/${id(88)}`);
  assert.equal(calls[3].options.method, 'DELETE');
  assert.equal(calls[3].options.body, undefined);
  assert.equal(calls[3].options.headers.get('Content-Type'), null);
});

test('个人库不发送超规格、MIME 不符、非法原名或裸扩展名', async () => {
  const calls = mockFetch([]);
  const cases = [
    [{ name: 'a.mp4', type: 'video/mp4', size: 20971521 }, /20 MiB/],
    [{ name: 'a.mp4', type: 'video/mp4', size: 0 }, /20 MiB/],
    [{ name: 'wrong.jpg', type: 'image/png', size: 1 }, /格式/],
    [{ name: 'bad.avi', type: '', size: 1 }, /格式/],
    [{ name: '\n前置换行.jpg', type: '', size: 1 }, /名称/],
    [{ name: '.jpg', type: '', size: 1 }, /格式/],
    [{ name: `${'中'.repeat(86)}.jpg`, type: '', size: 1 }, /名称/],
  ];
  for (const [file, error] of cases) await assert.rejects(assets.apiStartPersonalLibraryUploads({ files: [file] }), error);
  assert.equal(calls.length, 0);
});

test('回收站读取剩余天数，恢复、彻底删除和清空都返回同步事务结果', async () => {
  const batchId = id(97);
  const list = { items: [{ recycleBatchId: batchId, kind: 'folder', remainingDays: 14, name: '同名目录',
    snapshot: { path: [{ name: '我的资产', folderId: null }, { name: '以前的目录', folderId: id(55) }] } }], nextCursor: 'recycle+/=' };
  const restored = {
    items: [
      { recycleBatchId: batchId, kind: 'folder', actualParentId: null,
        actualPath: [{ folderId: null, name: '我的资产' }], actualName: '同名目录 副本', renamed: true, fallbackToRoot: true },
      { recycleBatchId: id(98), kind: 'library_item', actualParentId: id(55),
        actualPath: [{ folderId: null, name: '我的资产' }, { folderId: id(55), name: '项目目录' }],
        actualName: '成图.png', renamed: false, fallbackToRoot: false },
    ],
  };
  const calls = mockFetch([list, restored, { purgedBatchCount: 1 }, { purgedBatchCount: 9 }]);
  assert.deepEqual(await assets.apiListRecycleBin({ limit: 15, cursor: list.nextCursor }), list);
  assert.deepEqual(query(calls[0].url), { cursor: list.nextCursor, limit: '15' });
  const restore = { requestId: id(1), batchIds: [batchId, id(98)] };
  assert.deepEqual(await assets.apiRestoreRecycleBatches(restore), restored);
  assert.deepEqual(restored.items.map(restoredAssetMessage), [
    '已恢复到我的资产根目录并自动重命名为「同名目录 副本」',
    '已恢复到「我的资产 / 项目目录」，名称为「成图.png」',
  ]);
  assert.deepEqual(await assets.apiPurgeRecycleBatches({ requestId: id(2), batchIds: [batchId] }), { purgedBatchCount: 1 });
  assert.deepEqual(await assets.apiEmptyRecycleBin({ requestId: id(3) }), { purgedBatchCount: 9 });
  assert.deepEqual(calls.slice(1).map(call => [call.url, call.options.method, body(call)]), [
    ['/api/v1/recycle-bin/restores', 'POST', restore],
    ['/api/v1/recycle-bin/purges', 'POST', { requestId: id(2), batchIds: [batchId] }],
    ['/api/v1/recycle-bin/empty', 'POST', { requestId: id(3) }],
  ]);
});

test('添加到新画布返回 201 的项目和节点映射，拒绝现有项目及无效选择', async () => {
  const items = [{ type: 'history', historyId: id(2) }, { type: 'libraryItem', libraryItemId: id(3) }];
  const result = { projectId: id(7), canvasId: id(8), inputToNode: items.map((item, index) => ({ ...item, nodeId: id(10 + index) })) };
  const calls = mockFetch([() => Response.json(result, { status: 201 })]);
  const input = { items, projectName: '新画布项目', requestId: id(5) };
  assert.throws(() => assets.apiImportNewCanvasProject({ ...input, targetProjectId: null }), /新画布/);
  assert.throws(() => assets.apiImportNewCanvasProject({ ...input, items: [] }), /1–200/);
  assert.throws(() => assets.apiImportNewCanvasProject({ ...input, items: [items[0], items[0]] }), /重复/);
  assert.throws(() => assets.apiImportNewCanvasProject({ ...input, items: Array(201).fill(items[0]) }), /1–200/);
  assert.deepEqual(await assets.apiImportNewCanvasProject(input), result);
  assert.deepEqual(calls.map(call => [call.url, call.options.method, body(call)]), [['/api/v1/canvas-project-imports', 'POST', input]]);
});

test('存储 GET 与版本确认仅使用 Mio camelCase，错误保留状态与请求编号', async () => {
  const usage = {
    quotaBytes: 400, warningAvailableBytes: 100, usedBytes: 440, availableBytes: 0, usageRatio: 1.1,
    objectCount: 3, status: 'full', reminderVersion: 'storage:v1:full:3:5', thresholdReminderPending: true, calculatedAt: '2026-12-01T16:00:00Z',
  };
  const calls = mockFetch([
    usage, () => new Response(null, { status: 204 }),
    () => Response.json({ error: { code: 'STORAGE_UNAVAILABLE', message: '暂时无法读取用量', requestId: 'storage-request' } }, { status: 503 }),
  ]);
  assert.deepEqual(await user.apiGetStorageUsage(), usage);
  assert.equal(await user.apiAcknowledgeStorageReminder(usage.reminderVersion), undefined);
  await assert.rejects(user.apiGetStorageUsage(), { code: 'STORAGE_UNAVAILABLE', message: '暂时无法读取用量', requestId: 'storage-request' });
  assert.deepEqual(calls.map(call => call.url), [
    '/api/v1/me/storage-usage', '/api/v1/me/storage-usage/reminders/ack', '/api/v1/me/storage-usage',
  ]);
  assert.equal(calls[1].options.method, 'POST');
  assert.deepEqual(body(calls[1]), { reminderVersion: usage.reminderVersion });
});

test('资产入口与旧链接都解析成四个统一路由，并跟随地址读回', () => {
  for (const module of ['history', 'library', 'seedance', 'recycle']) {
    const url = new URL(assetWorkspacePath(module), 'https://mio.test');
    assert.equal(url.pathname, '/workspace/assets');
    assert.deepEqual(readAssetWorkspaceQuery(url.search), { module });
  }
  for (const module of ['project', 'creative', 'canvas', 'unknown']) {
    assert.deepEqual(readAssetWorkspaceQuery(`?module=${module}&project_id=legacy&category=final`), { module: 'history' });
  }
  assert.deepEqual(readAssetWorkspaceQuery(''), { module: 'history' });
});

function staging({ failWrite } = {}) {
  const state = { chunks: [], closed: false, aborted: false, removed: false, exposed: false };
  const createStage = async () => ({
    writable: new WritableStream({
      async write(value) {
        state.chunks.push(Buffer.from(value));
        await failWrite?.(state.chunks.length);
      },
      close() { state.closed = true; },
      abort() { state.aborted = true; },
    }),
    async getFile() {
      assert.equal(state.closed, true);
      state.exposed = true;
      return new File(state.chunks, 'staged');
    },
    async remove() { state.removed = true; state.chunks = []; },
  });
  return { createStage, state };
}

function streamedResponse(chunks) {
  let slot = 0;
  return new Response(new ReadableStream({
    pull(controller) {
      if (slot === chunks.length) controller.close();
      else controller.enqueue(Buffer.from(chunks[slot++]));
    },
  }, { highWaterMark: 0 }));
}

function zipContents(zip) {
  const result = new Map();
  const record = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  assert.ok(record >= 0, 'ZIP has an end-of-central-directory record');
  let position = zip.readUInt32LE(record + 16);
  const count = zip.readUInt16LE(record + 10);
  for (let index = 0; index < count; index++) {
    assert.equal(zip.readUInt32LE(position), 0x02014b50);
    const nameLength = zip.readUInt16LE(position + 28);
    const extraLength = zip.readUInt16LE(position + 30);
    const commentLength = zip.readUInt16LE(position + 32);
    const size = zip.readUInt32LE(position + 24);
    const offset = zip.readUInt32LE(position + 42);
    const name = zip.toString('utf8', position + 46, position + 46 + nameLength);
    assert.equal(zip.readUInt32LE(offset), 0x04034b50);
    const start = offset + 30 + zip.readUInt16LE(offset + 26) + zip.readUInt16LE(offset + 28);
    const bytes = zip.subarray(start, start + size);
    assert.equal(crc32(bytes), zip.readUInt32LE(position + 16), name);
    assert.equal(result.has(name), false, name);
    result.set(name, bytes.toString());
    position += 46 + nameLength + extraLength + commentLength;
  }
  assert.equal(position, record);
  return result;
}

function fileRecord({ source = historySource(id(1)), name = '图.png', path = name, size = 6, url = cos('one'), assetId = id(10) } = {}) {
  return { source, name, path, size, assetId, contentType: 'image/png', downloadUrl: url, expiresAt: '2026-12-02T05:06:07Z' };
}

test('ZIP 按清单逐文件分块写入，逐项保留空目录、中文路径和共享原件的独立副本', async () => {
  const files = [
    fileRecord({ path: '素材/图.png', source: librarySource(id(2)) }),
    fileRecord({ path: '素材/图 (2).png', source: librarySource(id(3)) }),
  ];
  const directories = [
    { folderId: id(1), path: '素材' }, { folderId: id(4), path: '素材/空目录' },
  ];
  const stage = staging();
  const calls = mockFetch([
    { files, directories },
    () => streamedResponse(['ab', 'cd', 'ef']),
    () => streamedResponse(['ab', 'cd', 'ef']),
  ]);
  const items = [{ kind: 'folder', folderId: id(1) }];
  const updates = [];
  const result = await downloads.prepareAssetDownload({ items, archiveName: '归档.zip' }, {
    ...stage, onProgress: progress => updates.push(progress),
  });
  assert.equal(result.name, '归档.zip');
  assert.deepEqual(body(calls[0]), { items });
  assert.ok(calls.slice(1).every(call => call.url === cos('one') && call.options.credentials === 'omit'));
  assert.ok(stage.state.chunks.length > files.length * 3);
  assert.deepEqual(updates.filter((value, index) => index === 0 || value.processedBytes !== updates[index - 1].processedBytes)
    .map(value => value.processedBytes), [0, 2, 4, 6, 8, 10, 12]);
  assert.deepEqual(updates.at(-1), { totalBytes: 12, processedBytes: 12, totalEntries: 4, processedEntries: 4 });
  assert.equal(stage.state.exposed, true);
  assert.deepEqual(zipContents(Buffer.from(await result.file.arrayBuffer())), new Map([
    ['素材/', ''], ['素材/空目录/', ''], ['素材/图.png', 'abcdef'], ['素材/图 (2).png', 'abcdef'],
  ]));
});

test('只有空目录的清单可打包，不存在任何条目时明确报错且不创建暂存', async () => {
  const item = { kind: 'folder', folderId: id(1) };
  const calls = mockFetch([{ files: [], directories: [{ folderId: id(1), path: '空目录' }] }, { files: [], directories: [] }]);
  const updates = [];
  const result = await downloads.prepareAssetDownload({ items: [item] }, {
    ...staging(), onProgress: progress => updates.push(progress),
  });
  assert.deepEqual(zipContents(Buffer.from(await result.file.arrayBuffer())), new Map([['空目录/', '']]));
  assert.deepEqual(updates.at(-1), { processedEntries: 1, totalEntries: 1, processedBytes: 0, totalBytes: 0 });
  await assert.rejects(downloads.prepareAssetDownload({ dramaProjectId: id(9) }, {
    createStage: () => assert.fail('empty manifest must not open an output'),
  }), /没有可下载/);
  assert.deepEqual(calls.map(body), [{ items: [item] }, { dramaProjectId: id(9) }]);
});

test('混用清单与单文件来源、路径穿越或重复路径均不进入 COS 读取', async () => {
  const source = historySource(id(1));
  const stage = { createStage: () => assert.fail('invalid selection must not open an output') };
  const calls = mockFetch([
    { files: [fileRecord({ path: '../bad' })], directories: [] },
    { files: [fileRecord({ path: 'same' })], directories: [{ path: 'same' }] },
  ]);
  assert.throws(() => downloads.apiGetAssetDownloadManifest({ items: [source], dramaProjectId: id(9) }), /下载来源/);
  await assert.rejects(downloads.prepareAssetDownload({ source, items: [source] }, stage), /一种/);
  await assert.rejects(downloads.prepareAssetDownload({ items: [source] }, stage), /ZIP 路径/);
  await assert.rejects(downloads.prepareAssetDownload({ items: [source] }, stage), /ZIP 路径/);
  assert.equal(calls.length, 2);
});

test('单文件从 COS 读原件，403 精确使用原 source 续签后仅重拉一次', async () => {
  const original = fileRecord({ name: '原件.png' });
  const renewed = { ...original, downloadUrl: cos('renewed') };
  const calls = mockFetch([
    original, () => new Response('expired', { status: 403 }), renewed, () => streamedResponse(['abc', 'def']),
  ]);
  const source = original.source;
  const progress = [];
  const result = await downloads.prepareAssetDownload({ source }, { ...staging(), onProgress: update => progress.push(update) });
  assert.equal(result.name, original.name);
  assert.equal(await result.file.text(), 'abcdef');
  assert.deepEqual(calls.map(call => call.url), [
    '/api/v1/downloads/resolve', cos('one'), '/api/v1/downloads/resolve', cos('renewed'),
  ]);
  assert.deepEqual([body(calls[0]), body(calls[2])], [{ source }, { source }]);
  assert.deepEqual(progress.at(-1), { processedEntries: 1, totalEntries: 1, processedBytes: 6, totalBytes: 6 });
});

test('ZIP 续签使用清单里的逻辑副本来源，第二次 403 终止并清理整包', async () => {
  const first = fileRecord();
  const second = fileRecord({ source: librarySource(id(2)), path: '复制.png', url: cos('expired') });
  const stage = staging();
  const calls = mockFetch([
    { directories: [], files: [first, second] },
    () => streamedResponse(['abc', 'def']),
    () => new Response('expired', { status: 403 }),
    { ...second, downloadUrl: cos('again') },
    () => new Response('still expired', { status: 403 }),
  ]);
  await assert.rejects(downloads.prepareAssetDownload({ items: [first.source, second.source] }, stage), /403/);
  assert.deepEqual(calls.map(call => call.url), [
    '/api/v1/downloads/manifest', cos('one'), cos('expired'), '/api/v1/downloads/resolve', cos('again'),
  ]);
  assert.deepEqual(body(calls[3]), { source: second.source });
  assert.equal(stage.state.exposed, false);
  assert.equal(stage.state.closed, false);
  assert.equal(stage.state.removed, true);
  assert.deepEqual(stage.state.chunks, []);
});

for (const [kind, response, error] of [
  ['404', () => new Response('missing', { status: 404 }), /404/],
  ['网络中断', () => { throw new TypeError('failed fetch'); }, /网络/],
  ['字节截断', () => streamedResponse(['ab']), /字节数/],
]) {
  test(`ZIP 遇 ${kind} 立即失败，未续签、未交付且删除暂存`, async () => {
    const first = fileRecord();
    const second = fileRecord({ source: librarySource(id(3)), path: '第二项.png', url: cos('fail') });
    const stage = staging();
    const calls = mockFetch([{ directories: [], files: [first, second] }, () => streamedResponse(['abc', 'def']), response]);
    await assert.rejects(downloads.prepareAssetDownload({ items: [first.source, second.source] }, stage), error);
    assert.deepEqual(calls.map(call => call.url), ['/api/v1/downloads/manifest', cos('one'), cos('fail')]);
    assert.equal(stage.state.exposed, false);
    assert.equal(stage.state.closed, false);
    assert.equal(stage.state.removed, true);
  });
}

test('磁盘写入失败可终止已预读且卡在响应头的 COS GET，保留原错误并清理', { timeout: 3000 }, async () => {
  const pendingGet = deferred();
  const quota = new DOMException('暂存空间已满', 'QuotaExceededError');
  const first = fileRecord({ size: 1 });
  const second = fileRecord({ source: librarySource(id(3)), path: '挂起.png', url: cos('hanging') });
  let didAbort = false;
  const stage = staging({ failWrite: async (count) => {
    if (count === 4) {
      await pendingGet.promise;
      throw quota;
    }
  } });
  const calls = mockFetch([
    { directories: [], files: [first, second] },
    () => streamedResponse(['x']),
    ({ options }) => {
      pendingGet.resolve();
      return new Promise((_resolve, reject) => {
        options.signal.addEventListener('abort', () => {
          didAbort = true;
          reject(options.signal.reason);
        }, { once: true });
      });
    },
  ]);
  await assert.rejects(downloads.prepareAssetDownload({ items: [first.source, second.source] }, stage), error => error === quota);
  assert.equal(didAbort, true);
  assert.equal(calls.length, 3);
  assert.equal(stage.state.closed, false);
  assert.equal(stage.state.exposed, false);
  assert.equal(stage.state.removed, true);
});

test('Cookie 会话切换立即终止未完成的 COS 原件流，旧账号文件不会交付', async () => {
  const responseBegan = deferred();
  const stage = staging();
  const original = fileRecord();
  request.setAuthSession({ userId: 'a', sessionId: 'a1' });
  const calls = mockFetch([original, ({ options }) => {
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(Buffer.from('ab'));
        options.signal.addEventListener('abort', () => controller.error(options.signal.reason), { once: true });
        responseBegan.resolve();
      },
    });
    return new Response(stream);
  }]);
  const job = downloads.prepareAssetDownload({ source: original.source }, stage);
  await responseBegan.promise;
  request.setAuthSession({ userId: 'b', sessionId: 'b1' });
  await assert.rejects(job, { name: 'AbortError' });
  assert.equal(calls.length, 2);
  assert.equal(stage.state.exposed, false);
  assert.equal(stage.state.removed, true);
  request.clearAuthSession();
});

test('批量选择超 200 条保持原手选，第 201 条不会被其他记录替换，列表变化剔除不存在的选项', () => {
  const loaded = Array.from({ length: 201 }, (_, index) => id(index + 1));
  const original = new Set([loaded.at(-1), loaded[50]]);
  assert.equal(selectAllLoadedAssets(original, loaded, 200), original);
  const current = loaded.filter(value => value !== loaded[50]);
  assert.deepEqual(reconcileAssetSelection(original, current), new Set([loaded.at(-1)]));
  assert.deepEqual(selectAllLoadedAssets(original, current, 200), new Set(current));
  assert.deepEqual(selectAllLoadedAssets(new Set(current), current, 200), new Set());
});

test('网格缩略图与原件分离，认证素材导入按 W2 实际状态显示', async () => {
  const preview = { thumbnailUrl: null, posterUrl: cos('poster'), originalUrl: cos('original') };
  assert.equal(assetCardPreviewUrl('image', preview), null);
  assert.equal(assetCardPreviewUrl('video', preview), cos('poster'));
  assert.equal(assetCardPreviewUrl('audio', preview), undefined);
  assert.equal(assetCardPreviewUrl('image', { ...preview, thumbnailUrl: cos('thumbnail') }), cos('thumbnail'));
  const cards = await readFile(new URL('../src/components/assets/AssetsCards.jsx', import.meta.url), 'utf8');
  assert.match(cards, /const url = assetCardPreviewUrl\(mediaType, preview\)/);
  assert.match(cards, /onRetryPreview/);
  assert.doesNotMatch(cards, /originalUrl/);
  assert.match(materialImportReceipt({ state: 'processing' }).message, /审核/);
  assert.equal(materialImportReceipt({ state: 'active' }).accepted, true);
  assert.deepEqual(materialImportReceipt({ state: 'rejected', errorCode: 'UPSTREAM_REJECTED' }), {
    accepted: false, message: '素材审核未通过，请更换清晰合规素材', errorCode: 'UPSTREAM_REJECTED',
  });
  assert.equal(materialImportReceipt({ state: 'unknown' }).accepted, false);
  assert.match(materialImportReceipt({ state: 'unknown' }).message, /待核对/);
});

async function mountHook(filename, name, bindings = {}, supportingHooks = []) {
  const slots = [];
  let index = 0;
  const afterRender = [];
  const sameInputs = (first, second) => first && second && first.length === second.length
    && first.every((value, position) => Object.is(value, second[position]));
  const getSlot = () => {
    const position = index++;
    return slots[position] ??= {};
  };
  const hooks = {
    useState(initial) {
      const slot = getSlot();
      if (!Object.hasOwn(slot, 'value')) slot.value = typeof initial === 'function' ? initial() : initial;
      return [slot.value, (value) => { slot.value = typeof value === 'function' ? value(slot.value) : value; }];
    },
    useRef(initial) {
      const slot = getSlot();
      return slot.ref ??= { current: initial };
    },
    useCallback(callback, dependencies) {
      const slot = getSlot();
      if (!sameInputs(dependencies, slot.dependencies)) Object.assign(slot, { dependencies, callback });
      return slot.callback;
    },
    useEffect(callback, dependencies) {
      const slot = getSlot();
      if (sameInputs(dependencies, slot.dependencies)) return;
      slot.dependencies = dependencies;
      afterRender.push(() => { slot.cleanup?.(); slot.cleanup = callback(); });
    },
  };
  const sources = await Promise.all([...supportingHooks, filename].map(path => readFile(new URL(path, import.meta.url), 'utf8')));
  const source = sources.join('\n').replace(/^import .+;\n/gm, '').replaceAll('export default ', '');
  const imports = { ...hooks, getAuthSessionGeneration: request.getAuthSessionGeneration, ...bindings };
  const hook = new Function(...Object.keys(imports), `${source}\nreturn ${name};`)(...Object.values(imports));
  return {
    render(...args) {
      index = 0;
      const rendered = hook(...args);
      afterRender.splice(0).forEach(effect => effect());
      return rendered;
    },
    unmount() { slots.forEach(slot => slot.cleanup?.()); },
  };
}

const tick = () => new Promise(resolve => setImmediate(resolve));

test('存储提醒 Hook 用真实 React 渲染访客和已登录首屏', () => {
  function HomeStorage({ ownerId }) {
    const view = useStorageUsage(ownerId);
    assert.equal(view.usage, undefined);
    assert.equal(view.reminder, null);
    assert.equal(view.reminderError, null);
    return createElement('main', null, '首页');
  }
  assert.equal(renderToString(createElement(HomeStorage, { ownerId: null })), '<main>首页</main>');
  assert.equal(renderToString(createElement(HomeStorage, { ownerId: 'w3a-test-a' })), '<main>首页</main>');
});

async function mountStorage(t, read, acknowledge) {
  const hook = await mountHook('../src/hooks/useStorageUsage.js', 'useStorageUsage', {
    hasAuthSession: () => true,
    apiGetStorageUsage: read,
    apiAcknowledgeStorageReminder: acknowledge,
  }, ['../src/hooks/useLatestRequest.js']);
  t.after(() => hook.unmount());
  return hook.render;
}

test('存储提醒 Hook 限定读取失败在用量区域，加载中和安全状态没有提醒', async (t) => {
  const pending = deferred();
  const unavailable = new Error('暂时无法读取用量');
  const safe = { status: 'safe', availableBytes: 1, reminderVersion: 'safe', thresholdReminderPending: false };
  let reads = 0;
  const render = await mountStorage(t, () => ++reads === 1 ? pending.promise : Promise.resolve(safe),
    () => assert.fail('没有待确认的提醒'));
  render(null);
  await tick();
  assert.equal(reads, 0);
  render('w3a-test-a');
  await tick();
  assert.equal(reads, 1);
  const loading = render('w3a-test-a');
  assert.equal(loading.usage, undefined);
  assert.equal(loading.error, undefined);
  assert.equal(loading.reminderError, null);
  pending.reject(unavailable);
  await tick();
  const failed = render('w3a-test-a');
  assert.equal(failed.error, unavailable);
  assert.equal(failed.reminderError, null);
  assert.equal(failed.reminder, null);
  await failed.refresh();
  const recovered = render('w3a-test-a');
  assert.equal(recovered.usage, safe);
  assert.equal(recovered.error, undefined);
  assert.equal(recovered.reminder, null);
});

test('存储提醒 Hook 只确认待确认提醒，同版本重试成功后清除错误', async (t) => {
  const warning = { status: 'warning', reminderVersion: 'warning-v1', thresholdReminderPending: true };
  const acknowledgedByServer = { ...warning, thresholdReminderPending: false };
  const pending = deferred();
  const ackError = new Error('确认失败');
  const versions = [];
  let usage = acknowledgedByServer;
  const render = await mountStorage(t, async () => usage, version => {
    versions.push(version);
    return versions.length === 1 ? pending.promise : Promise.resolve();
  });
  render('w3a-test-a');
  await tick();
  const initial = render('w3a-test-a');
  assert.equal(initial.reminder, null);
  assert.deepEqual(versions, []);

  usage = warning;
  await initial.refresh();
  const reminder = render('w3a-test-a');
  assert.equal(reminder.reminder, warning);
  await reminder.refresh();
  pending.reject(ackError);
  await tick();
  const failed = render('w3a-test-a');
  assert.equal(failed.reminderError, ackError);
  assert.deepEqual(versions, [warning.reminderVersion]);
  await failed.acknowledge();
  assert.equal(render('w3a-test-a').reminderError, null);
  assert.deepEqual(versions, [warning.reminderVersion, warning.reminderVersion]);
});

test('存储提醒 Hook 保留新版本确认错误，旧成功和前一账号的错误不覆盖当前状态', async (t) => {
  const older = deferred();
  const warning = { status: 'warning', reminderVersion: 'warning-v1', thresholdReminderPending: true };
  const full = { status: 'full', reminderVersion: 'full-v2', thresholdReminderPending: true };
  const fullError = new Error('满额提醒确认失败');
  const versions = [];
  let usage = warning;
  const render = await mountStorage(t, async () => usage, version => {
    versions.push(version);
    if (versions.length === 1) return older.promise;
    if (versions.length === 2) return Promise.reject(fullError);
    return Promise.resolve();
  });
  render('w3a-test-a');
  await tick();
  const first = render('w3a-test-a');
  assert.equal(first.reminder, warning);
  usage = full;
  await first.refresh();
  assert.equal(render('w3a-test-a').reminder, full);
  await tick();
  assert.equal(render('w3a-test-a').reminderError, fullError);

  older.resolve();
  await tick();
  assert.equal(render('w3a-test-a').reminderError, fullError);

  const switched = render('w3a-test-b');
  assert.equal(switched.usage, undefined);
  assert.equal(switched.reminderError, null);
  await tick();
  const sameVersionOtherAccount = render('w3a-test-b');
  assert.equal(sameVersionOtherAccount.reminder, full);
  assert.equal(sameVersionOtherAccount.reminderError, null);
  await tick();
  assert.deepEqual(versions, [warning.reminderVersion, full.reminderVersion, full.reminderVersion]);
});

test('生成历史整页直接展示签名，翻页只补缺项，坏链仅重签一项，失权清空', async t => {
  const server = await createTestViteServer({ server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom' });
  t.after(() => server.close());
  const { default: Panel } = await server.ssrLoadModule('/src/components/assets/AssetHistoryPanel.jsx');
  const dom = mountMedia(t);
  const rows = Array.from({ length: 30 }, (_, index) => ({
    historyId: id(index + 100), assetId: id(index + 200), available: true,
    displayName: '结果' + index, mediaType: 'image', completedAt: '2026-01-01T00:00:00Z',
    preview: { originalUrl: cos('original' + index), thumbnailUrl: cos('thumb' + index) },
  }));
  const missing = { ...rows[0], historyId: id(300), assetId: id(301), preview: { originalUrl: ' ' } };
  const denied = { ...rows[1], historyId: id(302), assetId: id(303), available: false };
  const shared = { ...rows[1], historyId: id(304), preview: null };
  const sharedDenied = { ...rows[2], historyId: id(305), preview: null };
  const refresh = deferred(), reenter = deferred();
  const calls = mockFetch([
    { items: rows, nextCursor: 'next' },
    { items: [missing, denied, shared, sharedDenied], nextCursor: null },
    { assets: [
      { assetId: missing.assetId, available: true, thumbnailUrl: cos('filled') },
      { assetId: shared.assetId, available: true, originalUrl: cos('original1') },
      { assetId: sharedDenied.assetId, available: false },
    ], materials: [] },
    { assets: [{ assetId: rows[0].assetId, available: true, thumbnailUrl: cos('renewed') }], materials: [] },
    { assets: [{ assetId: rows[0].assetId, available: false }], materials: [] },
    () => refresh.promise, () => reenter.promise,
    { items: rows.slice(1), nextCursor: null },
  ]);
  const render = (revision, active = true) => dom.render(createElement(Panel, { active, revision }));
  const images = () => dom.all('img').map(image => image.src);
  const click = text => dom.fire(dom.all('button').find(button => button.textContent === text), 'click');
  await render(0);
  assert.deepEqual(calls.map(call => call.url), ['/api/v1/asset-history?limit=30']);
  assert.deepEqual(images(), rows.map(row => row.preview.thumbnailUrl));
  await click('加载更多');
  assert.equal(query(calls[1].url).cursor, 'next');
  assert.deepEqual(body(calls[2]), { assetIds: [missing.assetId, shared.assetId, sharedDenied.assetId], materialIds: [] });
  assert.equal(images().length, 30);
  assert.ok(images().includes(cos('filled')));
  assert.ok(images().includes(cos('thumb1')), '同一资产的缺签行不覆盖已有缩略图的行');
  assert.ok(!images().includes(cos('thumb2')), '同一资产补签失权时撤下之前的缩略图');
  for (const src of [cos('thumb0'), cos('renewed')]) {
    await dom.fire(dom.all('img').find(node => node.src === src), 'error');
    await click('重新获取缩略图');
    assert.deepEqual(body(calls.at(-1)), { assetIds: [rows[0].assetId], materialIds: [] });
  }
  assert.equal(calls.length, 5);
  assert.equal(images().length, 29);
  await click('批量操作');
  await dom.fire(dom.all('button').find(button => button.getAttribute('aria-label') === '选择 结果0'), 'click');
  const assertDenied = () => {
    assert.ok(!images().includes(cos('renewed')) && !images().includes(cos('thumb0')));
    assert.ok(!images().includes(cos('thumb2')));
    assert.match(dom.root.textContent, /已选 1 项/);
    assert.notEqual(dom.all('button').find(button => button.textContent === '下载 ZIP').getAttribute('disabled'), null);
  };
  assertDenied();
  await render(1);
  assert.equal(calls.length, 6);
  assertDenied();
  await act(async () => refresh.reject(new Error('列表读取失败')));
  assertDenied();
  await render(1, false);
  assert.deepEqual(images(), []);
  await render(1);
  assert.equal(calls.length, 7);
  assertDenied();
  await act(async () => reenter.reject(new Error('补签失败')));
  assertDenied();
  await click('重试');
  assert.equal(calls.length, 8);
  assert.deepEqual(images(), rows.slice(1).map(row => row.preview.thumbnailUrl));
  assert.match(dom.root.textContent, /已选 0 项/);
});

test('真实预览 Hook 追加只请求新页、逐卡重签并清除已移除记录的错误', async () => {
  const first = id(1), second = id(2), third = id(3);
  const pages = [[first], [first, second], [first, second, third], [first, second]];
  const requested = [];
  const hook = await mountHook('../src/components/assets/useAssetPreviews.js', 'useAssetPreviews', {
    async resolveAssets({ assetIds }) {
      requested.push(assetIds);
      if (assetIds.includes(third)) throw new Error('重签失败');
      return { assets: assetIds.map(assetId => ({ assetId, thumbnailUrl: cos(`${assetId}-${requested.length}`) })) };
    },
  });
  hook.render(pages[0]);
  await tick();
  const initialUrl = hook.render(pages[0]).previews.get(first).thumbnailUrl;
  assert.equal(hook.render(pages[1]).previews.get(first).thumbnailUrl, initialUrl);
  await tick();
  hook.render(pages[1]).refreshAsset(first);
  hook.render(pages[1]);
  await tick();
  assert.notEqual(hook.render(pages[1]).previews.get(first).thumbnailUrl, initialUrl);
  hook.render(pages[2]);
  await tick();
  assert.equal(hook.render(pages[2]).error.message, '重签失败');
  assert.equal(hook.render(pages[3]).error, null);
  assert.deepEqual(requested, [[first], [second], [first], [third]]);
  hook.render(pages[3], false);
  hook.render(pages[3], true);
  await tick();
  assert.deepEqual(requested.at(-1), [first, second]);
  hook.unmount();
});

test('历史列表移除已签名条目后立即丢弃它的预览', async () => {
  const first = id(1), removed = id(2);
  const original = [first, removed];
  const current = [first];
  const requests = [];
  const hook = await mountHook('../src/components/assets/useAssetPreviews.js', 'useAssetPreviews', {
    async resolveAssets({ assetIds }) {
      requests.push(assetIds);
      return { assets: assetIds.map(assetId => ({ assetId, thumbnailUrl: cos(assetId) })) };
    },
  });
  hook.render(original);
  await tick();
  assert.equal(hook.render(original).previews.has(removed), true);
  assert.deepEqual([...hook.render(current).previews.keys()], [first]);
  await tick();
  assert.deepEqual([...hook.render(current).previews.keys()], [first]);
  assert.deepEqual(requests, [original]);
  hook.unmount();
});

test('切回生成历史重新取签，等待期间不挂回前一次的预览地址', async () => {
  const ids = [id(1)];
  const pending = deferred();
  let requests = 0;
  const hook = await mountHook('../src/components/assets/useAssetPreviews.js', 'useAssetPreviews', {
    resolveAssets() {
      if (++requests === 1) return Promise.resolve({ assets: [{ assetId: ids[0], thumbnailUrl: cos('first') }] });
      return pending.promise;
    },
  });
  hook.render(ids);
  await tick();
  assert.equal(hook.render(ids).previews.get(ids[0]).thumbnailUrl, cos('first'));
  assert.equal(hook.render(ids, false).previews.size, 0);
  hook.render(ids, true);
  const loading = hook.render(ids, true);
  assert.equal(loading.previews.size, 0);
  assert.equal(loading.loading, true);
  pending.resolve({ assets: [{ assetId: ids[0], thumbnailUrl: cos('second') }] });
  await tick();
  assert.equal(hook.render(ids).previews.get(ids[0]).thumbnailUrl, cos('second'));
  assert.equal(requests, 2);
  hook.unmount();
});

test('真实游标 Hook 追加失败保留已加载条目，重试原游标，离开时停止处理迟到读取', async () => {
  const late = deferred();
  const observed = [];
  let fail = true;
  const read = async ({ cursor, signal }) => {
    observed.push({ cursor, signal });
    if (!cursor) return { items: [1], nextCursor: 'page+/=' };
    if (cursor === 'last') return late.promise;
    if (fail) throw new Error('加载失败');
    return { items: [2], nextCursor: 'last' };
  };
  const hook = await mountHook('../src/components/assets/useAssetCursor.js', 'useAssetCursor');
  hook.render(read);
  await tick();
  hook.render(read).loadMore();
  await tick();
  assert.deepEqual(hook.render(read).items, [1]);
  assert.equal(hook.render(read).error.message, '加载失败');
  fail = false;
  hook.render(read).retry();
  await tick();
  assert.deepEqual(hook.render(read).items, [1, 2]);
  hook.render(read).loadMore();
  hook.render(read, { active: false });
  assert.equal(observed.at(-1).signal.aborted, true);
  late.resolve({ items: [3], nextCursor: null });
  await tick();
  assert.deepEqual(hook.render(read, { active: false }).items, [1, 2]);
  assert.deepEqual(observed.map(value => value.cursor), [undefined, 'page+/=', 'page+/=', 'last']);
  hook.unmount();
});

test('实际操作 Hook 超时后重试原 requestId 和载荷，明确成功后新操作使用新编号', async () => {
  const payloads = [];
  const results = [];
  const send = async payload => {
    payloads.push(payload);
    if (payloads.length === 1) throw Object.assign(new Error('结果未知'), { status: 503 });
    return { items: [] };
  };
  const hook = await mountHook('../src/components/assets/useAssetAction.js', 'useAssetAction');
  const success = (_response, payload) => results.push(payload);
  const original = { projectName: '原名称', items: [{ type: 'history', historyId: id(8) }] };
  await hook.render(send, success).submit(original);
  assert.equal(hook.render(send, success).uncertain, true);
  await hook.render(send, success).submit({ ...original, projectName: '本次重试不能改名称' });
  assert.equal(payloads[0], payloads[1]);
  assert.deepEqual({ ...payloads[1], requestId: undefined }, { ...original, requestId: undefined });
  await hook.render(send, success).submit(original);
  assert.notEqual(payloads[1].requestId, payloads[2].requestId);
  assert.equal(results.length, 2);
});

test('重开应用仅删除未持锁的残留，保留另一标签的活动暂存和浏览器正在接管的文件', async t => {
  const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  t.after(() => Object.defineProperty(globalThis, 'navigator', originalNavigator));
  const entries = new Map([
    [id(1), { kind: 'file' }], [id(2), { kind: 'file' }], [id(3), { kind: 'file' }], ['unrelated', { kind: 'file' }],
  ]);
  const retained = new Set();
  const dir = {
    async getFileHandle(key) {
      const handle = {
        kind: 'file',
        async createWritable() { return new WritableStream(); },
        async getFile() { return new File([], key); },
      };
      entries.set(key, handle);
      return handle;
    },
    entries: () => entries.entries(),
    async removeEntry(key) { entries.delete(key); },
  };
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {
    storage: { async getDirectory() { return { async getDirectoryHandle() { return dir; } }; } },
    locks: {
      async request(key, options, callback) {
        const use = typeof options === 'function' ? options : callback;
        if (retained.has(key)) return use(null);
        retained.add(key);
        try { return await use({ name: key }); }
        finally { retained.delete(key); }
      },
    },
  } });
  const marker = 'mio:browser-download:';
  localStorage.setItem(marker + id(2), Date.now());
  localStorage.setItem(marker + id(3), Date.now() - 48 * 60 * 60 * 1000);
  t.after(() => [id(2), id(3)].forEach(key => localStorage.removeItem(marker + key)));
  const live = await createAssetDownloadStage();
  const activeKey = [...entries.keys()].at(-1);
  await recoverAssetDownloadStages();
  assert.deepEqual([...entries.keys()], [id(2), 'unrelated', activeKey]);
  assert.equal(localStorage.getItem(marker + id(3)), null);
  await live.remove();
  assert.equal(entries.has(activeKey), false);
});

test('系统保存窗口在点击调用栈打开，原件在关闭目标写流后才返回已保存', async t => {
  t.after(() => { delete globalThis.showSaveFilePicker; });
  const picker = deferred();
  const chunks = [];
  let pickerOpened = false;
  let closed = false;
  globalThis.showSaveFilePicker = ({ suggestedName }) => {
    assert.equal(suggestedName, 'Mio 资产.zip');
    pickerOpened = true;
    return picker.promise;
  };
  const pending = saveAssetDownload({ file: new File(['archive'], 'file'), name: 'Mio 资产.zip' });
  assert.equal(pickerOpened, true);
  assert.equal(closed, false);
  picker.resolve({ async createWritable() {
    return new WritableStream({ write(value) { chunks.push(Buffer.from(value)); }, close() { closed = true; } });
  } });
  assert.equal(await pending, 'saved');
  assert.equal(closed, true);
  assert.equal(Buffer.concat(chunks).toString(), 'archive');
});

function interruptedRead({ options: { signal } }) {
  return new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  });
}

async function rejectCookieActionWithoutChangingAccount() {
  const generation = request.getAuthSessionGeneration();
  await assert.rejects(request.changeCookieSession(async (_signal, dispatched) => {
    dispatched();
    throw Object.assign(new Error('验证码错误'), { status: 400 });
  }), /验证码错误/);
  assert.equal(request.getAuthSessionGeneration(), generation);
}

test('同账号登录请求中断目录游标读取后结束加载，并以新信号重试原游标', async t => {
  request.setAuthSession({ userId: id(901), sessionId: id(902) });
  t.after(() => request.clearAuthSession());
  const hook = await mountHook('../src/components/assets/useAssetCursor.js', 'useAssetCursor');
  t.after(() => hook.unmount());
  const root = { folderId: null, displayDepth: 1, breadcrumbs: [{ folderId: null, name: '我的资产', displayDepth: 1 }] };
  const read = options => assets.apiListPersonalLibraryNodes(options);
  const calls = mockFetch([
    { ...root, items: [{ libraryItemId: id(903) }], nextCursor: 'next' },
    interruptedRead,
    { ...root, items: [{ libraryItemId: id(904) }], nextCursor: null },
  ]);
  hook.render(read);
  await tick();
  hook.render(read).loadMore();
  await tick();
  assert.equal(hook.render(read).loading, true);
  await rejectCookieActionWithoutChangingAccount();
  await tick();
  const interrupted = hook.render(read);
  assert.equal(interrupted.loading, false);
  assert.match(interrupted.error.message, /列表读取已中止/);
  assert.deepEqual(interrupted.items.map(item => item.libraryItemId), [id(903)]);
  interrupted.retry();
  await tick();
  assert.deepEqual(calls.map(call => query(call.url)), [{}, { cursor: 'next' }, { cursor: 'next' }]);
  assert.equal(calls[2].options.signal.aborted, false);
  assert.deepEqual(hook.render(read).items.map(item => item.libraryItemId), [id(903), id(904)]);
  assert.equal(hook.render(read).error, null);
});

test('同账号登录请求中断批量预览后提供重试，切号仍丢弃迟到的预览结果', async t => {
  request.setAuthSession({ userId: id(905), sessionId: id(906) });
  t.after(() => request.clearAuthSession());
  const hook = await mountHook('../src/components/assets/useAssetPreviews.js', 'useAssetPreviews', { resolveAssets: assets.resolveAssets });
  t.after(() => hook.unmount());
  const assetId = id(907);
  const ids = [assetId];
  const preview = { assetId, available: true, originalUrl: cos('fresh') };
  const late = deferred();
  const readingBody = deferred();
  const calls = mockFetch([
    call => ({ ok: true, status: 200, json() { readingBody.resolve(); return interruptedRead(call); } }),
    { assets: [preview], materials: [] }, () => late.promise,
  ]);
  hook.render(ids);
  await readingBody.promise;
  assert.equal(hook.render(ids).loading, true);
  await rejectCookieActionWithoutChangingAccount();
  await tick();
  const interrupted = hook.render(ids);
  assert.equal(interrupted.loading, false);
  assert.match(interrupted.error.message, /预览读取已中止/);
  interrupted.refresh();
  hook.render(ids);
  await tick();
  const recovered = hook.render(ids);
  assert.equal(recovered.error, null);
  assert.equal(recovered.previews.get(assetId).originalUrl, preview.originalUrl);
  assert.deepEqual(calls.map(call => body(call).assetIds), [ids, ids]);

  recovered.refresh();
  hook.render(ids);
  await tick();
  request.setAuthSession({ userId: id(908), sessionId: id(909) });
  late.resolve(Response.json({ assets: [{ ...preview, originalUrl: cos('late') }], materials: [] }));
  await tick();
  const stale = hook.render(ids);
  assert.equal(stale.error, null);
  assert.equal(stale.previews.get(assetId).originalUrl, preview.originalUrl);
});

test('资产页视频超清按原片选档，关窗后只刷新当前账号的历史和容量', async t => {
  // 仅替换 Node 无法播放的加载动效，页面、弹窗、任务和列表使用实际模块。
  const server = await createTestViteServer({
    server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom',
    plugins: [{
      name: 'asset-test-loading-animation', enforce: 'pre',
      load(path) { if (path.endsWith('/components/LoadingAnimation.jsx')) return 'export default function LoadingAnimation() { return null; }'; },
    }],
  });
  t.after(() => server.close());
  const { default: Page } = await server.ssrLoadModule('/src/pages/AssetsPage.jsx');
  const { recoverVideoEdits } = await server.ssrLoadModule('/src/stores/videoEditStore.js');
  const dom = mountMedia(t);
  const ownerId = id(601), assetId = id(602), jobId = id(603), outputId = id(604);
  recoverVideoEdits(ownerId);
  const preview = { assetId, available: true, posterUrl: cos('poster'), previewVideoUrl: cos('small.mp4'), originalUrl: cos('original.mp4') };
  const original = {
    assetId, historyId: id(605), mediaType: 'video', available: true, displayName: '原片',
    completedAt: '2026-12-01T00:00:00Z', preview,
  };
  const finished = deferred();
  const calls = mockFetch([
    { items: [original], nextCursor: null },
    { assets: [preview], materials: [] },
    { items: [], scenes: { 'video.smart_upscale_1080p': { available: true }, 'video.smart_upscale_4k': { available: true } } },
    { id: jobId, state: 'accepted' }, () => finished.promise,
    { assetId: outputId, status: 'ready', playbackUrl: cos('result.mp4') },
    { items: [{ ...original, assetId: outputId, historyId: id(606), displayName: '成片' }, original], nextCursor: null },
  ]);
  let refreshes = 0;
  await dom.render(createElement(Page, { ownerId, module: 'history', onRefreshStorage: () => refreshes++ }));
  const button = text => dom.all('button').find(node => node.textContent === text || node.getAttribute('aria-label') === text);
  await dom.fire(button('查看 原片'), 'click');
  await dom.fire(button('智能超清'), 'click');
  const [video] = dom.all('video');
  assert.equal(video.src, preview.originalUrl);
  Object.assign(video, { videoWidth: 1920, videoHeight: 1080, duration: 5 });
  await dom.fire(video, 'loadedmetadata');
  assert.equal(button('1080P').getAttribute('disabled'), '');
  assert.equal(button('4K').getAttribute('aria-pressed'), 'true');
  await dom.fire(button('AI生成'), 'click');
  assert.equal(calls[3].url, '/api/v1/compute/videos');
  assert.equal(body(calls[3]).sceneKey, 'video.smart_upscale_4k');
  assert.deepEqual(body(calls[3]).parameters, { sourceAssetId: assetId });
  assert.equal(calls[4].url, '/api/v1/compute/videos/' + jobId);
  await dom.fire(button('关闭'), 'click');
  assert.equal(button('智能超清'), undefined);
  await act(async () => {
    window.dispatchEvent(new CustomEvent('miioo:video-edit-saved', { detail: { ownerId: id(607), type: 'video' } }));
  });
  assert.equal(refreshes, 0);
  await act(async () => finished.resolve(Response.json({
    id: jobId, state: 'completed', outputs: [{ status: 'registered', assetId: outputId }],
  })));
  assert.equal(refreshes, 1);
  assert.deepEqual(calls.slice(5).map(call => call.url), ['/api/v1/assets/' + outputId, '/api/v1/asset-history?limit=30']);
  assert.ok(button('查看 成片') && button('查看 原片'));

  const breadcrumbs = [{ folderId: null, name: '我的资产', displayDepth: 1 }];
  const library = mockFetch([
    { maxBytes: 1000000, items: [{ contentType: 'video/mp4', extensions: ['mp4'] }] },
    { breadcrumbs, displayDepth: 1, nextCursor: null, items: [
      { kind: 'item', libraryItemId: id(608), name: '个人库原片', mediaType: 'video', assetId, path: breadcrumbs },
    ] },
    { assets: [preview], materials: [] }, { assets: [preview], materials: [] },
    { items: [], scenes: { 'video.smart_upscale_1080p': { available: true }, 'video.smart_upscale_4k': { available: true } } },
  ]);
  await dom.render(createElement(Page, { ownerId, module: 'library', onRefreshStorage: () => refreshes++ }));
  await dom.fire(button('查看 个人库原片'), 'click');
  await dom.fire(button('智能超清'), 'click');
  const [libraryVideo] = dom.all('video');
  assert.equal(libraryVideo.src, preview.originalUrl);
  Object.assign(libraryVideo, { videoWidth: 2160, videoHeight: 3840, duration: 5 });
  await dom.fire(libraryVideo, 'loadedmetadata');
  for (const label of ['1080P', '4K', 'AI生成']) assert.equal(button(label).getAttribute('disabled'), '');
  assert.equal(library.at(-1).url, '/api/v1/providers/onelink/models?category=video');
  assert.ok(!library.some(call => call.url === '/api/v1/compute/videos'));
});
