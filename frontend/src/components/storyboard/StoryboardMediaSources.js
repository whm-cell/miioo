import { placeholderImageLabel } from '../../utils/MediaInputFormats.js';
import { storyboardMediaType } from '../../utils/storyboardMediaDedup.js';

// 素材选择器的 url 可能已是小图。引用和候选保留原件，展示时再按用途取图。
export function storyboardAssetMedia(asset) {
  const assetId = asset.assetId || asset.asset_id || asset.id;
  const originalUrl = asset.originalUrl || asset.original_url || asset.fileUrl || asset.file_url || asset.url;
  return {
    assetId,
    ...(asset.contentType && { contentType: asset.contentType }),
    url: originalUrl,
    originalUrl,
    thumbnailUrl: asset.thumbnailUrl || asset.thumbnail_url,
    posterUrl: asset.posterUrl || asset.poster_url,
    previewVideoUrl: asset.previewVideoUrl || asset.preview_video_url,
    downloadUrl: asset.downloadUrl || asset.download_url,
  };
}

export function storyboardPreviewSources(media) {
  const video = storyboardMediaType(media) === 'video';
  const original = media?.originalUrl || media?.original_url || media?.url || media?.image_url || media?.imageUrl;
  const thumbnail = media?.thumbnailUrl || media?.thumbnail_url;
  const placeholder = !video && placeholderImageLabel(media);
  if (placeholder) return { video, original: undefined, cover: thumbnail, placeholder };
  const legacyCover = media?.media_preview_url || media?.mediaPreviewUrl;
  const cover = video
    ? media.posterUrl || media.poster_url || media.video_thumbnail_url || media.videoThumbnailUrl || legacyCover || thumbnail
    : thumbnail || media?.originalUrl || media?.original_url || legacyCover || media?.preview_url || media?.previewUrl || original;
  const previewVideo = video && (media.preview_video_url || media.previewVideoUrl
    || media.metadata?.preview_video_url || media.metadata?.previewVideoUrl
    || media.gen_params?.preview_video_url || media.genParams?.previewVideoUrl);
  return { video, original, cover, previewVideo };
}
