import { apiReadDramaStoryboard } from '../api/dramaStoryboard.js';
import { apiGetEpisodes } from '../api/subject.js';
import { getDramaMedia } from '../api/project.js';
import { signedCompositionVideo } from '../api/CompositionPreview.js';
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

export function finalizedMediaToAsset({ media, shot, startedAt }) {
  const assetId = media.assetId ?? media.asset_id ?? media.metadata?.asset_id ?? media.metadata?.assetId;
  const source = compositionMediaSource(media);
  if (!assetId || !source) return null;
  const mediaType = media.mediaType ?? media.media_type;
  const shotNumber = shot.shotNumber ?? shot.shot_number;
  const name = shotNumber ? `分镜${shotNumber}定稿素材` : media.name || '分镜定稿素材';
  const coverUrls = compositionAssetCoverUrls(media);
  return {
    id: assetId,
    asset_type: mediaType,
    name: mediaType === 'audio' ? media.name || name : name,
    originalUrl: media.originalUrl || media.original_url,
    ...(mediaType === 'video' && { videoSource: signedCompositionVideo({
      ...media, previewVideoUrl: media.preview_video_url, posterUrl: media.poster_url, thumbnailUrl: media.thumbnail_url,
    }, startedAt, 'project') }),
    file_url: source,
    thumbnail_url: coverUrls[0] || null,
    coverUrls,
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
  const startedAt = Date.now();
  const assets = await getDramaMedia(projectId, missingIds);
  return [...assets.values()].map(asset => ({
    id: asset.assetId, asset_type: asset.contentType?.split('/')[0], name: asset.filename ?? '草稿素材',
    ...(asset.contentType?.startsWith('video/') && { videoSource: signedCompositionVideo(asset, startedAt, 'project') }),
    originalUrl: asset.originalUrl, file_url: asset.originalUrl, download_url: asset.downloadUrl, thumbnail_url: asset.thumbnailUrl,
    poster_url: asset.posterUrl, duration: asset.durationSeconds, manuallyAdded: true,
  }));
}

export async function getFinalizedStoryboardMedia(projectId, episodeId) {
  const episodes = episodeId ? [episodeId] : (await apiGetEpisodes(projectId)).map(episode => episode.id);
  const finalized = [];
  for (let start = 0; start < episodes.length; start += 6) {
    const startedAt = Date.now();
    const batch = await Promise.all(episodes.slice(start, start + 6).map(id => apiReadDramaStoryboard(projectId, id)));
    for (const { shots } of batch) {
      for (const shot of shots) {
        for (const media of [shot.storyboardImage, shot.storyboardVideo]) {
          if (media) finalized.push({ media, shot, startedAt });
        }
        for (const segment of shot.narration?.segments ?? []) {
          if (!segment.audioAssetId || !segment.audioUrl) continue;
          const shotNumber = shot.shotNumber ?? shot.shot_number;
          const role = segment.role ? ` · ${segment.role}` : '';
          finalized.push({ shot, media: { assetId: segment.audioAssetId, url: segment.audioUrl,
            mediaType: 'audio', duration: segment.audioDuration, name: `分镜${shotNumber ?? ''}配音${role}` } });
        }
      }
    }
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
