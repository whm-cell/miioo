import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { transformWithOxc } from 'vite';
import { deferred, mockFetch, request } from './lib/mio-contract-harness.mjs';
import { personalLibraryUploadMetadata, putPersonalLibraryUpload, resolveAssets } from '../src/api/AssetLibrary.js';
import {
  LIBRARY_ROOT, canCreateLibraryFolder, libraryDestinationStatus, locateLibraryItem, readLibraryPage, readLibrarySelectionHeight,
} from '../src/components/assets/PersonalLibraryBrowse.js';
import { libraryCopyReceipt, libraryMaterialBlockReason, personalLibraryDownloadSource, submitPersonalLibraryChange } from '../src/components/assets/PersonalLibraryActions.js';
import { createPersonalLibraryUploadQueue, recordLibraryUpload } from '../src/components/assets/PersonalLibraryUpload.js';
import {
  assetPickerMaterialReason, assetPickerShowsSeedance, assetPickerTypes, createAssetPickerConfirmation,
  matchesAssetPickerReference, refreshAssetPickerSelection, toAssetPickerMaterial, toAssetPickerMedia,
} from '../src/components/assets/AssetPickerData.js';
import { ASSET_MEDIA_TYPE_LABELS, assetCardPreviewUrl, assetSourceLabel, formatAssetPath, formatAssetTime } from '../src/components/assets/AssetLibraryUtils.js';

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
const signing = { assetId: id(31), uploadUrl: 'https://offline-cos.invalid/object', uploadHeaders: { 'x-cos-acl': 'private', 'x-test-signed': 'test' } };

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
  assert.equal(assetPickerShowsSeedance(assetPickerTypes('all'), { model: 'doubao-seedance-2.0' }), true);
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
    getAuthRequestSignal: request.getAuthRequestSignal, matchesAssetPickerReference, createAssetPickerConfirmation,
    getAuthSessionGeneration: request.getAuthSessionGeneration,
    SOURCES: [{ value: 'history', label: '生成历史' }, { value: 'library', label: '我的资产' }],
  });
  const props = {
    seedance: false, types: ['image'], accept: 'image',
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

async function pickerMediaFixture(source, row, preview, group) {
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
    ASSET_MEDIA_TYPE_LABELS, assetCardPreviewUrl, assetSourceLabel, formatAssetTime,
  });
  const selection = { selected: new Map(), isPreselected: () => false, isExcluded: () => false, accepts: () => true };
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
