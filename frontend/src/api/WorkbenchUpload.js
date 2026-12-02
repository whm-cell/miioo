import { uploadAssetToCos } from './assets.js';
import { requestJson } from './request.js';

const MIME_TYPES = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif',
  bmp: 'image/bmp', tiff: 'image/tiff', tif: 'image/tiff', heic: 'image/heic', heif: 'image/heif',
  mp4: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', avi: 'video/x-msvideo',
  mkv: 'video/x-matroska', wmv: 'video/x-ms-wmv', flv: 'video/x-flv',
  mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', aac: 'audio/aac',
  ogg: 'audio/ogg', flac: 'audio/flac', wma: 'audio/x-ms-wma',
};

export function mediaFile(blob, filename = blob?.name, contentType = blob?.type) {
  if (!(blob instanceof Blob) || !blob.size) throw new Error('请选择有效的媒体文件');
  const type = contentType || MIME_TYPES[filename?.split('.').at(-1)?.toLowerCase()];
  if (!filename || !type) throw new Error('无法识别该文件的媒体格式');
  return blob.name === filename && blob.type === type ? blob : new File([blob], filename, { type });
}

export async function uploadWorkbenchMedia(blob, { filename, contentType, signal } = {}) {
  const asset = await uploadAssetToCos(mediaFile(blob, filename, contentType), { signal });
  if (asset.status !== 'ready') throw new Error('媒体文件尚未完成登记，请重新添加');
  return asset;
}

export async function readWorkbenchAsset(assetId, { signal } = {}) {
  return requestJson(`/api/v1/assets/${encodeURIComponent(assetId)}`, { signal });
}
