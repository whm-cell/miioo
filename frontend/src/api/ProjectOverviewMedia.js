import { apiResolveMediaAssets } from './MediaAssets.js';
import { assertAuthSessionGeneration, getAuthSessionGeneration, getAuthRequestSignal, requestJson } from './request.js';

export const OVERVIEW_PAGE_LIMIT = 10;

async function resolveOutputs(projectId, assetIds, signal) {
  const data = await apiResolveMediaAssets({ assetIds, dramaProjectId: projectId }, { signal });
  const previews = new Map();
  for (const asset of data.assets) {
    if (asset.available !== true || !asset.originalUrl) continue;
    previews.set(asset.assetId, {
      original_url: asset.originalUrl, preview_url: asset.previewVideoUrl || asset.originalUrl,
      poster_url: asset.posterUrl || asset.thumbnailUrl, thumbnail_url: asset.thumbnailUrl,
      expiresAt: Date.now() + asset.expiresIn * 1000,
    });
  }
  return previews;
}

/** 先读该页定稿位，再以项目持有按批重签。未定稿和暂不可读的镜头保留原位置。 */
export async function apiReadOverviewCategory({ projectId, section, episodeId, limit = OVERVIEW_PAGE_LIMIT, cursor, signal }) {
  const generation = getAuthSessionGeneration();
  signal = getAuthRequestSignal(signal);
  const shots = section === 'storyboards';
  const query = new URLSearchParams({ section, limit: String(Math.min(limit, OVERVIEW_PAGE_LIMIT)) });
  if (shots && episodeId) query.set('episodeId', episodeId);
  if (cursor) query.set('cursor', cursor);
  const path = '/api/v1/drama-projects/' + encodeURIComponent(projectId) + '/overview/media?' + query;
  const { items, nextCursor } = await requestJson(path, { signal });
  assertAuthSessionGeneration(generation);
  if (!Array.isArray(items) || items.length > OVERVIEW_PAGE_LIMIT || (nextCursor != null && typeof nextCursor !== 'string')) {
    throw new Error('项目媒体分页响应不符合每次最多10条的约定');
  }
  const assetIds = new Set();
  for (const row of items) {
    if (!row?.id || (row.projectId && row.projectId !== projectId)) throw new Error('项目媒体条目归属异常');
    if (shots && episodeId && episodeId !== row.episodeId) throw new Error('分镜所属分集不匹配');
    const source = shots ? row.finalizedMedia : row;
    if (source === null && shots) continue;
    const ref = source?.resource;
    if (ref?.kind !== 'business_reference' || ref.context?.type !== 'drama_project' || ref.context.id !== projectId
      || !ref.positionId || !source.assetId || ref.assetId !== source.assetId) throw new Error('项目媒体来源不匹配');
    assetIds.add(source.assetId);
  }
  const previews = assetIds.size ? await resolveOutputs(projectId, [...assetIds], signal) : new Map();
  assertAuthSessionGeneration(generation);
  const withMedia = source => ({
    ...source, projectId, media_type: source.mediaType, media: previews.get(source.assetId),
  });
  return { nextCursor, items: items.map(row => shots
    ? { ...row, episode_id: row.episodeId, finalized_media: row.finalizedMedia && withMedia(row.finalizedMedia) }
    : withMedia(row)) };
}

export async function apiRefreshOverviewMedia(media, { signal } = {}) {
  if (media.expiresAt > Date.now()) return media;
  const generation = getAuthSessionGeneration();
  const outputs = await resolveOutputs(media.projectId, [media.assetId], getAuthRequestSignal(signal));
  assertAuthSessionGeneration(generation);
  const fresh = outputs.get(media.assetId);
  if (!fresh) throw new Error('项目媒体暂不可用，请稍后重试');
  return { ...media, media: fresh, url: fresh.preview_url, ...fresh };
}
