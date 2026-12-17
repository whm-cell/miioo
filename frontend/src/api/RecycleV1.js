import { folderRefs } from '../utils/RecycleFolderCovers.js';
const root = '/v1/recycle-bin';
const pathName = path => Array.isArray(path) ? path.map(x => x?.name || (typeof x === 'string' ? x : '')).filter(Boolean).join('/') : '';

export function downloadSource(input) {
  if (['business_reference', 'item', 'generation_history'].includes(input.kind)) return input;
  if (input.resource_type === 'library_folder') return { kind: 'folder', folderId: input.resource_id };
  if (input.resource_type === 'library_item') return { kind: 'item', libraryItemId: input.resource_id };
  if (input.resource_type === 'generation_history') return { kind: 'generation_history', historyId: input.resource_id };
  throw new Error('下载缺少稳定来源身份');
}

// 回收历史只能使用该开放批次签发的内联预览。来源快照、同原件的个人库副本均不授权。
function recycledHistory(row, cursor) {
  const { assetId, mediaType, preview, available } = row;
  if (typeof available !== 'boolean' || (available && (!assetId || !preview?.originalUrl
    || !['image', 'audio', 'video'].includes(mediaType)))) throw new Error('回收历史预览无效');
  const media = available ? {
    id: assetId, original_url: preview.originalUrl,
    preview_url: mediaType === 'video' ? preview.previewVideoUrl || preview.originalUrl : preview.originalUrl,
    poster_url: preview.posterUrl, thumbnail_url: preview.thumbnailUrl, transcript: preview.transcript,
    expiresAt: Date.now() + preview.expiresIn * 1000,
  } : undefined;
  return { ...row, name: row.name || row.snapshot?.displayName, media, media_type: mediaType,
    original_path: '生成历史', completed_at: row.completedAt, pageCursor: cursor };
}

const assetIdOf = row => row.snapshot?.asset_id || row.snapshot?.assetId || row.assetId;
const typeOf = row => row.snapshot?.media_type || row.snapshot?.mediaType || row.mediaType;

async function resolveMissing(rows, request, signal, scope) {
  const generation = JSON.stringify(scope());
  const check = () => {
    signal?.throwIfAborted();
    if (generation !== JSON.stringify(scope())) throw new DOMException('账号已切换', 'AbortError');
  };
  const ids = [...new Set(rows.filter(row => row.kind === 'library_item' && row.available !== false && row.preview?.available !== false && row.snapshot?.preview?.available !== false && !recyclePreview(row)?.preview_url).map(assetIdOf).filter(Boolean))];
  const result = new Map();
  // 仅查询当前页本人原件元数据，回收批次编号和文件编号均不能代替原件编号。
  await Promise.all(Array.from({ length: Math.min(ids.length, 4) }, async () => {
    while (ids.length) {
      check();
      const id = ids.shift();
      try {
        const asset = await request('/v1/assets/' + encodeURIComponent(id), { signal });
        check();
        if (asset?.assetId !== id || asset.status !== 'ready') continue;
        const type = asset.contentType?.split('/')[0]?.toLowerCase();
        if (!['image', 'audio', 'video'].includes(type)) continue;
        const url = asset.playbackUrl || asset.downloadUrl;
        if (url) result.set(id, { id, type, content_type: asset.contentType, original_url: url, preview_url: url });
      } catch (err) {
        check();
        if (err.name === 'AbortError' || err.status === 401) throw err;
      }
    }
  }));
  check();
  return result;
}

function recyclePreview(row) {
  const snapshot = row.snapshot || {};
  const preview = row.preview || snapshot.preview || snapshot.media || {};
  if (row.kind === 'folder' || preview.available === false) return undefined;
  const type = typeOf(row);
  const original = preview.originalUrl || preview.original_url || row.originalUrl || snapshot.originalUrl;
  const thumb = preview.thumbnailUrl || preview.thumbnail_url || row.thumbnailUrl || snapshot.thumbnailUrl;
  const url = preview.playbackUrl || preview.previewUrl || preview.preview_url || row.previewUrl || snapshot.previewUrl;
  if (!original && !thumb && !url && !preview.previewVideoUrl && !preview.posterUrl) return undefined;
  return { ...preview, original_url: original, thumbnail_url: thumb || preview.posterUrl,
    preview_url: type === 'video' ? preview.previewVideoUrl || url || original : url || original || (type === 'audio' ? undefined : thumb) };
}

export function recycleApi(request, query, scope) {
  const pending = new Map();
  async function mutate(action, ids, { signal } = {}) {
    if (ids && (!ids.length || ids.length > 200 || new Set(ids).size !== ids.length)) throw new Error('请选择1至200个不同项目');
    const key = JSON.stringify([scope(), action, ids]);
    const requestId = pending.get(key) || crypto.randomUUID();
    pending.set(key, requestId);
    try {
      const body = ids ? { requestId, batchIds: ids } : { requestId };
      const data = await request(root + '/' + action, { method: 'POST', body, signal });
      if (action === 'restores') {
        if (data?.items?.length !== ids.length || !ids.every((id, i) => data.items[i].recycleBatchId === id)) throw new Error('恢复结果未确认，请刷新核对');
        pending.delete(key);
        return { items: data.items.map(x => ({ ...x, recycle_id: x.recycleBatchId, status: 'succeeded',
          actual_path: x.kind === 'history' ? '生成历史' : [pathName(x.actualPath) || '我的资产', x.actualName].filter(Boolean).join('/') })) };
      }
      if (!Number.isInteger(data?.purgedBatchCount) || data.purgedBatchCount < 0 || (ids && data.purgedBatchCount !== ids.length)) throw new Error('清理结果未确认，请刷新核对');
      pending.delete(key);
      return ids ? { items: ids.map(recycle_id => ({ recycle_id, status: 'succeeded' })) } : data;
    } catch (error) {
      if (error.status >= 400 && error.status < 500 && error.status !== 408) pending.delete(key);
      throw error;
    }
  }
  return {
    async list({ cursor, limit = 20, signal } = {}) {
      const generation = JSON.stringify(scope());
      const page = await request(root + query({ cursor, limit }), { signal });
      if (generation !== JSON.stringify(scope())) throw new DOMException('账号已切换', 'AbortError');
      const rows = page.items;
      const identity = scope();
      const owner = Array.isArray(identity) ? identity[0] : identity;
      const folders = new Map(rows.filter(x => x.kind === 'folder').map(row => [row, folderRefs(row, owner)]));
      const extra = [...folders.values()].flat().filter(x => x.assetId && !x.url).map(x => ({ kind: 'library_item', snapshot: { asset_id: x.assetId } }));
      const resolved = await resolveMissing([...rows, ...extra], request, signal, scope);
      return { next_cursor: page.nextCursor, items: rows.map(x => {
        const row = { ...x, id: x.recycleBatchId, root_type: x.kind,
          deleted_at: x.deletedAt, remaining_days: x.remainingDays, expires_at: x.expiresAt };
        if (x.kind === 'history') return recycledHistory(row, cursor);
        const images = folders.get(x)?.map(ref => {
          if (ref.url) return ref;
          const media = resolved.get(ref.assetId);
          if (!media || !['image', 'video'].includes(media.type)) return null;
          return { type: media.type, url: media.preview_url, posterUrl: media.thumbnail_url };
        }).filter(Boolean);
        const id = assetIdOf(x);
        const type = typeOf(x);
        const asset = resolved.get(id);
        const fallback = x.kind !== 'folder' && (!type || type === asset?.type) ? asset : undefined;
        const inline = recyclePreview(x);
        return { ...row, ...(images?.length ? { images } : {}),
          media: inline || fallback ? { ...inline, ...fallback, id: id || inline?.id } : undefined,
          media_type: x.kind === 'folder' ? 'folder' : type || fallback?.type,
          original_path: pathName(x.snapshot?.originalPath || x.snapshot?.path),
        };
      }) };
    },
    restore: (ids, options) => mutate('restores', ids, options),
    purge: (ids, options) => mutate('purges', ids, options),
    empty: options => mutate('empty', null, options),
  };
}
