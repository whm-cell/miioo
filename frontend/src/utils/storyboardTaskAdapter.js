/**
 * @file storyboardTaskAdapter.js
 * @structure-index
 *
 * 2026-12-20  移除退役的分镜任务解包，仅保留媒体结果适配。
 *   extractStoryboard*Media       兼容原图、缩略图、预览图、海报和下载地址
 *   extractStoryboardVideoUrl     兼容视频结果字段和结果数组
 *   extractStoryboardImageUrl     兼容图片结果字段和结果数组
 *   hasStoryboard*TaskResult      判断任务是否已携带可用媒体结果
 *
 * ─── 依赖边界 ───────────────────────────────────────────────
 *   只接收任务响应并返回状态或媒体地址；不调用 API、不操作 React 状态、缓存、Toast 或持久化。
 */

export function extractStoryboardVideoUrl(task) {
  if (!task || typeof task !== 'object') return null;

  const payload = task.data && typeof task.data === 'object' ? task.data : task;
  const resultItems = [
    payload.result,
    ...(Array.isArray(payload.results) ? payload.results : []),
    ...(Array.isArray(payload.videos) ? payload.videos : []),
    ...(Array.isArray(payload.generated_videos) ? payload.generated_videos : []),
  ].filter((item) => item && typeof item === 'object');

  const directUrl = payload.video_url || payload.videoUrl || payload.url;
  if (directUrl) return directUrl;
  for (const result of resultItems) {
    const url = result.video_url || result.videoUrl || result.url || result.preview_video_url || result.previewVideoUrl;
    if (url) return url;
  }

  return null;
}

export function extractStoryboardVideoMedia(task) {
  if (!task || typeof task !== 'object') return {};
  const payload = task.data && typeof task.data === 'object' ? task.data : task;
  const result = payload.result && typeof payload.result === 'object'
    ? payload.result
    : (Array.isArray(payload.results) ? payload.results.find(Boolean) : null) ||
      (Array.isArray(payload.videos) ? payload.videos.find(Boolean) : null) ||
      (Array.isArray(payload.generated_videos) ? payload.generated_videos.find(Boolean) : null) ||
      payload;
  return {
    videoUrl: result.video_url || result.videoUrl || result.url || null,
    thumbnailUrl: result.thumbnail_url || result.thumbnailUrl || result.video_thumbnail_url || result.videoThumbnailUrl || null,
    posterUrl: result.poster_url || result.posterUrl || result.video_thumbnail_url || result.videoThumbnailUrl || null,
    previewUrl: result.preview_video_url || result.previewVideoUrl || null,
    downloadUrl: result.download_url || result.downloadUrl || null,
    assetId: result.asset_id || result.assetId || result.video_asset_id || result.videoAssetId || null,
  };
}

function imageResultItems(task) {
  const payload = task?.data && typeof task.data === 'object' ? task.data : task;
  return [
    payload?.result,
    ...(Array.isArray(payload?.results) ? payload.results : []),
    ...(Array.isArray(payload?.images) ? payload.images : []),
    ...(Array.isArray(payload?.generated_images) ? payload.generated_images : []),
  ].filter((item) => item && typeof item === 'object');
}

export function extractStoryboardImageMedia(task) {
  if (!task || typeof task !== 'object') return {};
  const payload = task.data && typeof task.data === 'object' ? task.data : task;
  const result = imageResultItems(task)[0] || payload;
  return {
    imageUrl: result.image_url || result.imageUrl || result.url || result.original_url || result.originalUrl || null,
    thumbnailUrl: result.thumbnail_url || result.thumbnailUrl || null,
    previewUrl: result.preview_url || result.previewUrl || null,
    largeUrl: result.large_url || result.largeUrl || null,
    downloadUrl: result.download_url || result.downloadUrl || null,
    assetId: result.asset_id || result.assetId || null,
  };
}

function firstImageUrl(task) {
  const media = extractStoryboardImageMedia(task);
  return media.imageUrl || media.previewUrl || media.largeUrl || media.thumbnailUrl;
}

/*
 * 兼容后端将结果放在 result/results/images/generated_images，且兼容 data 包装。
 * 具体媒体字段由 extractStoryboard*Media 统一提供，页面只消费语义化结果。
 */
export function extractStoryboardVideoResult(task) {
  return extractStoryboardVideoMedia(task);
}

export function extractStoryboardImageResult(task) {
  return extractStoryboardImageMedia(task);
}

export function extractStoryboardImageUrl(task) {
  return firstImageUrl(task);
}

export function hasStoryboardImageTaskResult(task) {
  return extractStoryboardImageUrl(task) !== null;
}

export function hasStoryboardVideoTaskResult(task) {
  return extractStoryboardVideoUrl(task) !== null;
}
