import { uploadAssetToCos } from './assets.js';

import { mediaContentType } from '../utils/MediaInputFormats.js';

const EXTENSION_MIME = {
  avif: 'image/avif', svg: 'image/svg+xml', m4v: 'video/mp4', opus: 'audio/opus', aiff: 'audio/aiff',
};
const MEDIA_TYPES = new Set(['image', 'video', 'audio']);

export async function uploadCanvasAsset(file, assetType, { signal, previewUrl } = {}) {
  if (!MEDIA_TYPES.has(assetType)) throw new Error('不支持此画布素材类型');
  const extension = file.name.split('.').at(-1)?.toLowerCase();
  const mime = mediaContentType(file);
  const type = mime.startsWith(`${assetType}/`) ? mime : EXTENSION_MIME[extension] ?? `${assetType}/octet-stream`;
  const input = type === file.type ? file : new File([file], file.name, { type });
  const { assetId, size, originalUrl, playbackUrl, downloadUrl } = await uploadAssetToCos(input, { signal });
  if (!assetId) throw new Error('上传响应缺少永久素材编号');
  const url = previewUrl ?? originalUrl ?? playbackUrl ?? downloadUrl;
  return {
    assetId, asset_id: assetId, asset_type: assetType, contentType: type, name: file.name, size,
    url, source: 'local-upload', uploadStatus: 'ready',
  };
}
