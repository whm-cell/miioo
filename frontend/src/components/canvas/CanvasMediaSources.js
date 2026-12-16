/** 卡片使用轻量图；原地址保留给详情、编辑、下载和生成引用。 */
import { placeholderImageLabel } from '../../utils/MediaInputFormats.js';

const first = (...values) => values.find((value) => typeof value === 'string' && value.trim());

export function getCanvasImagePreview(asset) {
  if (placeholderImageLabel(asset)) return first(asset?.thumbnailUrl, asset?.thumbnail_url);
  return first(asset?.thumbnailUrl, asset?.thumbnail_url, asset?.previewUrl, asset?.preview_url,
    asset?.url, asset?.originalUrl, asset?.original_url);
}

export function getCanvasVideoPoster(asset) {
  return first(asset?.thumbnailUrl, asset?.thumbnail_url, asset?.posterUrl, asset?.poster_url);
}

export function getCanvasOriginalImage(asset) {
  return first(asset?.originalUrl, asset?.original_url, asset?.downloadUrl, asset?.download_url,
    asset?.fileUrl, asset?.file_url, asset?.persistentUrl, asset?.uploadedUrl, asset?.uploaded_url, asset?.url);
}

export const CANVAS_HLS_MIME = 'application/vnd.apple.mpegurl';

export function getCanvasVideoPlaybackSource({ hlsUrl, previewVideoUrl, originalUrl }, origin, supportsHls, failedHls) {
  if (supportsHls && typeof hlsUrl === 'string' && hlsUrl) {
    try {
      const manifest = new URL(hlsUrl, origin);
      if (manifest.origin === origin && /^\/api\/v1\/compute\/media\/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\/hls$/i.test(manifest.pathname)
        && !manifest.search && !manifest.hash) {
        return failedHls === manifest.pathname ? { src: originalUrl } : { src: manifest.pathname, manifest: manifest.pathname };
      }
    } catch {
      // An invalid playback URL leaves the ordinary video source available.
    }
  }
  return { src: previewVideoUrl || originalUrl };
}
