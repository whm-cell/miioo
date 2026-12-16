import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { act, createElement } from 'react';
import { transformWithOxc } from 'vite';
import { createTestViteServer } from './lib/create-test-vite-server.mjs';
import { mountMedia } from './lib/media-dom.mjs';
import { deferred, mockFetch, request } from './lib/mio-contract-harness.mjs';
import { BASE_UPLOAD_POLICY, isPlaceholderImageFormat, mediaContentType, placeholderImageLabel, referenceFormatIssue } from '../src/utils/MediaInputFormats.js';
import { personalLibraryUploadMetadata, putPersonalLibraryUpload, resolveAssets } from '../src/api/AssetLibrary.js';
import {
  LIBRARY_ROOT, canCreateLibraryFolder, libraryDestinationStatus, locateLibraryItem, readLibraryPage, readLibrarySelectionHeight,
} from '../src/components/assets/PersonalLibraryBrowse.js';
import { libraryCopyReceipt, libraryMaterialBlockReason, personalLibraryDownloadSource, submitPersonalLibraryChange } from '../src/components/assets/PersonalLibraryActions.js';
import { createPersonalLibraryUploadQueue, recordLibraryUpload } from '../src/components/assets/PersonalLibraryUpload.js';
import {
  createLocalUploadedPreviewStore, filterRemotePreviewAssetIds, mergeLocalUploadedPreview, reconcileMergedPreviews,
} from '../src/components/assets/useLocalUploadedPreviews.js';
import {
  assetPickerMaterialReason, assetPickerShowsSeedance, assetPickerTypes, createAssetPickerConfirmation,
  matchesAssetPickerReference, refreshAssetPickerSelection, toAssetPickerMaterial, toAssetPickerMedia,
} from '../src/components/assets/AssetPickerData.js';
import { ASSET_MEDIA_TYPE_LABELS, assetCardPreviewUrl, assetSourceLabel, formatAssetBytes, formatAssetPath, formatAssetTime } from '../src/components/assets/AssetLibraryUtils.js';

const { uploadAssetToCos } = await import('../src/api/assets.js');

const id = number => `a3000000-0000-4000-8000-${String(number).padStart(12, '0')}`;
const folder = (number, depth, parentId = null, revision = 1) => ({
  kind: 'folder', folderId: id(number), parentId, name: `目录 ${number}`, displayDepth: depth, revision,
});
const item = (number, folderId = null, revision = 1) => ({
  kind: 'item', libraryItemId: id(number), mediaType: 'image', name: '同名.jpg', revision, folderId, assetId: id(900),
});
const page = (items, nextCursor = null, breadcrumbs = [LIBRARY_ROOT]) => ({
  folderId: breadcrumbs.at(-1).folderId, displayDepth: breadcrumbs.at(-1).displayDepth, items, nextCursor, breadcrumbs,
});
const failure = (status, code) => Response.json({ error: { code, message: code, requestId: id(1) } }, { status });
const body = call => JSON.parse(call.options.body);
const query = call => Object.fromEntries(new URL(call.url, 'https://mio.invalid').searchParams);

test('以虚拟根为第 1 层，允许创建第 10 层，禁止在第 10 层再新建', () => {
  assert.equal(LIBRARY_ROOT.displayDepth, 1);
  assert.equal(canCreateLibraryFolder(9), true);
  assert.equal(canCreateLibraryFolder(10), false);
  assert.match(libraryDestinationStatus('move', [folder(2, 2)], [folder(3, 9)], 2).reason, /超过 10 层/);
  assert.equal(libraryDestinationStatus('copy', [folder(2, 2)], [folder(3, 8)], 2).reason, '');
  assert.equal(libraryDestinationStatus('move', [item(2)], [folder(3, 10)], 0).reason, '');
});

test('目录目的地禁用自身、全部后代和移动原位，同目录复制可用', () => {
  const original = folder(2, 2);
  const source = folder(3, 3, original.folderId);
  const child = folder(4, 4, source.folderId);
  for (const kind of ['move', 'copy']) {
    assert.equal(libraryDestinationStatus(kind, [source], [LIBRARY_ROOT, original, source], 1).canOpen, false);
    const descendants = libraryDestinationStatus(kind, [source], [LIBRARY_ROOT, original, source, child], 1);
    assert.equal(descendants.canOpen, false);
    assert.match(descendants.reason, /子目录/);
  }
  const current = libraryDestinationStatus('move', [source], [LIBRARY_ROOT, original], 1);
  assert.match(current.reason, /当前目录/);
  assert.equal(current.canOpen, true);
  assert.equal(libraryDestinationStatus('copy', [source], [LIBRARY_ROOT, original], 1).reason, '');
});

test('目标深度计算跟随目录游标检查整个子树，叠选祖先后代保留最大层高', async () => {
  const root = folder(2, 7);
  const child = folder(3, 8, root.folderId);
  const grandchild = folder(4, 9, child.folderId);
  const leaf = folder(5, 10, grandchild.folderId);
  const calls = [];
  const read = async ({ folderId, cursor }) => {
    calls.push([folderId, cursor]);
    if (folderId === root.folderId) return cursor ? page([child, item(11)], 'files-only') : page([], 'folders-next');
    if (folderId === child.folderId) return page([grandchild]);
    assert.equal(folderId, grandchild.folderId);
    return page([leaf]);
  };
  assert.equal(await readLibrarySelectionHeight([child, root], { read }), 4);
  assert.ok(calls.some(([, cursor]) => cursor === 'folders-next'));
  assert.ok(!calls.some(([, cursor]) => cursor === 'files-only'));
  assert.ok(!calls.some(([folderId]) => folderId === leaf.folderId));
});

test('文件夹重命名遇 409 回读当前版本，重新确认提交新 baseRevision', async () => {
  const row = folder(2, 2, null, 4);
  const latest = { ...row, name: '并发后的名称', revision: 5 };
  const renamed = { ...latest, name: '最终名称', revision: 6 };
  const calls = mockFetch([() => failure(409, 'REVISION_CONFLICT'), latest, renamed]);
  let conflict;
  await assert.rejects(submitPersonalLibraryChange('rename', [row], { name: '最终名称' }), error => {
    conflict = error;
    assert.equal(error.requestId, id(1));
    assert.deepEqual(error.latestRows, [latest]);
    return /读取最新版本/.test(error.message);
  });
  await submitPersonalLibraryChange('rename', conflict.latestRows, { name: '最终名称' });
  assert.deepEqual(calls.map(call => call.url), Array(3).fill(`/api/v1/personal-library/folders/${row.folderId}`));
  assert.equal(calls[0].options.method, 'PATCH');
  assert.equal(calls[1].options.method, undefined);
  assert.deepEqual(body(calls[0]), { name: '最终名称', baseRevision: 4 });
  assert.deepEqual(body(calls[2]), { name: '最终名称', baseRevision: 5 });
});

test('移动遇 409 按逻辑 ID 回读已改名和换目录的文件，重新提交最新版本', async () => {
  const original = folder(2, 2);
  const target = folder(3, 2);
  const movedTo = folder(4, 2);
  const file = item(10, original.folderId, 12);
  const current = { ...file, name: '并发改名.jpg', folderId: movedTo.folderId, revision: 13 };
  const requestId = id(100);
  const calls = mockFetch([
    () => failure(409, 'REVISION_CONFLICT'),
    page([item(11, original.folderId)], null, [LIBRARY_ROOT, original]),
    page([original, movedTo, target]),
    page([item(12, movedTo.folderId)], 'moved-page', [LIBRARY_ROOT, movedTo]),
    page([current], null, [LIBRARY_ROOT, movedTo]),
    { folders: [], items: [{ ...current, folderId: target.folderId, revision: 14 }], recycleBatchIds: [] },
  ]);
  const toTarget = { targetFolderId: target.folderId, requestId };
  let latestRows;
  await assert.rejects(submitPersonalLibraryChange('move', [file], toTarget), error => {
    latestRows = error.latestRows;
    assert.deepEqual(latestRows, [current]);
    return error.code === 'REVISION_CONFLICT';
  });
  await submitPersonalLibraryChange('move', latestRows, { ...toTarget, requestId: id(101) });
  assert.deepEqual(body(calls[0]), {
    ...toTarget, items: [{ kind: 'item', libraryItemId: file.libraryItemId, baseRevision: 12 }],
  });
  assert.deepEqual(calls.slice(1, 5).map(query), [
    { folderId: original.folderId, limit: '100' }, { limit: '100' },
    { folderId: movedTo.folderId, limit: '100' }, { folderId: movedTo.folderId, cursor: 'moved-page', limit: '100' },
  ]);
  assert.equal(body(calls[5]).items[0].baseRevision, 13);
});

test('单文件改名发送精确版本，409 同名目录不作为陈旧版本处理', async () => {
  const row = item(3, null, 8);
  const calls = mockFetch([() => failure(409, 'FOLDER_NAME_CONFLICT'), { ...row, name: '修改.jpg', revision: 9 }]);
  await assert.rejects(submitPersonalLibraryChange('rename', [folder(2, 2)], { name: '重名' }), error =>
    error.code === 'FOLDER_NAME_CONFLICT' && /同名/.test(error.message) && !error.latestRows);
  await submitPersonalLibraryChange('rename', [row], { name: '修改.jpg' });
  assert.equal(calls[1].url, `/api/v1/personal-library/items/${row.libraryItemId}`);
  assert.deepEqual(body(calls[1]), { name: '修改.jpg', baseRevision: 8 });
});

test('同目录和跨目录复制收据使用服务端最终名称，保留同一原件的独立文件副本', async () => {
  const rows = [folder(2, 2), item(5), item(6)];
  const result = target => ({
    folders: [
      { ...folder(20, 2, target), name: target ? '后端跨目录名' : '后端分配的名称 副本 7' },
      { ...folder(21, 3, id(20)), name: '子文件夹' },
    ],
    items: [{ ...item(22, target), name: '服务端文件.jpg' }, { ...item(23, target), name: '服务端文件.jpg' }],
    recycleBatchIds: [],
  });
  const calls = mockFetch([result(null), result(id(48))]);
  const sameDir = await submitPersonalLibraryChange('copy', rows, { targetFolderId: null, requestId: id(10) });
  const crossDir = await submitPersonalLibraryChange('copy', rows, { targetFolderId: id(48), requestId: id(11) });
  assert.deepEqual(libraryCopyReceipt(sameDir, null).map(({ name }) => name), ['后端分配的名称 副本 7', '服务端文件.jpg', '服务端文件.jpg']);
  assert.deepEqual(libraryCopyReceipt(crossDir, id(48)).map(({ name }) => name), ['后端跨目录名', '服务端文件.jpg', '服务端文件.jpg']);
  assert.equal(new Set(libraryCopyReceipt(crossDir, id(48)).map(entry => entry.id)).size, 3);
  assert.deepEqual(calls.map(call => body(call).targetFolderId), [null, id(48)]);
  assert.deepEqual(rows.map(personalLibraryDownloadSource), [
    { kind: 'folder', folderId: id(2) }, { kind: 'item', libraryItemId: id(5) }, { kind: 'item', libraryItemId: id(6) },
  ]);
});

test('认证素材导入在界面阻止目录、音频和明确超出素材契约的文件', () => {
  assert.match(libraryMaterialBlockReason(folder(2, 2), true), /仅支持图片和视频/);
  assert.match(libraryMaterialBlockReason({ ...item(2), mediaType: 'audio' }, true), /仅支持图片和视频/);
  assert.match(libraryMaterialBlockReason({ ...item(3), contentType: 'image/svg+xml' }, true), /文件格式/);
  assert.match(libraryMaterialBlockReason({ ...item(4), contentType: 'image/png', size: 20 * 1024 ** 2 + 1 }, true), /上限/);
  assert.equal(libraryMaterialBlockReason({ ...item(5), mediaType: 'video', contentType: 'video/quicktime', size: 50 * 1024 ** 2 }, true), '');
});

test('全库搜索保留 item.path，使用匹配结果逻辑 ID 跨页定位同名文件', async () => {
  const parent = folder(2, 2);
  const path = [LIBRARY_ROOT, parent];
  const match = { ...item(14, parent.folderId), path };
  const calls = mockFetch([
    page([match]), page([item(13, parent.folderId)], 'opaque+cursor=', path), page([match], 'more', path),
  ]);
  const search = await readLibraryPage({ folderId: id(21), q: '同名' });
  assert.deepEqual(search.items[0].path, path);
  const located = await locateLibraryItem({ folderId: search.items[0].folderId, libraryItemId: match.libraryItemId });
  assert.equal(located.found, true);
  assert.equal(located.nextCursor, 'more');
  assert.deepEqual(located.items.map(node => node.libraryItemId), [id(13), id(14)]);
  assert.equal(calls[0].url, '/api/v1/personal-library/search?q=%E5%90%8C%E5%90%8D&limit=40');
  assert.deepEqual(calls.slice(1).map(query), [
    { folderId: parent.folderId, limit: '40' }, { folderId: parent.folderId, cursor: 'opaque+cursor=', limit: '40' },
  ]);
});

test('定位未命中有明确结果，重复游标不无限读取，已中止请求不再翻页', async () => {
  assert.equal((await locateLibraryItem({ folderId: null, libraryItemId: id(3), read: async () => page([item(2)]) })).found, false);
  await assert.rejects(locateLibraryItem({ folderId: null, libraryItemId: id(3), read: async () => page([], 'repeat') }), /分页未推进/);
  const controller = new AbortController();
  let reads = 0;
  await assert.rejects(locateLibraryItem({ folderId: null, libraryItemId: id(3), signal: controller.signal, read: async () => {
    reads++;
    controller.abort();
    return page([], 'late');
  } }), { name: 'AbortError' });
  assert.equal(reads, 1);
});

test('仅接受五种后缀、配对 MIME 及 1..20,971,520 字节，空 MIME 按后缀填补', () => {
  const types = { JPG: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', MP4: 'video/mp4', mp3: 'audio/mpeg' };
  for (const [suffix, contentType] of Object.entries(types)) {
    assert.deepEqual(personalLibraryUploadMetadata({ name: `测试.${suffix}`, type: '', size: 20971520 }), {
      filename: `测试.${suffix}`, contentType, size: 20971520,
    });
  }
  for (const size of [0, 20971521]) assert.throws(() => personalLibraryUploadMetadata({ name: 'bad.mp3', type: '', size }), /大小/);
  assert.throws(() => personalLibraryUploadMetadata({ name: 'bad.gif', type: 'image/gif', size: 1 }), /格式/);
  assert.throws(() => personalLibraryUploadMetadata({ name: 'bad.mp3', type: 'image/png', size: 1 }), /格式/);
  assert.throws(() => personalLibraryUploadMetadata({ name: 'a/b.jpg', type: '', size: 1 }), /名称/);
});

function installXhr(t) {
  const original = globalThis.XMLHttpRequest;
  const uploads = [];
  globalThis.XMLHttpRequest = class {
    upload = {};
    headers = {};
    open(method, url) { this.method = method; this.url = url; }
    setRequestHeader(name, value) { this.headers[name] = value; }
    send(payload) { this.payload = payload; uploads.push(this); }
    progress(loaded) { this.upload.onprogress({ loaded }); }
    finish(status = 200) { this.status = status; this.onload(); }
    abort() { this.aborted = true; this.onabort(); }
  };
  t.after(() => {
    if (original) globalThis.XMLHttpRequest = original;
    else delete globalThis.XMLHttpRequest;
  });
  return uploads;
}

async function until(check) {
  for (let index = 0; index < 100; index++) {
    if (check()) return;
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.fail('未达到预期的离线队列状态');
}

const audioFile = () => new File(['abcdef'], '语音.MP3');
const signing = {
  assetId: id(31),
  uploadUrl: 'https://offline-cos.invalid/object',
  expiresIn: 300,
  uploadHeaders: { 'x-cos-acl': 'private', 'x-cos-forbid-overwrite': 'true' },
};

function useQueue(t, onCompleted = () => {}) {
  let rows = [];
  const queue = createPersonalLibraryUploadQueue({ onChange: value => { rows = value; }, onCompleted });
  t.after(() => queue.dispose());
  return { queue, getRows: () => rows };
}

test('在既有 COS PUT API 中真实透传 XHR 字节进度、所有签名头和补齐的 MIME', async t => {
  const uploads = installXhr(t);
  const calls = mockFetch([]);
  const progress = [];
  const promise = putPersonalLibraryUpload(audioFile(), signing, { onProgress: change => progress.push(change) });
  assert.equal(uploads[0].method, 'PUT');
  assert.equal(uploads[0].url, signing.uploadUrl);
  assert.equal(uploads[0].withCredentials, false);
  assert.deepEqual(uploads[0].headers, signing.uploadHeaders);
  assert.equal(uploads[0].payload.type, 'audio/mpeg');
  uploads[0].progress(2);
  assert.deepEqual(progress, [{ loaded: 2, total: 6 }]);
  uploads[0].finish();
  await promise;
  assert.equal(calls.length, 0);
});

test('拒绝项列明原因且直接入失败展示，未发送初始化或 COS 请求', t => {
  const uploads = installXhr(t);
  const calls = mockFetch([]);
  const { queue, getRows } = useQueue(t);
  queue.enqueue([new File(['x'], '非法.gif'), new File([], '空.jpg')], null, '我的资产');
  assert.deepEqual(getRows().map(row => row.status), ['rejected', 'rejected']);
  assert.match(getRows()[0].error, /格式/);
  assert.match(getRows()[1].error, /大小/);
  assert.equal(calls.length, 0);
  assert.equal(uploads.length, 0);
});

test('取消待签名任务时先等分配 ID，再独立 DELETE，COS PUT 未发送', async t => {
  const uploads = installXhr(t);
  const allocate = deferred();
  const calls = mockFetch([() => allocate.promise, { status: 'cancelled', assetId: signing.assetId }]);
  const { queue, getRows } = useQueue(t);
  queue.enqueue([audioFile()], id(40), '我的资产 / 原目录');
  await until(() => calls.length === 1);
  const [{ id: rowId }] = getRows();
  queue.cancel(rowId);
  assert.equal(getRows()[0].status, 'cancelling');
  assert.equal(calls[0].options.signal.aborted, false);
  allocate.resolve(Response.json({ items: [signing] }, { status: 201 }));
  await until(() => getRows()[0].status === 'cancelled');
  assert.equal(uploads.length, 0);
  assert.deepEqual(body(calls[0]), { targetFolderId: id(40), files: [{ filename: '语音.MP3', contentType: 'audio/mpeg', size: 6 }] });
  assert.equal(calls[1].url, `/api/v1/personal-library/uploads/${signing.assetId}`);
  assert.equal(calls[1].options.method, 'DELETE');
  assert.equal(calls[1].options.signal.aborted, false);
});

test('逐个取消上传会中止 COS 请求，发送 DELETE，不会调用 complete', async t => {
  const uploads = installXhr(t);
  const calls = mockFetch([{ items: [signing] }, { status: 'cancelled', assetId: signing.assetId }]);
  const completed = [];
  const { queue, getRows } = useQueue(t, row => completed.push(row));
  queue.enqueue([audioFile()], null, '我的资产');
  await until(() => uploads.length === 1);
  uploads[0].progress(3);
  assert.equal(getRows()[0].loaded, 3);
  queue.cancel(getRows()[0].id);
  await until(() => getRows()[0].status === 'cancelled');
  assert.equal(uploads[0].aborted, true);
  assert.deepEqual(calls.map(call => call.options.method), ['POST', 'DELETE']);
  assert.equal(calls[1].options.body, undefined);
  assert.deepEqual(completed, []);
});

test('complete 与取消竞态以 DELETE 返回的已完成结果为准，回执刷新原目录', async t => {
  const uploads = installXhr(t);
  const actual = { ...item(81, id(41)), mediaType: 'audio', assetId: signing.assetId, name: '已完成后被移动.MP3' };
  const calls = mockFetch([
    { items: [signing] },
    call => new Promise((_resolve, reject) => call.options.signal.addEventListener('abort', () => reject(call.options.signal.reason), { once: true })),
    { status: 'completed', item: actual },
  ]);
  const visibleFolder = id(41);
  let folderRevisions = new Map([[visibleFolder, 4]]);
  const receipts = [];
  const { queue, getRows } = useQueue(t, (row, targetFolderId) => {
    receipts.push(row);
    folderRevisions = recordLibraryUpload(folderRevisions, targetFolderId);
  });
  queue.enqueue([audioFile()], id(40), '我的资产 / 原目录');
  await until(() => uploads.length === 1);
  uploads[0].finish();
  await until(() => calls.length === 2);
  queue.cancel(getRows()[0].id);
  await until(() => receipts.length === 1);
  assert.deepEqual(receipts, [actual]);
  assert.equal(calls[2].options.method, 'DELETE');
  assert.deepEqual(getRows(), []);
  assert.equal(folderRevisions.get(visibleFolder), 4);
  assert.equal(folderRevisions.get(id(40)), 1);
});

test('非同目录正常上传完成只更新快照目标目录，原始响应不会串到当前目录', async t => {
  const uploads = installXhr(t);
  const target = id(40);
  const calls = mockFetch([{ items: [signing] }, { status: 'completed', item: { ...item(81, target), assetId: signing.assetId } }]);
  let revisions = new Map([[id(41), 3]]);
  const { queue, getRows } = useQueue(t, (_row, targetFolderId) => { revisions = recordLibraryUpload(revisions, targetFolderId); });
  queue.enqueue([audioFile()], target, '我的资产 / 原目录');
  await until(() => uploads.length === 1);
  uploads[0].finish();
  await until(() => !getRows().length);
  assert.equal(body(calls[0]).targetFolderId, target);
  assert.equal(calls[1].url, `/api/v1/personal-library/uploads/${signing.assetId}/complete`);
  assert.equal(revisions.get(id(41)), 3);
  assert.equal(revisions.get(target), 1);
});

test('队列销毁或账户改变后中止进行中的请求并丢弃旧回写', async t => {
  const uploads = installXhr(t);
  const calls = mockFetch([{ items: [signing] }]);
  const receipts = [];
  request.setAuthSession({ userId: id(20), sessionId: id(21) });
  const { queue } = useQueue(t, row => receipts.push(row));
  queue.enqueue([audioFile()], null, '我的资产');
  await until(() => uploads.length === 1);
  request.setAuthSession({ userId: id(22), sessionId: id(23) });
  await until(() => uploads[0].aborted);
  queue.dispose();
  assert.deepEqual(receipts, []);
  assert.equal(calls.length, 1);
  request.clearAuthSession();
});

const seedanceGroup = { groupId: id(80), type: 'real', state: 'ready', authStatus: 'verified', name: '真人' };
const material = { materialId: id(82), groupId: id(80), sourceAssetId: null, assetType: 'video', state: 'active', name: '可用素材' };
const remoteOnly = { available: true, previewUnavailable: true };

test('普通选择器只开放两源，调用方允许且类型适配时开放认证素材', () => {
  assert.deepEqual(assetPickerTypes('media'), ['image', 'video']);
  assert.deepEqual(assetPickerTypes('all'), ['image', 'video', 'audio']);
  assert.deepEqual(assetPickerTypes('subtitle'), []);
  assert.equal(assetPickerShowsSeedance(assetPickerTypes('media'), {}), false);
  assert.equal(assetPickerShowsSeedance(assetPickerTypes('all'), { model: 'doubao-seedance-2.0' }), false);
  assert.equal(assetPickerShowsSeedance(assetPickerTypes('media'), { includeSeedanceLibrary: 'true' }), false);
  assert.equal(assetPickerShowsSeedance(assetPickerTypes('image'), { includeSeedanceLibrary: true }), true);
  assert.equal(assetPickerShowsSeedance(assetPickerTypes('audio'), { includeSeedanceLibrary: true }), false);
});

test('状态待核对、未就绪或签发不可用的素材禁选，可用的远程素材可凭稳定 ID 选择', () => {
  assert.equal(assetPickerMaterialReason(material, remoteOnly, seedanceGroup), '');
  assert.match(assetPickerMaterialReason({ ...material, state: 'processing' }, null, seedanceGroup), /审核/);
  assert.match(assetPickerMaterialReason({ ...material, state: 'unknown', errorCode: null }, null, seedanceGroup), /待核对/);
  assert.match(assetPickerMaterialReason(material, { available: false }, seedanceGroup), /失效/);
  assert.match(assetPickerMaterialReason(material, remoteOnly, { ...seedanceGroup, state: 'failed' }), /未就绪/);
});

test('跨三源确认返回旧回填字段、独立逻辑条目和最新签名，remote-only 保留 materialId', async () => {
  const history = { historyId: id(1), mediaType: 'image', assetId: id(900), available: true, displayName: '旧历史' };
  const current = { assetId: id(900), available: true, originalUrl: 'https://preview.invalid/raw?fresh=1', thumbnailUrl: 'https://preview.invalid/thumb?fresh=1' };
  const calls = mockFetch([{ assets: [current], materials: [{ ...remoteOnly, materialId: material.materialId }] }]);
  const selected = await refreshAssetPickerSelection([
    { source: 'history', row: history }, { source: 'library', row: item(12) }, { source: 'library', row: item(13) },
    { source: 'seedance', row: material, group: seedanceGroup },
  ]);
  assert.deepEqual(body(calls[0]), { assetIds: [history.assetId], materialIds: [material.materialId] });
  assert.deepEqual(selected.slice(0, 3).map(entry => [entry.id, entry.assetId, entry.asset_id, entry.fileUrl, entry.asset_type]),
    Array(3).fill([history.assetId, history.assetId, history.assetId, current.originalUrl, 'image']));
  assert.deepEqual(selected.map(entry => entry.pickerId), [`history:${id(1)}`, `library:${id(12)}`, `library:${id(13)}`, `seedance:${material.materialId}`]);
  assert.equal(selected[3].id, selected[3].materialId);
  assert.equal(selected[3].assetId, undefined);
  assert.equal(selected[3].url, undefined);
  assert.equal(selected[3].isSeedanceMaterial, true);
});

test('材料身份预选不依赖签名，旧普通媒体 URL 只用作兼容显示识别', () => {
  const url = 'https://preview.invalid/images/common.jpg?signature=old';
  const refs = { ids: [material.materialId], urls: [url] };
  assert.equal(matchesAssetPickerReference({ ...material, url }, refs), true);
  assert.equal(matchesAssetPickerReference({ ...material, url, materialId: id(81) }, refs), false);
  assert.equal(matchesAssetPickerReference({ assetId: id(900), url: url.replace('old', 'new') }, refs), true);
  assert.equal(matchesAssetPickerReference({ assetId: id(900), url: url.replace('images', 'other') }, refs), false);
});

test('确认时重新签发失败或素材失效会保留弹窗并报告错误', async () => {
  const controller = new AbortController();
  const entries = [{ source: 'seedance', row: material, group: seedanceGroup }];
  mockFetch([{ assets: [], materials: [{ materialId: material.materialId, available: false }] }]);
  let state;
  const confirm = createAssetPickerConfirmation(value => { state = typeof value === 'function' ? value(state) : value; });
  await confirm({ entries, signal: controller.signal, onConfirm: () => assert.fail('失效项不可回填'), onClose: () => assert.fail('错误后应保留弹窗') });
  assert.match(state.error, /失效/);
  assert.equal(state.busy, false);
});

test('选择器防双提交，切帐号时拒绝旧回调，调用方返回 false 保留弹窗', async () => {
  const allocated = deferred();
  const entries = [{ source: 'seedance', row: material, group: seedanceGroup }];
  const owner = new AbortController();
  let calls = 0;
  let closed = 0;
  let states = [];
  const confirm = createAssetPickerConfirmation(value => { states.push(value); }, () => allocated.promise);
  const props = { entries, signal: owner.signal, onConfirm: () => { calls++; return false; }, onClose: () => closed++ };
  const ongoing = confirm(props);
  await confirm(props);
  assert.equal(states.length, 1);
  owner.abort();
  allocated.resolve([{ id: material.materialId }]);
  await ongoing;
  assert.equal(calls, 0);

  await confirm({ ...props, signal: new AbortController().signal });
  assert.equal(calls, 1);
  assert.equal(closed, 0);
});

test('调用方异步拒绝或迟到响应无法关闭弹窗，失败释放确认锁', async () => {
  let state;
  const pending = deferred();
  const controller = new AbortController();
  const confirm = createAssetPickerConfirmation(value => { state = typeof value === 'function' ? value(state) : value; }, async () => [{}]);
  const entries = [{ source: 'history' }];
  const props = { entries, signal: controller.signal, onClose: () => assert.fail('不能关闭弹窗') };
  await confirm({ ...props, onConfirm: () => { throw new Error('没有保存'); } });
  assert.deepEqual(state, { busy: false, error: '没有保存' });
  const action = confirm({ ...props, onConfirm: () => pending.promise });
  await new Promise(resolve => setImmediate(resolve));
  controller.abort();
  pending.resolve();
  await action;
});

test('刷新签名期间调用方更新禁选条件时，只回填仍可用的新选项', async () => {
  const response = deferred();
  const signal = new AbortController().signal;
  const assets = [{ id: id(1) }, { id: id(2) }];
  const excluded = new Set();
  let received;
  const confirm = createAssetPickerConfirmation(() => {}, () => response.promise);
  const ongoing = confirm({
    entries: assets.map(asset => ({ asset })), signal,
    isEligible: asset => !excluded.has(asset.id),
    onConfirm: result => { received = result; },
  });
  excluded.add(assets[0].id);
  response.resolve(assets);
  await ongoing;
  assert.deepEqual(received, [assets[1]]);
});

test('入库回执丢失后用原 assetId 核对，POST 或 PUT 初始化均不会重做', async t => {
  const uploads = installXhr(t);
  const actual = { ...item(86, id(40)), mediaType: 'audio', assetId: signing.assetId, name: '已完成.MP3' };
  const firstCommit = () => { throw new TypeError('入库已提交，响应中断'); };
  const calls = mockFetch([{ items: [signing] }, firstCommit, { status: 'completed', item: actual }]);
  const receipts = [];
  const { queue, getRows } = useQueue(t, (file, folderId) => receipts.push([file, folderId]));
  queue.enqueue([audioFile()], id(40), '我的资产 / 原目录');
  await until(() => uploads.length === 1);
  uploads[0].finish();
  await until(() => getRows()[0]?.status === 'completeUnknown');
  assert.equal(getRows()[0].assetId, signing.assetId);
  await new Promise(resolve => setImmediate(resolve));
  queue.recheck(getRows()[0].id);
  await until(() => receipts.length === 1);
  assert.deepEqual(receipts, [[actual, id(40)]]);
  assert.deepEqual(calls.map(call => call.url), [
    '/api/v1/personal-library/uploads',
    `/api/v1/personal-library/uploads/${signing.assetId}/complete`,
    `/api/v1/personal-library/uploads/${signing.assetId}/complete`,
  ]);
  assert.equal(uploads.length, 1);
  assert.deepEqual(getRows(), []);
});

test('入库校验明确拒绝时显示失败，核对按钮逻辑不会再发 complete', async t => {
  const uploads = installXhr(t);
  const calls = mockFetch([{ items: [signing] }, () => failure(409, 'ASSET_SIZE_MISMATCH')]);
  const { queue, getRows } = useQueue(t);
  queue.enqueue([audioFile()], null, '我的资产');
  await until(() => uploads.length === 1);
  uploads[0].finish();
  await until(() => getRows()[0]?.status === 'failed');
  assert.match(getRows()[0].error, /ASSET_SIZE_MISMATCH/);
  queue.recheck(getRows()[0].id);
  assert.equal(calls.length, 2);
});

test('同账号登录写请求 400 使旧上传退出，后续新任务使用新信号并完成', async t => {
  const uploads = installXhr(t);
  request.setAuthSession({ userId: id(97), sessionId: id(98) });
  t.after(() => request.clearAuthSession());
  const second = { ...signing, assetId: id(32), uploadUrl: 'https://offline-cos.invalid/fresh' };
  const actual = { ...item(85), mediaType: 'audio', assetId: second.assetId, name: '新文件.MP3' };
  const calls = mockFetch([{ items: [signing] }, { items: [second] }, { status: 'completed', item: actual }]);
  const receipts = [];
  const { queue, getRows } = useQueue(t, row => receipts.push(row));
  queue.enqueue([audioFile()], null, '我的资产');
  await until(() => uploads.length === 1);
  const generation = request.getAuthSessionGeneration();
  await assert.rejects(request.changeCookieSession(async (_signal, dispatched) => {
    dispatched();
    throw Object.assign(new Error('验证码错误'), { status: 400 });
  }), /验证码错误/);
  assert.equal(request.getAuthSessionGeneration(), generation);
  await until(() => getRows()[0]?.status === 'failed');
  assert.equal(uploads[0].aborted, true);
  assert.match(getRows()[0].error, /上传已中止/);
  queue.enqueue([audioFile()], null, '我的资产');
  await until(() => uploads.length === 2);
  assert.equal(calls[1].options.signal.aborted, false);
  uploads[1].finish();
  await until(() => receipts.length === 1);
  assert.deepEqual(receipts, [actual]);
  assert.equal(calls[2].url, `/api/v1/personal-library/uploads/${second.assetId}/complete`);
});

function componentHooks() {
  const slots = [];
  let index = 0;
  const access = initialize => {
    const position = index++;
    if (!(position in slots)) slots[position] = initialize();
    return position;
  };
  return {
    start: () => { index = 0; },
    useState(initial) {
      const position = access(() => typeof initial === 'function' ? initial() : initial);
      return [slots[position], value => { slots[position] = typeof value === 'function' ? value(slots[position]) : value; }];
    },
    useRef(initial) { return slots[access(() => ({ current: initial }))]; },
    useEffect(callback) { access(callback); },
    useLayoutEffect(callback) { callback(); },
    useId() { return 'picker-offline-test'; },
  };
}

const element = (type, props, ...children) => ({ type, props: props || {}, children });
const elementOf = (node, predicate) => {
  if (!node || typeof node !== 'object') return undefined;
  if (predicate(node)) return node;
  for (const child of (Array.isArray(node) ? node : node.children ?? [])) {
    const result = elementOf(child, predicate);
    if (result) return result;
  }
};

async function readComponent(sourcePath, name, bounds, bindings) {
  const source = await readFile(new URL(sourcePath, import.meta.url), 'utf8');
  const start = source.indexOf(bounds[0]);
  assert.notEqual(start, -1);
  const end = bounds[1] ? source.indexOf(bounds[1], start + 1) : source.length;
  assert.ok(end > start);
  const { code } = await transformWithOxc(source.slice(start, end).replace(/\bexport (?:default )?/g, ''), sourcePath, {
    jsx: { runtime: 'classic', pragma: 'element', pragmaFrag: 'fragment' },
  });
  return new Function(...Object.keys(bindings), `${code}\nreturn ${name};`)(...Object.values(bindings));
}

test('确认等待重签时实际选择器禁用重复确认，关闭入口仍可用并立即中止请求', async () => {
  const hooks = componentHooks();
  const history = Symbol('HistoryPickerSource');
  const confirmed = [];
  let closed = 0;
  const Picker = await readComponent('../src/components/AssetPickerModal.jsx', 'AccountAssetPickerModal', ['function AccountAssetPickerModal'], {
    ...hooks, element, ConfirmDialog: Symbol('ConfirmDialog'), TextButton: Symbol('TextButton'), Tabs: Symbol('Tabs'),
    HistoryPickerSource: history, LibraryPickerSource: Symbol('LibraryPickerSource'), SeedancePickerSource: Symbol('SeedancePickerSource'),
    referenceFormatIssue, getAuthRequestSignal: request.getAuthRequestSignal, matchesAssetPickerReference, createAssetPickerConfirmation,
    getAuthSessionGeneration: request.getAuthSessionGeneration,
    SOURCES: [{ value: 'history', label: '生成历史' }, { value: 'library', label: '我的资产' }],
  });
  const props = {
    certifiedTypes: [], types: ['image'], accept: 'image',
    onConfirm: assets => { confirmed.push(assets); }, onClose: () => closed++,
  };
  const render = () => { hooks.start(); return Picker(props); };
  const row = { historyId: id(1), assetId: id(2), mediaType: 'image', displayName: '结果' };
  const fresh = { assetId: row.assetId, available: true, originalUrl: 'https://preview.invalid/latest' };
  const initial = render();
  elementOf(initial, node => node.type === history).props.selection.toggle({
    asset: toAssetPickerMedia(row, fresh, 'history'), row, source: 'history',
  });
  const pendingSignature = deferred();
  const calls = mockFetch([() => pendingSignature.promise]);
  render().props.onConfirm();
  await until(() => calls.length === 1);
  const waiting = render();
  assert.equal(waiting.props.confirmDisabled, true);
  assert.equal(Boolean(waiting.props.busy), false);
  assert.match(waiting.props.confirmText, /正在确认/);
  waiting.props.onConfirm();
  waiting.props.onCancel();
  waiting.props.onCancel();
  assert.equal(calls[0].options.signal.aborted, true);
  assert.equal(closed, 1);
  pendingSignature.resolve(Response.json({ assets: [fresh], materials: [] }));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.length, 1);
  assert.deepEqual(confirmed, []);
});

async function pickerMediaFixture(source, row, preview, group, formats) {
  const mediaHooks = componentHooks();
  const useAssetPickerPreview = await readComponent('../src/components/assets/useAssetPickerPreview.js', 'useAssetPickerPreview',
    ['export default function useAssetPickerPreview'], { ...mediaHooks, resolveAssets });
  const PickerMedia = await readComponent('../src/components/assets/AssetPickerSources.jsx', 'PickerMediaCard',
    ['function PickerMediaCard', 'function PickerResults'], {
      element, AssetCard: Symbol('AssetCard'), useAssetPickerPreview, formatAssetPath,
      assetPickerMaterialReason, toAssetPickerMaterial, toAssetPickerMedia,
    });
  const cardHooks = componentHooks();
  const icon = () => null;
  const AssetCard = await readComponent('../src/components/assets/AssetsCards.jsx', 'AssetCard', ['const MEDIA_ICONS'], {
    ...cardHooks, element, AudioLines: icon, File: icon, FileImage: icon, Film: icon, Folder: icon, TriangleAlert: icon,
    Checkbox: Symbol('Checkbox'), TextButton: Symbol('TextButton'), AssetsAudioCard: Symbol('AssetsAudioCard'),
    placeholderImageLabel, ImageFormatPlaceholder: Symbol('placeholder'), ASSET_MEDIA_TYPE_LABELS, assetCardPreviewUrl, assetSourceLabel, formatAssetTime,
  });
  const selection = { formatIssue: asset => referenceFormatIssue(asset, formats), selected: new Map(), isPreselected: () => false, isExcluded: () => false, accepts: () => true };
  return {
    render() {
      mediaHooks.start();
      cardHooks.start();
      const props = PickerMedia({ source, row, preview, group, selection }).props;
      return { props, element: AssetCard(props) };
    },
  };
}

for (const source of ['history', 'library', 'seedance']) {
  test(`选择器 ${source} 缩略图加载失败可按稳定编号重签，临时错误保留重试`, async () => {
    const row = source === 'seedance' ? material
      : source === 'history' ? { ...item(41), historyId: id(42), available: true, displayName: '历史图片' }
        : { ...item(41), path: [LIBRARY_ROOT] };
    const preview = { available: true, originalUrl: 'https://preview.invalid/old-source',
      thumbnailUrl: 'https://preview.invalid/expired-thumbnail', posterUrl: 'https://preview.invalid/expired-poster' };
    const renewed = { ...preview, originalUrl: 'https://preview.invalid/new-source',
      thumbnailUrl: 'https://preview.invalid/new-thumbnail', posterUrl: 'https://preview.invalid/new-poster' };
    const fresh = source === 'seedance' ? { assets: [], materials: [{ ...renewed, materialId: row.materialId, previewUnavailable: false }] }
      : { assets: [{ ...renewed, assetId: row.assetId }], materials: [] };
    const requestBody = source === 'seedance' ? { assetIds: [], materialIds: [row.materialId] } : { assetIds: [row.assetId], materialIds: [] };
    const fixture = await pickerMediaFixture(source, row, preview, seedanceGroup);
    const thumbnail = card => elementOf(card.element, node => node.type?.name === 'AssetThumbnail');
    const retry = card => elementOf(card.element, node => node.type?.name === 'ThumbnailRetry');
    const calls = mockFetch([() => failure(503, 'ASSET_UNAVAILABLE'), fresh]);
    thumbnail(fixture.render()).props.onError();
    await retry(fixture.render()).props.onRetry();
    assert.match(retry(fixture.render()).props.error.message, /ASSET_UNAVAILABLE/);
    await retry(fixture.render()).props.onRetry();
    assert.equal(retry(fixture.render()), undefined);
    assert.equal(thumbnail(fixture.render()).props.src, source === 'seedance' ? renewed.posterUrl : renewed.thumbnailUrl);
    assert.deepEqual(calls.map(body), [requestBody, requestBody]);
  });
}

test('缺少本地预览的有效远端认证素材可选，并显示无预览原因', async () => {
  const fixture = await pickerMediaFixture('seedance', material, remoteOnly, seedanceGroup);
  const { element: card, props } = fixture.render();
  assert.equal(props.disabled, false);
  assert.match(props.description, /无本地预览/);
  assert.equal(elementOf(card, node => node.type?.name === 'ThumbnailRetry'), undefined);
});

test('putPersonalLibraryUpload (XHR/fetch) 与 uploadAssetToCos 完整透传 x-cos-acl 和 x-cos-forbid-overwrite', async t => {
  const expectedHeaders = { 'x-cos-acl': 'private', 'x-cos-forbid-overwrite': 'true' };
  const imageFile = new File(['png-bytes'], '封面.png', { type: 'image/png' });
  const videoFile = new File(['mp4-bytes'], '片段.mp4', { type: 'video/mp4' });
  const uploads = installXhr(t);
  let calls = mockFetch([
    () => new Response(null, { status: 200 }),
    { assetId: id(60), uploadUrl: 'https://offline-cos.invalid/generic', expiresIn: 300, uploadHeaders: expectedHeaders },
    () => new Response(null, { status: 200 }),
    { assetId: id(60), status: 'ready' },
  ]);

  const xhrPromise = putPersonalLibraryUpload(videoFile, {
    uploadUrl: 'https://offline-cos.invalid/video',
    uploadHeaders: expectedHeaders,
  }, { onProgress: () => {} });
  assert.deepEqual(uploads[0].headers, expectedHeaders);
  assert.equal(uploads[0].withCredentials, false);
  uploads[0].finish(200);
  await xhrPromise;

  await putPersonalLibraryUpload(imageFile, {
    uploadUrl: 'https://offline-cos.invalid/image',
    uploadHeaders: expectedHeaders,
  });
  assert.equal(calls[0].url, 'https://offline-cos.invalid/image');
  assert.equal(calls[0].options.method, 'PUT');
  assert.equal(calls[0].options.credentials, 'omit');
  assert.deepEqual(calls[0].options.headers, expectedHeaders);

  const completed = await uploadAssetToCos(imageFile);
  assert.deepEqual(completed, { assetId: id(60), status: 'ready' });
  assert.equal(calls[1].url, '/api/v1/assets/uploads');
  assert.equal(calls[2].url, 'https://offline-cos.invalid/generic');
  assert.equal(calls[2].options.method, 'PUT');
  assert.equal(calls[2].options.credentials, 'omit');
  assert.deepEqual(calls[2].options.headers, expectedHeaders);
  assert.equal(calls[3].url, `/api/v1/assets/${id(60)}/complete`);
  assert.deepEqual(body(calls[3]), {});
});

test('上传队列在正常完成、重查与取消竞态完成时都透传原 File 供本地即时预览', async t => {
  const uploads = installXhr(t);
  const targetFolder = id(40);
  const visibleFolder = id(41);
  const imgFile = new File(['img-data'], '海报.png', { type: 'image/png' });
  const audFile = new File(['aud-data'], '配音.MP3');
  const vidFile = new File(['vid-data'], '片花.mp4', { type: 'video/mp4' });
  const imgSigning = { ...signing, assetId: id(71) };
  const audSigning = { ...signing, assetId: id(72) };
  const vidSigning = { ...signing, assetId: id(73) };
  const imgItem = { ...item(91, targetFolder), mediaType: 'image', assetId: imgSigning.assetId, name: '海报.png', contentType: 'image/png', size: imgFile.size };
  const audItem = { ...item(92, targetFolder), mediaType: 'audio', assetId: audSigning.assetId, name: '配音.MP3', contentType: 'audio/mpeg', size: audFile.size };
  const vidItem = { ...item(93, targetFolder), mediaType: 'video', assetId: vidSigning.assetId, name: '片花.mp4', contentType: 'video/mp4', size: vidFile.size };
  const calls = mockFetch([
    { items: [imgSigning] },
    { status: 'completed', item: imgItem },
    { items: [audSigning] },
    () => { throw new TypeError('响应中断'); },
    { status: 'completed', item: audItem },
    { items: [vidSigning] },
    call => new Promise((_resolve, reject) => call.options.signal.addEventListener('abort', () => reject(call.options.signal.reason), { once: true })),
    { status: 'completed', item: vidItem },
  ]);

  let revisions = new Map([[visibleFolder, 5]]);
  const completed = [];
  const { queue, getRows } = useQueue(t, (entry, folderId, file) => {
    revisions = recordLibraryUpload(revisions, folderId);
    completed.push({ entry, folderId, file });
  });

  queue.enqueue([imgFile], targetFolder, '我的资产 / 目标');
  await until(() => uploads.length === 1);
  uploads[0].finish(200);
  await until(() => completed.length === 1);
  assert.equal(completed[0].file, imgFile);
  assert.equal(completed[0].folderId, targetFolder);
  assert.equal(revisions.get(visibleFolder), 5);
  assert.equal(revisions.get(targetFolder), 1);

  queue.enqueue([audFile], targetFolder, '我的资产 / 目标');
  await until(() => uploads.length === 2);
  uploads[1].finish(200);
  await until(() => getRows()[0]?.status === 'completeUnknown');
  queue.recheck(getRows()[0].id);
  await until(() => completed.length === 2);
  assert.equal(completed[1].file, audFile);
  assert.equal(completed[1].folderId, targetFolder);
  assert.equal(revisions.get(visibleFolder), 5);
  assert.equal(revisions.get(targetFolder), 2);

  queue.enqueue([vidFile], targetFolder, '我的资产 / 目标');
  await until(() => uploads.length === 3);
  uploads[2].finish(200);
  await until(() => calls.length === 7);
  queue.cancel(getRows()[0].id);
  await until(() => completed.length === 3);
  assert.equal(calls[7].options.method, 'DELETE');
  assert.equal(completed[2].file, vidFile);
  assert.equal(completed[2].folderId, targetFolder);
  assert.equal(revisions.get(visibleFolder), 5);
  assert.equal(revisions.get(targetFolder), 3);
});

test('本地上传预览存储仅驻留内存，在替换、淘汰、销毁与切号时调用 URL.revokeObjectURL', () => {
  request.setAuthSession({ userId: id(101), sessionId: id(102) });
  const created = [];
  const revoked = [];
  let seq = 0;
  const snapshots = [];
  const store = createLocalUploadedPreviewStore({
    maxEntries: 2,
    onChange: next => snapshots.push(next),
    createObjectURL: blob => {
      const url = `blob:local-${++seq}`;
      created.push({ url, type: blob.type, size: blob.size });
      return url;
    },
    revokeObjectURL: url => revoked.push(url),
  });

  const beforeLocalStorage = localStorage.length;
  const beforeSessionStorage = sessionStorage.length;
  const first = store.register(id(1), new File(['img1'], 'a.png', { type: 'image/png' }), { mediaType: 'image', contentType: 'image/png', size: 4 });
  assert.equal(first.objectUrl, 'blob:local-1');
  assert.equal(localStorage.length, beforeLocalStorage);
  assert.equal(sessionStorage.length, beforeSessionStorage);

  // Empty MIME file receives inferred MIME on its preview blob.
  const second = store.register(id(2), new File(['mp3'], 'voice.MP3'), { mediaType: 'audio', size: 3 });
  assert.equal(second.objectUrl, 'blob:local-2');
  assert.equal(created[1].type, 'audio/mpeg');

  // Replacing an existing assetId revokes its previous ObjectURL.
  const replaced = store.register(id(1), new File(['img1-v2'], 'a.png', { type: 'image/png' }), { mediaType: 'image', contentType: 'image/png', size: 7 });
  assert.equal(replaced.objectUrl, 'blob:local-3');
  assert.deepEqual(revoked, ['blob:local-1']);

  // Exceeding maxEntries evicts and revokes the oldest entry (id(2)).
  store.register(id(3), new File(['mp4'], 'clip.mp4', { type: 'video/mp4' }), { mediaType: 'video', contentType: 'video/mp4', size: 3 });
  assert.deepEqual(revoked, ['blob:local-1', 'blob:local-2']);
  assert.deepEqual([...store.getSnapshot().keys()], [id(1), id(3)]);

  // Auth session generation change immediately revokes all URLs and rejects stale registrations.
  request.setAuthSession({ userId: id(103), sessionId: id(104) });
  assert.deepEqual(revoked, ['blob:local-1', 'blob:local-2', 'blob:local-3', 'blob:local-4']);
  assert.equal(store.getSnapshot().size, 0);
  assert.equal(store.register(id(4), new File(['late'], 'late.png', { type: 'image/png' })), null);
  store.dispose();

  // Explicit evict and unmount dispose revoke held URLs.
  const disposedRevoked = [];
  const nextStore = createLocalUploadedPreviewStore({
    createObjectURL: () => `blob:local-${++seq}`,
    revokeObjectURL: url => disposedRevoked.push(url),
  });
  const a = nextStore.register(id(5), new File(['a'], 'a.png', { type: 'image/png' }), { mediaType: 'image' });
  const b = nextStore.register(id(6), new File(['b'], 'b.mp4', { type: 'video/mp4' }), { mediaType: 'video' });
  assert.equal(nextStore.evict(id(5)), true);
  assert.deepEqual(disposedRevoked, [a.objectUrl]);
  nextStore.dispose();
  assert.deepEqual(disposedRevoked, [a.objectUrl, b.objectUrl]);
  request.clearAuthSession();
});

test('个人库视频上传后沿用本地 Blob，静置不补读，重新进入才获取远端封面', async t => {
  const server = await createTestViteServer({ server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom' });
  t.after(() => server.close());
  const { default: Panel } = await server.ssrLoadModule('/src/components/assets/PersonalLibraryPanel.jsx');
  const dom = mountMedia(t);
  const uploads = installXhr(t);
  const video = { ...item(81), assetId: signing.assetId, name: '视频.mp4', mediaType: 'video' };
  const preview = { assetId: video.assetId, available: true, originalUrl: 'https://cos.invalid/original' };
  const posterUrl = 'https://cos.invalid/poster';
  const calls = mockFetch([
    BASE_UPLOAD_POLICY, page([]), { items: [signing] }, { status: 'completed', item: video }, page([video]),
    { assets: [preview], materials: [] }, BASE_UPLOAD_POLICY, { assets: [{ ...preview, posterUrl }], materials: [] },
  ]);
  const render = active => dom.render(createElement(Panel, { active, revision: 0, onRefreshStorage: () => {} }));
  await render(true);
  const fileInput = dom.all('input').find(input => input.type === 'file');
  await dom.fire(dom.all('button').find(button => button.textContent === '上传文件'), 'click');
  fileInput.files = [new File(['local'], video.name, { type: 'video/mp4' })];
  await dom.fire(fileInput, 'change');
  assert.equal(uploads.length, 1);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await act(async () => uploads[0].finish());
  const resolves = () => calls.filter(call => call.url === '/api/v1/assets/resolve').map(body);
  assert.deepEqual(resolves(), [{ assetIds: [video.assetId], materialIds: [] }]);
  const [local] = dom.all('video');
  assert.match(local.src, /^blob:/);
  await act(async () => t.mock.timers.tick(16_001));
  assert.equal(resolves().length, 1);
  assert.equal(dom.all('video')[0], local);
  await render(false);
  await render(true);
  assert.equal(resolves().length, 2);
  assert.equal(dom.all('video').length, 0);
  assert.deepEqual(dom.all('img').map(image => image.src), [posterUrl]);
});

test('当次会话本地回显跳过图片/音频即时 resolve，视频支持本地播放与异步封面收敛，刷新后回退 COS 源', async () => {
  const imageNode = { kind: 'item', libraryItemId: id(11), assetId: id(21), mediaType: 'image', name: '新图.png', size: 120, contentType: 'image/png' };
  const audioNode = { kind: 'item', libraryItemId: id(12), assetId: id(22), mediaType: 'audio', name: '新音频.mp3', size: 240, contentType: 'audio/mpeg' };
  const videoNode = { kind: 'item', libraryItemId: id(13), assetId: id(23), mediaType: 'video', name: '新视频.mp4', size: 360, contentType: 'video/mp4' };
  const existingNode = { kind: 'item', libraryItemId: id(14), assetId: id(24), mediaType: 'image', name: '旧图.jpg', size: 480, contentType: 'image/jpeg' };
  const folderNode = folder(15, 2);
  const nodes = [folderNode, imageNode, audioNode, videoNode, existingNode];

  const localEntries = new Map([
    [imageNode.assetId, { assetId: imageNode.assetId, objectUrl: 'blob:img-local', mediaType: 'image', contentType: 'image/png', size: 120 }],
    [audioNode.assetId, { assetId: audioNode.assetId, objectUrl: 'blob:aud-local', mediaType: 'audio', contentType: 'audio/mpeg', size: 240 }],
    [videoNode.assetId, { assetId: videoNode.assetId, objectUrl: 'blob:vid-local', mediaType: 'video', contentType: 'video/mp4', size: 360 }],
  ]);

  // Just-uploaded image & audio are skipped from assets/resolve; video still reads remote poster metadata on entry.
  assert.deepEqual(filterRemotePreviewAssetIds(nodes, localEntries), [videoNode.assetId, existingNode.assetId]);

  // Empty local map (after page refresh) resolves all items from COS.
  assert.deepEqual(
    filterRemotePreviewAssetIds(nodes, new Map()),
    [imageNode.assetId, audioNode.assetId, videoNode.assetId, existingNode.assetId],
  );

  // Merge previews for image, audio, and video (before and after Worker B poster/HLS convergence).
  const imgPreview = mergeLocalUploadedPreview(localEntries.get(imageNode.assetId), undefined);
  const audPreview = mergeLocalUploadedPreview(localEntries.get(audioNode.assetId), undefined);
  const vidBeforePoster = mergeLocalUploadedPreview(localEntries.get(videoNode.assetId), {
    assetId: videoNode.assetId, available: true, originalUrl: 'https://cos.invalid/vid.mp4', posterUrl: null, hlsUrl: null,
  });
  const vidAfterPoster = mergeLocalUploadedPreview(localEntries.get(videoNode.assetId), {
    assetId: videoNode.assetId, available: true, originalUrl: 'https://cos.invalid/vid.mp4',
    posterUrl: 'https://cos.invalid/poster.jpg', hlsUrl: 'https://cos.invalid/index.m3u8', width: 1280, height: 720, durationSeconds: 9,
  });

  assert.equal(imgPreview.available, true);
  assert.equal(imgPreview.thumbnailUrl, 'blob:img-local');
  assert.equal(imgPreview.originalUrl, 'blob:img-local');
  assert.equal(audPreview.available, true);
  assert.equal(audPreview.originalUrl, 'blob:aud-local');
  assert.equal(vidBeforePoster.available, true);
  assert.equal(vidBeforePoster.localVideoUrl, 'blob:vid-local');
  assert.equal(vidBeforePoster.originalUrl, 'blob:vid-local');
  assert.equal(vidBeforePoster.posterUrl, null);
  assert.equal(vidAfterPoster.posterUrl, 'https://cos.invalid/poster.jpg');
  assert.equal(vidAfterPoster.hlsUrl, 'https://cos.invalid/index.m3u8');
  assert.equal(vidAfterPoster.originalUrl, 'blob:vid-local');
  assert.equal(vidAfterPoster.previewVideoUrl, 'blob:vid-local');
  assert.equal(vidAfterPoster.width, 1280);

  // Verify AssetCard renders local <img>, local <video preload="metadata"> before poster, <img> once poster converges, and COS after refresh.
  const cardHooks = componentHooks();
  const icon = () => null;
  const AssetCard = await readComponent('../src/components/assets/AssetsCards.jsx', 'AssetCard', ['const MEDIA_ICONS'], {
    ...cardHooks, element, AudioLines: icon, File: icon, FileImage: icon, Film: icon, Folder: icon, TriangleAlert: icon,
    Checkbox: Symbol('Checkbox'), TextButton: Symbol('TextButton'), AssetsAudioCard: Symbol('AssetsAudioCard'),
    placeholderImageLabel, ImageFormatPlaceholder: Symbol('placeholder'), ASSET_MEDIA_TYPE_LABELS, assetCardPreviewUrl, assetSourceLabel, formatAssetTime,
  });
  const renderCard = (node, preview) => {
    cardHooks.start();
    const card = AssetCard({
      item: { ...node, displayName: node.name },
      preview,
      imageFallbackUrl: preview?.originalUrl,
      resolving: true,
      showCompletedTime: false,
      onClick: () => {},
    });
    const thumb = elementOf(card, entry => entry.type?.name === 'AssetThumbnail');
    return { card, thumb, renderedThumb: thumb ? thumb.type(thumb.props) : null };
  };

  assert.equal(renderCard(imageNode, imgPreview).renderedThumb.type, 'img');
  assert.equal(renderCard(imageNode, imgPreview).renderedThumb.props.src, 'blob:img-local');

  const localVideoThumb = renderCard(videoNode, vidBeforePoster).renderedThumb;
  assert.equal(localVideoThumb.type, 'video');
  assert.equal(localVideoThumb.props.src, 'blob:vid-local');
  assert.equal(localVideoThumb.props.muted, true);
  assert.equal(localVideoThumb.props.playsInline, true);
  assert.equal(localVideoThumb.props.preload, 'metadata');

  const convergedVideoThumb = renderCard(videoNode, vidAfterPoster).renderedThumb;
  assert.equal(convergedVideoThumb.type, 'img');
  assert.equal(convergedVideoThumb.props.src, 'https://cos.invalid/poster.jpg');

  // After refresh (no local entry): image renders COS originalUrl fallback; video without poster shows icon (no remote <video> auto-fetch).
  const refreshedImagePreview = mergeLocalUploadedPreview(undefined, {
    assetId: imageNode.assetId, available: true, originalUrl: 'https://cos.invalid/source.png',
  });
  assert.equal(renderCard(imageNode, refreshedImagePreview).renderedThumb.props.src, 'https://cos.invalid/source.png');
  const refreshedVideoNoPoster = mergeLocalUploadedPreview(undefined, {
    assetId: videoNode.assetId, available: true, originalUrl: 'https://cos.invalid/vid.mp4', posterUrl: null,
  });
  assert.notEqual(renderCard(videoNode, refreshedVideoNoPoster).renderedThumb.type, 'video');
});

test('reconcileMergedPreviews 在无关上传和重复 posterUrl=null 读取中保持对象引用稳定，封面到达后更新引用', async () => {
  const imgId = id(31);
  const vidId = id(32);
  const siblingId = id(33);
  const local1 = new Map([
    [imgId, { assetId: imgId, objectUrl: 'blob:img-stable', mediaType: 'image', contentType: 'image/png', size: 10 }],
    [vidId, { assetId: vidId, objectUrl: 'blob:vid-stable', mediaType: 'video', contentType: 'video/mp4', size: 20 }],
  ]);
  const remoteRead1 = new Map([
    [vidId, {
      assetId: vidId, available: true, originalUrl: 'https://cos.invalid/vid.mp4?sig=1',
      downloadUrl: 'https://cos.invalid/dl.mp4?sig=1', posterUrl: null, hlsUrl: null, expiresIn: 300,
    }],
  ]);
  const merged1 = reconcileMergedPreviews(null, remoteRead1, local1);

  // A later read re-signs COS URLs while posterUrl is still null -> exact same object references.
  const remoteRead2 = new Map([
    [vidId, {
      assetId: vidId, available: true, originalUrl: 'https://cos.invalid/vid.mp4?sig=2',
      downloadUrl: 'https://cos.invalid/dl.mp4?sig=2', posterUrl: null, hlsUrl: null, expiresIn: 300,
    }],
  ]);
  const merged2 = reconcileMergedPreviews(merged1, remoteRead2, local1);
  assert.strictEqual(merged2.get(vidId), merged1.get(vidId));
  assert.strictEqual(merged2.get(imgId), merged1.get(imgId));

  // Unrelated sibling upload added to localEntries -> existing entries keep exact references.
  const local2 = new Map([
    ...local1,
    [siblingId, { assetId: siblingId, objectUrl: 'blob:sib', mediaType: 'image', contentType: 'image/png', size: 30 }],
  ]);
  const merged3 = reconcileMergedPreviews(merged2, remoteRead2, local2);
  assert.strictEqual(merged3.get(vidId), merged1.get(vidId));
  assert.strictEqual(merged3.get(imgId), merged1.get(imgId));
  assert.equal(merged3.get(siblingId).originalUrl, 'blob:sib');

  // Verify AssetCard does NOT reset thumbnailFailed across repeated posterUrl=null reads, and DOES recover once posterUrl arrives.
  const cardHooks = componentHooks();
  const icon = () => null;
  const AssetCard = await readComponent('../src/components/assets/AssetsCards.jsx', 'AssetCard', ['const MEDIA_ICONS'], {
    ...cardHooks, element, AudioLines: icon, File: icon, FileImage: icon, Film: icon, Folder: icon, TriangleAlert: icon,
    Checkbox: Symbol('Checkbox'), TextButton: Symbol('TextButton'), AssetsAudioCard: Symbol('AssetsAudioCard'),
    placeholderImageLabel, ImageFormatPlaceholder: Symbol('placeholder'), ASSET_MEDIA_TYPE_LABELS, assetCardPreviewUrl, assetSourceLabel, formatAssetTime,
  });
  const vidNode = { kind: 'item', libraryItemId: id(34), assetId: vidId, mediaType: 'video', displayName: '视频.mp4' };
  const renderVidCard = preview => {
    cardHooks.start();
    const card = AssetCard({ item: vidNode, preview, onRetryPreview: () => {}, onClick: () => {} });
    const thumb = elementOf(card, entry => entry.type?.name === 'AssetThumbnail');
    const retry = elementOf(card, entry => entry.type?.name === 'ThumbnailRetry');
    return { thumb, retry };
  };
  renderVidCard(merged1.get(vidId)).thumb.props.onError();
  assert.ok(renderVidCard(merged2.get(vidId)).retry);
  assert.equal(renderVidCard(merged2.get(vidId)).thumb.props.videoSrc, null);

  // Worker B produces posterUrl -> new reference resets failed state and switches to poster <img>.
  const remoteRead3 = new Map([
    [vidId, {
      assetId: vidId, available: true, originalUrl: 'https://cos.invalid/vid.mp4?sig=3',
      posterUrl: 'https://cos.invalid/poster.jpg', hlsUrl: 'https://cos.invalid/index.m3u8', width: 1280, height: 720, durationSeconds: 9,
    }],
  ]);
  const merged4 = reconcileMergedPreviews(merged3, remoteRead3, local2);
  assert.notStrictEqual(merged4.get(vidId), merged1.get(vidId));
  assert.equal(renderVidCard(merged4.get(vidId)).retry, undefined);
  assert.equal(renderVidCard(merged4.get(vidId)).thumb.props.src, 'https://cos.invalid/poster.jpg');
});

test('AssetHistoryDetail 持有 localPreview 时跳过 assets/resolve 直接预览，重试会驱逐本地预览并回退 COS 源', async () => {
  const detailHooks = componentHooks();
  const resolveInputs = [];
  const evicted = [];
  const Player = Symbol('AssetLibraryPlayer');
  const EmptyState = Symbol('EmptyAssetState');
  const TextButton = Symbol('TextButton');
  const Button = Symbol('Button');
  const ConfirmDialog = Symbol('ConfirmDialog');
  const ListLoading = Symbol('ListLoading');
  const icon = () => null;
  let remoteMap = new Map();
  const AssetHistoryDetail = await readComponent('../src/components/assets/AssetHistoryDetail.jsx', 'AssetHistoryDetail', ['function DetailPreview'], {
    ...detailHooks,
    useMemo: fn => fn(),
    element,
    fragment: Symbol('Fragment'),
    Box: icon, Download: icon, FolderPlus: icon, ShieldCheck: icon, Trash2: icon,
    ConfirmDialog, ListLoading, Button, TextButton, AssetLibraryPlayer: Player, EmptyAssetState: EmptyState,
    placeholderImageLabel, ImageFormatPlaceholder: Symbol('placeholder'), ASSET_MEDIA_TYPE_LABELS, assetSourceLabel, formatAssetBytes, formatAssetTime,
    useAssetPreviews(assetIds) {
      resolveInputs.push(assetIds);
      return { previews: remoteMap, error: null, loading: false, refresh: () => {}, revision: resolveInputs.length };
    },
  });

  const renderDetail = (itemProps, localPreview, onEvictLocalPreview) => {
    detailHooks.start();
    const tree = AssetHistoryDetail({
      item: { ...itemProps, displayName: itemProps.name, available: true },
      localPreview,
      onEvictLocalPreview,
      onClose: () => {},
      onDownload: () => {},
      downloading: false,
    });
    const detailPreview = elementOf(tree, entry => entry.type?.name === 'DetailPreview');
    return { tree, detailPreview, body: detailPreview.type(detailPreview.props) };
  };

  // Image local preview: zero assetIds sent to useAssetPreviews, renders <img src="blob:..."> immediately.
  const imgItem = { assetId: id(51), mediaType: 'image', name: '局部图.png', size: 99 };
  const imgLocal = { assetId: imgItem.assetId, available: true, originalUrl: 'blob:detail-img', thumbnailUrl: 'blob:detail-img' };
  const renderedImg = renderDetail(imgItem, imgLocal);
  assert.deepEqual(resolveInputs.at(-1), []);
  assert.equal(renderedImg.body.type, 'img');
  assert.equal(renderedImg.body.props.src, 'blob:detail-img');

  // Audio local preview: plays local ObjectURL without calling assets/resolve.
  const audItem = { assetId: id(52), mediaType: 'audio', name: '音频.mp3', size: 123 };
  const audLocal = { assetId: audItem.assetId, available: true, originalUrl: 'blob:detail-aud' };
  const renderedAud = renderDetail(audItem, audLocal);
  assert.deepEqual(resolveInputs.at(-1), []);
  assert.equal(renderedAud.body.type, Player);
  assert.equal(renderedAud.body.props.type, 'audio');
  assert.equal(renderedAud.body.props.src, 'blob:detail-aud');

  // Video local preview: plays local ObjectURL with converged poster without downloading video from COS.
  const vidItem = { assetId: id(53), mediaType: 'video', name: '视频.mp4', size: 456 };
  const vidLocal = {
    assetId: vidItem.assetId, available: true, originalUrl: 'blob:detail-vid', previewVideoUrl: 'blob:detail-vid',
    localVideoUrl: 'blob:detail-vid', posterUrl: 'https://cos.invalid/poster.jpg',
  };
  const renderedVid = renderDetail(vidItem, vidLocal, () => evicted.push(vidItem.assetId));
  assert.deepEqual(resolveInputs.at(-1), []);
  assert.equal(renderedVid.body.type, Player);
  assert.equal(renderedVid.body.props.type, 'video');
  assert.equal(renderedVid.body.props.src, 'blob:detail-vid');
  assert.equal(renderedVid.body.props.poster, 'https://cos.invalid/poster.jpg');

  // Explicit retry from a failed local preview evicts the broken local entry and falls back to COS resolution.
  remoteMap = new Map([[vidItem.assetId, { assetId: vidItem.assetId, available: true, originalUrl: 'https://cos.invalid/vid.mp4' }]]);
  renderedVid.detailPreview.props.onRetry();
  assert.deepEqual(evicted, [vidItem.assetId]);
  const retriedVid = renderDetail(vidItem, undefined);
  assert.deepEqual(resolveInputs.at(-1), [vidItem.assetId]);
  assert.equal(retriedVid.body.props.src, 'https://cos.invalid/vid.mp4');

  // Refresh scenario (no localPreview): immediately resolves COS source via assets/resolve.
  remoteMap = new Map([[imgItem.assetId, { assetId: imgItem.assetId, available: true, originalUrl: 'https://cos.invalid/source.png' }]]);
  const refreshedImg = renderDetail(imgItem, undefined);
  assert.deepEqual(resolveInputs.at(-1), [imgItem.assetId]);
  assert.equal(refreshedImg.body.type, 'img');
  assert.equal(refreshedImg.body.props.src, 'https://cos.invalid/source.png');
});

test('useLocalUploadedPreviews Hook 在卸载、同代 effect 重建、maxEntries 变更和切号时清理全部 ObjectURL 且不暴露失效 URL', async t => {
  const originalCreate = URL.createObjectURL;
  const originalRevoke = URL.revokeObjectURL;
  const revoked = [];
  let seq = 0;
  URL.createObjectURL = () => `blob:hook-${++seq}`;
  URL.revokeObjectURL = url => revoked.push(url);
  t.after(() => {
    URL.createObjectURL = originalCreate;
    URL.revokeObjectURL = originalRevoke;
    request.clearAuthSession();
  });

  const slots = [];
  let cursor = 0;
  const effects = new Map();
  const depsChanged = (prev, next) => !prev || !next || prev.length !== next.length || next.some((v, i) => !Object.is(v, prev[i]));
  const hookBindings = {
    useState(initial) {
      const i = cursor++;
      if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial;
      return [slots[i], value => { slots[i] = typeof value === 'function' ? value(slots[i]) : value; }];
    },
    useRef(initial) {
      const i = cursor++;
      if (!(i in slots)) slots[i] = { current: initial };
      return slots[i];
    },
    useCallback(fn) { return fn; },
    useEffect(fn, deps) {
      const i = cursor++;
      if (depsChanged(slots[i], deps)) {
        effects.get(i)?.cleanup?.();
        slots[i] = deps;
        effects.set(i, { fn, cleanup: fn() });
      }
    },
    useAssetSessionGeneration: () => request.getAuthSessionGeneration(),
    getAuthSessionGeneration: request.getAuthSessionGeneration,
  };
  const useLocalUploadedPreviews = await readComponent(
    '../src/components/assets/useLocalUploadedPreviews.js',
    'useLocalUploadedPreviews',
    ['const DEFAULT_MAX_ENTRIES'],
    { ...hookBindings, mediaContentType, isPlaceholderImageFormat },
  );
  const renderHook = options => { cursor = 0; return useLocalUploadedPreviews(options); };
  const remountEffects = () => {
    for (const [i, effect] of effects) {
      effect.cleanup?.();
      effects.set(i, { fn: effect.fn, cleanup: effect.fn() });
    }
  };
  const unmountHook = () => {
    for (const effect of effects.values()) effect.cleanup?.();
    effects.clear();
  };

  request.setAuthSession({ userId: id(111), sessionId: id(112) });
  const first = renderHook({ maxEntries: 5 });
  assert.equal(first.entries.size, 0);
  first.register(id(81), new File(['img'], 'a.png', { type: 'image/png' }), { mediaType: 'image' });
  const afterRegister = renderHook({ maxEntries: 5 });
  assert.equal(afterRegister.entries.get(id(81))?.objectUrl, 'blob:hook-1');

  // Effect cleanup + remount under the SAME sessionGeneration must revoke blob:hook-1, expose empty entries, and keep evict synced.
  remountEffects();
  assert.deepEqual(revoked, ['blob:hook-1']);
  const afterEffectRemount = renderHook({ maxEntries: 5 });
  assert.equal(afterEffectRemount.entries.size, 0);
  assert.equal(afterEffectRemount.evict(id(81)), false);

  // Re-registering and then changing maxEntries revokes the old URL and never exposes revoked entries.
  afterEffectRemount.register(id(82), new File(['img2'], 'b.png', { type: 'image/png' }), { mediaType: 'image' });
  assert.equal(renderHook({ maxEntries: 5 }).entries.get(id(82))?.objectUrl, 'blob:hook-2');
  const afterMaxChange = renderHook({ maxEntries: 2 });
  assert.deepEqual(revoked, ['blob:hook-1', 'blob:hook-2']);
  assert.equal(afterMaxChange.entries.size, 0);

  // Auth session change immediately revokes old URL and exposes empty entries on next render.
  afterMaxChange.register(id(83), new File(['aud'], 'c.mp3', { type: 'audio/mpeg' }), { mediaType: 'audio' });
  assert.equal(renderHook({ maxEntries: 2 }).entries.get(id(83))?.objectUrl, 'blob:hook-3');
  request.setAuthSession({ userId: id(113), sessionId: id(114) });
  assert.deepEqual(revoked, ['blob:hook-1', 'blob:hook-2', 'blob:hook-3']);
  const afterSwitch = renderHook({ maxEntries: 2 });
  assert.equal(afterSwitch.entries.size, 0);

  // New session registers a fresh URL, then component unmount revokes it.
  afterSwitch.register(id(84), new File(['vid'], 'd.mp4', { type: 'video/mp4' }), { mediaType: 'video' });
  assert.equal(renderHook({ maxEntries: 2 }).entries.get(id(84))?.objectUrl, 'blob:hook-4');
  unmountHook();
  assert.deepEqual(revoked, ['blob:hook-1', 'blob:hook-2', 'blob:hook-3', 'blob:hook-4']);
});

test('HEIC / HEIF 保持可选且不加载原图或展示重试，BMP 直显、GIF / TIFF 优先缩略图', async () => {
  for (const ext of ['heic', 'heif', 'bmp', 'gif', 'tiff']) {
    const row = { ...item(1), name: '图片.' + ext, contentType: 'image/' + ext };
    const preview = { available: true, originalUrl: 'https://cos.invalid/raw' };
    if (['gif', 'tiff'].includes(ext)) preview.thumbnailUrl = 'https://cos.invalid/thumb';
    const fixture = await pickerMediaFixture('library', row, preview);
    const { props, element } = fixture.render();
    assert.equal(props.disabled, false);
    const thumb = elementOf(element, entry => entry.type?.name === 'AssetThumbnail');
    const rendered = thumb.type(thumb.props);
    if (ext === 'heic' || ext === 'heif') {
      assert.equal(rendered.props.label, ext.toUpperCase());
      assert.equal(rendered.props.src, undefined);
      assert.ok(!elementOf(element, entry => entry.type?.name === 'ThumbnailRetry'));
    } else {
      assert.equal(rendered.props.src, preview.thumbnailUrl ?? preview.originalUrl);
    }
  }
});

test('个人库策略失败仍能浏览，重试成功后按下发扩展名开放上传', async t => {
  const server = await createTestViteServer({ server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom' });
  t.after(() => server.close());
  const { default: Panel } = await server.ssrLoadModule('/src/components/assets/PersonalLibraryPanel.jsx');
  const dom = mountMedia(t);
  const policy = { maxBytes: 32, items: [{ contentType: 'image/jpeg', extensions: ['.jpeg'] }] };
  mockFetch([failure(503, 'ASSET_UNAVAILABLE'), page([]), policy]);
  await dom.render(createElement(Panel, { active: true, revision: 0 }));
  const upload = () => dom.all('button').find(button => button.textContent === '上传文件');
  assert.notEqual(upload().getAttribute('disabled'), null);
  await dom.fire(dom.all('button').find(button => button.textContent === '重试'), 'click');
  assert.equal(dom.all('input').find(input => input.type === 'file').getAttribute('accept'), '.jpeg');
  assert.equal(upload().getAttribute('disabled'), null);
});

test('历史与个人库按原件格式置灰，重签数据优先于历史行和改名后的文件名', async () => {
  const row = { ...item(81), historyId: id(82), displayName: '已改名.jpg', size: 88, contentType: 'image/webp', available: true };
  const preview = { available: true, originalUrl: '/asset/original', thumbnailUrl: '/thumb.jpg' };
  const history = toAssetPickerMedia(row, preview, 'history');
  assert.deepEqual([history.contentType, history.size], ['image/webp', 88]);
  const allowed = { image: ['image/jpeg', 'image/heic'], video: [], audio: [] };
  const blocked = (await pickerMediaFixture('history', row, preview, null, allowed)).render();
  assert.equal(blocked.props.disabled, true);
  assert.equal(blocked.props.disabledReason, '当前模型不支持 WebP');
  assert.equal(blocked.props.item.displayName, row.displayName);
  const resolved = { available: true, originalUrl: '/asset/original', contentType: 'image/heic', size: 104 };
  const asset = toAssetPickerMedia(row, resolved, 'library');
  assert.deepEqual([asset.contentType, asset.size], ['image/heic', 104]);
  const supported = (await pickerMediaFixture('library', { ...row, path: [LIBRARY_ROOT] }, resolved, null, allowed)).render();
  assert.equal(supported.props.disabled, false);
  const thumb = elementOf(supported.element, node => node.type?.name === 'AssetThumbnail');
  assert.equal(thumb.type(thumb.props).props.label, 'HEIC');
  assert.equal(thumb.type(thumb.props).props.src, undefined);
  assert.equal(elementOf(supported.element, node => node.type?.name === 'ThumbnailRetry'), undefined);
  const custom = (await pickerMediaFixture('history', row, preview, null, undefined)).render();
  assert.equal(custom.props.disabled, false);
});
