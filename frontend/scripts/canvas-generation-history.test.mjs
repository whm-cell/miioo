import test from 'node:test';
import assert from 'node:assert/strict';
import { toCanvasAsset } from '../src/components/canvas/CanvasAssets.js';
import { getResponseErrorCode } from '../src/api/error.js';
import { getCanvasViewportCenterNodePosition } from '../src/components/canvas/CanvasImportLayout.js';
import {
  canvasGenerationFilename,
  canvasGenerationRecordKey,
  filterCanvasGenerationSources,
  getCanvasGenerationImportAsset,
  groupCanvasGenerationRecords,
  isCanvasGenerationRecordReady,
  mergeCanvasGenerationRecords,
  mergeValidatedCanvasGenerationDetail,
  mergeValidatedCanvasGenerationPages,
  normalizeCanvasGenerationRecord,
  shanghaiDayLabel,
} from '../src/utils/canvasGenerationHistoryAdapter.js';

test('画布接口错误码兼容 detail.code 与响应顶层 code', () => {
  assert.equal(getResponseErrorCode({ detail: { code: 'INVALID_CURSOR', message: '游标无效' } }), 'INVALID_CURSOR');
  assert.equal(getResponseErrorCode({ code: 'INVALID_CURSOR', message: '游标无效' }), 'INVALID_CURSOR');
  assert.equal(getResponseErrorCode({ code: 'TOP_LEVEL', detail: { code: 'DETAIL_CODE' } }), 'DETAIL_CODE');
  assert.equal(getResponseErrorCode({ detail: [{ msg: '参数错误' }] }), '');
});

test('视口中心空白直接落点，冲突时搜索相邻空位', () => {
  assert.deepEqual(getCanvasViewportCenterNodePosition([], { x: 500, y: 400 }, { width: 240, height: 264 }), { x: 380, y: 268 });
  const nodes = [{ id: 'occupied', type: 'image', position: { x: 380, y: 268 }, width: 240, height: 264, data: { asset: null } }];
  const position = getCanvasViewportCenterNodePosition(nodes, { x: 500, y: 400 }, { width: 240, height: 264 });
  assert.notDeepEqual(position, { x: 380, y: 268 });
  assert.ok(position.x >= 652 || position.x + 240 <= 348 || position.y >= 564 || position.y + 264 <= 236);
});

function history(historyId, assetId, completedAt, originalUrl) {
  return { historyId, assetId, mediaType: 'image', completedAt, available: true, preview: { originalUrl } };
}

test('历史仅接受 Mio v1，旧 asset、raw 和已归一化对象均不能绕过校验', () => {
  const item = history('h', 'a', '2026-11-16T10:00:00+08:00', '/a.png');
  const legacy = { id: 'old', type: 'image', asset_id: 'wrong', asset: { availability: 'ready', original_url: '/old' } };
  const first = normalizeCanvasGenerationRecord(item);
  for (const invalid of [
    null, undefined, {}, legacy, { raw: item }, first, { ...item, assetId: undefined }, { ...item, historyId: ' ' },
    { ...item, available: 'true' }, { ...item, mediaType: 'file' }, { ...item, preview: null },
    { ...item, preview: { originalUrl: ' ' } }, { ...item, ...legacy, mediaType: null, raw: item },
    { ...item, ...legacy, available: undefined }, { ...item, ...legacy, assetId: '' },
  ]) {
    assert.throws(() => normalizeCanvasGenerationRecord(invalid), /生成历史响应无效/);
    assert.throws(() => mergeCanvasGenerationRecords([first.raw], [invalid]), /生成历史响应无效/);
  }
  const mixed = Object.freeze({ ...legacy, ...item, sourceSnapshot: { modelRef: 'model' } });
  const record = normalizeCanvasGenerationRecord(mixed);
  assert.strictEqual(record.raw, mixed);
  assert.equal(record.historyId, 'h');
  assert.equal(record.assetId, 'a');
  assert.equal(record.asset.preview_url, '/a.png');
  assert.equal(record.asset.original_url, '/a.png');
  assert.equal(canvasGenerationFilename(record), '图片-a.png');
  assert.equal(record.completedAt, '2026-11-16T02:00:00.000Z');
  assert.equal(isCanvasGenerationRecordReady(record), true);
});

test('导入仅接受可用的历史媒体，旧 ready 或类型别名不能恢复不可用的素材', () => {
  for (const mediaType of ['image', 'video', 'audio']) {
    const { asset } = normalizeCanvasGenerationRecord({ ...history('h', 'a', null, '/original'), mediaType });
    assert.equal(asset.asset_type, mediaType);
    assert.equal(asset.media_type, mediaType);
    assert.strictEqual(getCanvasGenerationImportAsset(asset), asset);
    for (const availability of [undefined, 'missing', 'forbidden', 'trashed', 'unavailable']) {
      assert.equal(getCanvasGenerationImportAsset({ ...asset, availability, ready: true }), null);
    }
  }
  assert.equal(getCanvasGenerationImportAsset({ asset_type: 'document', availability: 'ready' }), null);
  assert.equal(getCanvasGenerationImportAsset({ type: 'image', availability: 'ready' }), null);
  assert.equal(getCanvasGenerationImportAsset({ media_type: 'audio', ready: true }), null);
});

test('历史来源仅在当前画布和同项目画布间筛选，排除其他项目', () => {
  const canvases = [
    { id: 'current', project_id: 'project-a', status: 'active' },
    { id: 'same-project', project_id: 'project-a', status: 'active' },
    { id: 'other-project', project_id: 'project-b', status: 'active' },
    { id: 'archived', project_id: 'project-a', status: 'archived' },
  ];
  assert.deepEqual(filterCanvasGenerationSources(canvases, 'current', '').map((item) => item.id), ['current']);
  assert.deepEqual(filterCanvasGenerationSources(canvases, 'current', 'project-a').map((item) => item.id), ['current', 'same-project']);
});

test('分页按历史编号去重，同一资产的不同历史事件仍然保留', () => {
  const first = mergeCanvasGenerationRecords([
    history('h-old', 'asset-old', '2026-11-15T08:00:00Z', '/old'),
    history('h-unknown', 'asset-unknown', null, '/unknown'),
  ]);
  const merged = mergeCanvasGenerationRecords(first.map(record => record.raw), [
    history('h-new', 'asset-new', '2026-11-16T08:00:00Z', '/new'),
    history('h-old', 'asset-old', '2026-11-15T08:00:00Z', '/old-refreshed'),
    history('h-same-asset', 'asset-old', '2026-11-14T08:00:00Z', '/another-event'),
  ]);
  assert.equal(merged.length, 4);
  assert.equal(canvasGenerationRecordKey(merged[0]), 'history:h-new');
  assert.equal(merged[1].asset.url, '/old-refreshed');
  assert.ok(merged.some(record => record.historyId === 'h-same-asset' && record.assetId === 'asset-old'));
  assert.equal(merged.at(-1).historyId, 'h-unknown');
});

test('翻页不延长旧签名，重签和重叠条目才采用新到期时间', t => {
  const clock = t.mock.method(Date, 'now', () => 0);
  const old = { ...history('h', 'a', null, '/old'), preview: { originalUrl: '/old', expiresIn: 600 } };
  const first = mergeCanvasGenerationRecords([old]);
  assert.equal(first[0].asset.expiresAt, 600000);
  clock.mock.mockImplementation(() => 601000);
  const next = mergeCanvasGenerationRecords([{ ...old, historyId: 'h2' }]);
  const rows = mergeValidatedCanvasGenerationPages(first, next);
  const expired = rows.find(row => row.historyId === 'h');
  assert.strictEqual(expired, first[0]);
  assert.equal(expired.asset.expiresAt, 600000);
  assert.equal(rows.find(row => row.historyId === 'h2').asset.expiresAt, 1201000);
  const fresh = mergeValidatedCanvasGenerationDetail(expired, {
    assetId: 'a', available: true, originalUrl: '/fresh', contentType: 'image/png', expiresIn: 600,
  });
  const merged = mergeValidatedCanvasGenerationPages(rows, [fresh]);
  assert.equal(merged.length, 2);
  assert.equal(merged.find(row => row.historyId === 'h').asset.expiresAt, 1201000);
  assert.throws(() => mergeCanvasGenerationRecords(null), /分页无效/);
});

test('历史按 Asia/Shanghai 自然日分组，未知成功时间不借用创建时间', () => {
  const records = mergeCanvasGenerationRecords([
    history('h-shanghai-next-day', 'asset-17', '2026-11-16T16:30:00Z', '/17'),
    history('h-shanghai-day', 'asset-16', '2026-11-16T15:59:00Z', '/16'),
    { ...history('h-unknown', 'asset-unknown', null, '/unknown'), createdAt: '2026-11-17T01:00:00Z' },
  ]);
  const groups = groupCanvasGenerationRecords(records, new Date('2026-11-18T12:00:00+08:00'));
  assert.deepEqual(groups.map(([label]) => label), ['昨天', '2026年11月16日', '未知时间']);
  assert.equal(groups.at(-1)[1][0].asset.createdAt, null);
  assert.equal(shanghaiDayLabel('2026-11-17T16:30:00Z', new Date('2026-11-19T00:00:00+08:00')), '昨天');
  const missing = { ...history('h', 'a', undefined, '/file'), createdAt: '2026-11-17T03:00:00Z' };
  delete missing.completedAt;
  assert.equal(normalizeCanvasGenerationRecord(missing).completedAt, null);
});

test('重签只接受匹配的 v1 资产原件，不回退到旧详情或仅有缩略图的地址', () => {
  const record = normalizeCanvasGenerationRecord(history('h', 'asset-1', null, '/history.png'));
  const detail = { assetId: 'asset-1', available: true, contentType: 'image/png', originalUrl: '/fresh.png' };
  const legacy = { id: 'asset-1', asset_id: 'asset-1', asset_type: 'image', availability: 'ready', original_url: '/old.png' };
  for (const invalid of [
    undefined, legacy, { ...detail, assetId: 'other' }, { ...detail, contentType: 'video/mp4' },
    { ...detail, available: false }, { ...detail, originalUrl: ' ', thumbnailUrl: '/thumb' },
  ]) assert.equal(mergeValidatedCanvasGenerationDetail(record, invalid), null);
  const merged = mergeValidatedCanvasGenerationDetail(record, detail);
  assert.equal(merged.asset.original_url, '/fresh.png');
  assert.equal(merged.ready, true);
  assert.deepEqual(merged.raw, { ...record.raw, preview: detail });
  assert.equal(record.raw.preview.originalUrl, '/history.png');
});

test('重复历史变为不可用时移除过期媒体，不影响相同原件的另一条历史', () => {
  const row = history('h-a', 'asset', null, '/a');
  const rows = mergeCanvasGenerationRecords([row, { ...row, historyId: 'h-b' }], [
    { ...row, available: false, preview: null },
  ]);
  const removed = rows.find(record => record.historyId === 'h-a');
  assert.equal(removed.availability, 'unavailable');
  assert.equal(removed.asset.url, undefined);
  assert.equal(removed.asset.preview_url, undefined);
  assert.equal(isCanvasGenerationRecordReady(removed), false);
  assert.equal(rows.find(record => record.historyId === 'h-b').asset.original_url, '/a');
});

test('Mio 画布列表按顶层输出恢复三种媒体，翻页保留快照和已重签的链接', () => {
  const item = {
    historyId: 'h', assetId: 'a', mediaType: 'video', available: true, displayName: '山谷',
    displayPrompt: '日出', completedAt: '2026-12-16T05:00:00Z', sourceSnapshot: { modelRef: 'saved' },
    preview: { originalUrl: '/raw', previewVideoUrl: '/stream', posterUrl: '/poster', durationSeconds: 0 },
  };
  const video = normalizeCanvasGenerationRecord(item);
  assert.strictEqual(video.raw, item);
  assert.equal(Object.hasOwn(video.raw, 'asset'), false);
  assert.equal(video.type, 'video');
  assert.equal(video.asset.name, '山谷');
  assert.equal(canvasGenerationFilename(video), '山谷.mp4');
  assert.equal(video.asset.prompt, '日出');
  assert.equal(video.asset.preview_url, '/stream');
  assert.equal(video.asset.poster_url, '/poster');
  assert.equal(video.asset.original_url, '/raw');
  assert.equal(video.asset.durationSeconds, 0);
  assert.equal(getCanvasGenerationImportAsset(video.asset).id, 'a');
  const fresh = { assetId: 'a', available: true, contentType: 'video/mp4', originalUrl: '/new' };
  for (const changes of [{ assetId: 'b' }, { available: false }, { contentType: 'image/png' }]) {
    assert.equal(mergeValidatedCanvasGenerationDetail(video, { ...fresh, ...changes }), null);
  }
  const renewed = mergeValidatedCanvasGenerationDetail(video, fresh);
  assert.deepEqual(renewed.raw, { ...item, preview: fresh });
  assert.equal(Object.hasOwn(renewed.raw, 'asset'), false);
  const rows = mergeCanvasGenerationRecords([renewed.raw], [
    { ...item, historyId: 'i', assetId: 'b', mediaType: 'image', preview: { thumbnailUrl: '/t', originalUrl: '/i' } },
    { ...item, historyId: 's', assetId: 'c', mediaType: 'audio', transcript: '原文', completedAt: null,
      preview: { originalUrl: '/a' } },
  ]);
  assert.equal(rows.length, 3);
  for (const row of rows) {
    const imported = toCanvasAsset(getCanvasGenerationImportAsset(row.asset), row.type);
    assert.equal(imported.id, row.assetId);
    assert.equal(imported.url, row.raw.preview.originalUrl);
  }
  assert.equal(rows.find(x => x.type === 'image').asset.thumbnail_url, '/t');
  assert.equal(rows.find(x => x.type === 'video').asset.preview_url, '/new');
  assert.deepEqual(renewed.asset.sourceSnapshot, item.sourceSnapshot);
  assert.equal(renewed.asset.poster_url, undefined);
  assert.equal(canvasGenerationFilename(renewed), '山谷.mp4');
  assert.equal(rows[2].completedAt, null);
  assert.equal(rows[2].asset.prompt, '原文');
  assert.equal(rows[2].asset.original_url, '/a');
});

test('Mio 画布不可用历史保留位置，旧预览不可展示、导入或重新启用', () => {
  const row = { mediaType: 'image', historyId: 'history', assetId: 'asset', available: false,
    displayName: '敏感名称', preview: { originalUrl: '/old', thumbnailUrl: '/stale', downloadUrl: '/download' },
    asset: { availability: 'ready', name: '旧名称', preview_url: '/private' }, createdAt: '2026-10-01' };
  const record = normalizeCanvasGenerationRecord(row);
  assert.equal(record.type, 'image');
  assert.equal(record.completedAt, null);
  assert.equal(record.ready, false);
  assert.equal(record.availabilityLabel, '素材暂不可用');
  assert.equal(record.asset.name, undefined);
  assert.equal(record.asset.preview_url, undefined);
  assert.equal(record.asset.download_url, undefined);
  assert.equal(record.asset.thumbnail_url, undefined);
  assert.equal(record.asset.original_url, undefined);
  assert.equal(getCanvasGenerationImportAsset(record.asset), null);
  assert.equal(mergeValidatedCanvasGenerationDetail(record, { assetId: 'asset', available: true,
    contentType: 'image/png', originalUrl: '/new' }), null);
  assert.throws(() => normalizeCanvasGenerationRecord({ ...row, available: 'true' }));
  assert.throws(() => mergeCanvasGenerationRecords([{ ...row, raw: {}, mediaType: null }]));
});
