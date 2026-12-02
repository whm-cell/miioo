import { uploadAssetToCos } from './assets.js';

const EXTENSION_MIME = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif',
  avif: 'image/avif', bmp: 'image/bmp', svg: 'image/svg+xml', heic: 'image/heic', heif: 'image/heif',
  mp4: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', m4v: 'video/mp4', avi: 'video/x-msvideo', mkv: 'video/x-matroska',
  mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', aac: 'audio/aac', ogg: 'audio/ogg',
  flac: 'audio/flac', opus: 'audio/opus', aiff: 'audio/aiff',
};
const MEDIA_TYPES = new Set(['image', 'video', 'audio']);

export async function uploadCanvasAsset(file, assetType, { signal, previewUrl } = {}) {
  if (!MEDIA_TYPES.has(assetType)) throw new Error('不支持此画布素材类型');
  const extension = file.name.split('.').at(-1)?.toLowerCase();
  const type = file.type.startsWith(`${assetType}/`) ? file.type : EXTENSION_MIME[extension] ?? `${assetType}/octet-stream`;
  const input = type === file.type ? file : new File([file], file.name, { type });
  const { assetId, size, originalUrl, playbackUrl, downloadUrl } = await uploadAssetToCos(input, { signal });
  if (!assetId) throw new Error('上传响应缺少永久素材编号');
  const url = previewUrl ?? originalUrl ?? playbackUrl ?? downloadUrl;
  return {
    assetId, asset_id: assetId, asset_type: assetType, name: file.name, size,
    url, source: 'local-upload', uploadStatus: 'ready',
  };
}
