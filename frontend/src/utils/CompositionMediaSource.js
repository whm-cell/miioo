import { normalizeImageUrl } from './imageUrl';

// 视频优先使用可缓存的原件签名；缺失时仍可使用下载签名，保留原始查询参数。
export function compositionMediaSource(asset) {
  const type = asset.asset_type ?? asset.mediaType ?? asset.media_type ?? asset.type;
  const file = asset.file_url || asset.fileUrl || asset.url;
  return normalizeImageUrl(type === 'video'
    ? asset.originalUrl || asset.original_url || asset.download_url || asset.downloadUrl || file
    : file);
}
