import { apiReadDramaStoryboard } from '../api/dramaStoryboard.js';
import { apiGetEpisodes } from '../api/subject.js';
import { getDramaMedia } from '../api/project.js';
import { normalizeImageUrl } from './imageUrl';
import { compositionAssetCoverUrls } from './CompositionAssetCover';
import { compositionMediaSource } from './CompositionMediaSource';

function mediaKey(type, url) {
  if (!url) return null;
  const normalized = normalizeImageUrl(url);
  const path = normalized.replace(/^https?:\/\/[^/]+(?=\/uploads\/)/i, '');
  return `${type}:${path}`;
}

export function resolveFinalizedStoryboardAssets(finalized) {
  const assets = finalized.map(finalizedMediaToAsset).filter(Boolean);
  return { assets, unavailable: finalized.length - assets.length };
}

export function finalizedMediaToAsset({ media, shot }) {
  const assetId = media.assetId ?? media.asset_id ?? media.metadata?.asset_id ?? media.metadata?.assetId;
  const source = compositionMediaSource(media);
  if (!assetId || !source) return null;
  return {
    id: assetId,
    asset_type: media.mediaType ?? media.media_type,
    name: shot.shotNumber || shot.shot_number ? `分镜${shot.shotNumber ?? shot.shot_number}定稿素材` : media.name || '分镜定稿素材',
    file_url: source,
    thumbnail_url: compositionAssetCoverUrls(media)[0] || null,
    coverUrls: compositionAssetCoverUrls(media),
    poster_url: media.posterUrl ?? media.poster_url,
    download_url: media.downloadUrl ?? media.download_url,
    duration: media.duration ?? media.metadata?.duration,
    ratio: media.ratio,
    resolution: media.resolution,
    metadata_json: { ...media.metadata, storyboard_id: shot.id, shot_number: shot.shot_number, storyboard_media_url: media.url },
  };
}

export async function getMissingCompositionAssets(projectId, timeline, availableAssets, libraryAssetIds = []) {
  const availableIds = new Set(availableAssets.map((asset) => String(asset.id)));
  const missingIds = [...new Set([...libraryAssetIds, ...(timeline || []).map((item) => item.clip_id)].filter(Boolean))]
    .filter((id) => !availableIds.has(String(id)));
  const assets = await getDramaMedia(projectId, missingIds);
  return [...assets.values()].map(asset => ({
    id: asset.assetId, asset_type: asset.contentType?.split('/')[0], name: asset.filename ?? '草稿素材',
    file_url: asset.originalUrl, download_url: asset.downloadUrl, thumbnail_url: asset.thumbnailUrl,
    poster_url: asset.posterUrl, duration: asset.durationSeconds, manuallyAdded: true,
  }));
}

export async function getFinalizedStoryboardMedia(projectId, episodeId) {
  const episodes = episodeId ? [episodeId] : (await apiGetEpisodes(projectId)).map(episode => episode.id);
  const finalized = [];
  for (let start = 0; start < episodes.length; start += 6) {
    const batch = await Promise.all(episodes.slice(start, start + 6).map(id => apiReadDramaStoryboard(projectId, id)));
    for (const { shots } of batch) finalized.push(...shots.flatMap(shot => [shot.storyboardImage, shot.storyboardVideo]
      .filter(Boolean).map(media => ({ media, shot }))));
  }
  return finalized;
}

export function selectFinalizedStoryboardAssets(assets, finalized, episodeId) {
  const assetIds = new Set();
  const mediaUrls = new Set();
  finalized.forEach(({ media, shot }) => {
    if (episodeId && String(shot.episode_id ?? shot.episodeId) !== String(episodeId)) return;
    const assetId = media.assetId ?? media.asset_id ?? media.metadata?.asset_id ?? media.metadata?.assetId;
    if (assetId) assetIds.add(String(assetId));
    if (media.url) mediaUrls.add(mediaKey(media.mediaType ?? media.media_type, media.url));
  });
  return assets.filter((asset) => asset.manuallyAdded || assetIds.has(String(asset.id))
    || mediaUrls.has(mediaKey(asset.asset_type, asset.storyboardMediaUrl || asset.fileUrl)));
}
