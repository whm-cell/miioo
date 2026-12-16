// Keep original formats separate from derived thumbnails and playback URLs.
export const MEDIA_FORMATS = [
  ['image/jpeg', 'JPG', ['.jpg', '.jpeg'], 'thumbnail'],
  ['image/png', 'PNG', ['.png'], 'thumbnail'],
  ['image/webp', 'WebP', ['.webp'], 'thumbnail'],
  ['image/gif', 'GIF', ['.gif'], 'thumbnail'],
  ['image/tiff', 'TIFF', ['.tif', '.tiff'], 'thumbnail'],
  ['image/bmp', 'BMP', ['.bmp'], 'direct-image'],
  ['image/heic', 'HEIC', ['.heic'], 'placeholder'],
  ['image/heif', 'HEIF', ['.heif'], 'placeholder'],
  ['video/mp4', 'MP4', ['.mp4'], 'video-derivative'],
  ['video/quicktime', 'MOV', ['.mov'], 'video-derivative'],
  ['video/webm', 'WebM', ['.webm'], 'video-derivative'],
  ['video/x-matroska', 'MKV', ['.mkv'], 'video-derivative'],
  ['video/x-msvideo', 'AVI', ['.avi'], 'video-derivative'],
  ['audio/mpeg', 'MP3', ['.mp3'], 'audio-inline'],
  ['audio/wav', 'WAV', ['.wav'], 'audio-inline'],
  ['audio/mp4', 'M4A', ['.m4a'], 'audio-inline'],
  ['audio/aac', 'AAC', ['.aac'], 'audio-inline'],
  ['audio/ogg', 'OGG', ['.ogg'], 'audio-inline'],
  ['audio/flac', 'FLAC', ['.flac'], 'audio-inline'],
].map(([contentType, label, extensions, previewMode]) => ({
  contentType, label, extensions, previewMode, mediaType: contentType.split('/')[0],
}));

export const BASE_UPLOAD_TYPES = [
  'image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/quicktime', 'audio/mpeg', 'audio/wav',
];
export const BASE_UPLOAD_POLICY = {
  maxBytes: 20 * 1024 ** 2,
  items: MEDIA_FORMATS.filter(item => BASE_UPLOAD_TYPES.includes(item.contentType)),
};

const byMime = new Map(MEDIA_FORMATS.map(item => [item.contentType, item]));
const byExtension = new Map(MEDIA_FORMATS.flatMap(item => item.extensions.map(ext => [ext, item])));
const aliases = new Map([
  ['image/jpg', 'image/jpeg'], ['image/pjpeg', 'image/jpeg'], ['image/x-png', 'image/png'],
  ['image/x-ms-bmp', 'image/bmp'], ['image/tif', 'image/tiff'],
  ['audio/mp3', 'audio/mpeg'], ['audio/x-mp3', 'audio/mpeg'], ['audio/vnd.wave', 'audio/wav'], ['audio/x-wav', 'audio/wav'], ['audio/wave', 'audio/wav'],
  ['audio/x-m4a', 'audio/mp4'], ['audio/m4a', 'audio/mp4'], ['audio/x-flac', 'audio/flac'],
  ['application/ogg', 'audio/ogg'], ['audio/x-aac', 'audio/aac'], ['video/avi', 'video/x-msvideo'], ['video/mov', 'video/quicktime'],
  ['video/mkv', 'video/x-matroska'],
]);

function canonicalMime(value) {
  const mime = value?.split(';')[0].trim().toLowerCase();
  return aliases.get(mime) ?? mime;
}

function formatByName(value) {
  if (typeof value !== 'string') return;
  const path = value.split(/[?#]/)[0].trim().toLowerCase();
  const dot = path.lastIndexOf('.');
  return dot < 0 ? undefined : byExtension.get(path.slice(dot));
}

// A File's suffix and its declared type must agree. An asset's original
// contentType, on the other hand, survives renames and takes precedence.
export function fileContentType(file, formats = MEDIA_FORMATS) {
  const name = file.name.trim().toLowerCase();
  const dot = name.lastIndexOf('.');
  const ext = dot > 0 ? name.slice(dot) : '';
  const declared = canonicalMime(file.type);
  const item = formats.find(format => format.extensions.includes(ext));
  if (!item || (declared && declared !== item.contentType)) return '';
  return item.contentType;
}

export function mediaContentType(asset) {
  if (!asset) return '';
  if (typeof asset === 'string') return formatByName(asset)?.contentType ?? '';
  if (asset.contentType || asset.content_type) return canonicalMime(asset.contentType || asset.content_type);
  if (typeof asset.type === 'string' && asset.type.includes('/') && !asset.type.endsWith('/unknown') && asset.name) {
    return formatByName(asset.name) ? fileContentType(asset) : canonicalMime(asset.type);
  }
  if (asset.file) return mediaContentType(asset.file);
  const names = [asset.filename, asset.name, asset.displayName, asset.originalUrl, asset.original_url, asset.fileUrl, asset.sourceUrl, asset.source_url, asset.image_url, asset.imageUrl, asset.url, asset.media_url];
  return names.map(formatByName).find(Boolean)?.contentType ?? (asset.type?.includes?.('/') ? canonicalMime(asset.type) : '');
}

export function mediaPreviewMode(contentType, filename) {
  const format = contentType ? byMime.get(canonicalMime(contentType)) : formatByName(filename);
  return format?.previewMode;
}

export function isPlaceholderImageFormat(contentType, filename) {
  return mediaPreviewMode(contentType, filename) === 'placeholder';
}

export function formatMimeLabel(mimeOrName) {
  return (byMime.get(canonicalMime(mimeOrName)) ?? formatByName(mimeOrName))?.label ?? '该文件格式';
}

export function placeholderImageLabel(asset, preview) {
  const mime = preview?.contentType || mediaContentType(asset) || mediaContentType(preview?.originalUrl);
  return isPlaceholderImageFormat(mime) ? formatMimeLabel(mime) : '';
}

export function checkAssetFormatCompatibility(assetOrFile, allowedFormats) {
  if (allowedFormats == null) return { allowed: true };
  const mime = mediaContentType(assetOrFile);
  if (mime && allowedFormats.includes(mime)) return { allowed: true };
  return { allowed: false, reason: `当前模型不支持 ${formatMimeLabel(mime)}` };
}

export function buildAcceptFromMimes(allowedFormats, fallbackAccept) {
  if (allowedFormats == null) return fallbackAccept;
  return allowedFormats.flatMap(mime => [mime, ...(byMime.get(mime)?.extensions ?? [])]).join(',');
}

export function formatsForMedia(allowed, type) {
  return Array.isArray(allowed) ? allowed : allowed?.[type];
}

export function referenceFormatIssue(asset, allowed, type) {
  // Certified references submit a material ID, not the bytes of the preview.
  if (!asset || allowed == null || asset.materialId || asset.material_id) return '';
  const kind = type ?? asset.mediaType ?? asset.assetType ?? asset.asset_type ?? asset.media_type
    ?? mediaContentType(asset).split('/')[0];
  if (!Array.isArray(allowed) && !kind) return '无法识别文件格式，请更换素材';
  return checkAssetFormatCompatibility(asset, formatsForMedia(allowed, kind)).reason ?? '';
}

export function mediaAccept(allowed, fallback) {
  const formats = allowed == null || Array.isArray(allowed) ? allowed : Object.values(allowed).flat();
  return buildAcceptFromMimes(formats, fallback);
}

export function mediaExtensions(type) {
  return MEDIA_FORMATS.filter(item => item.mediaType === type).flatMap(item => item.extensions);
}

export function firstFormatIssue(entries, allowed, type) {
  if (allowed == null) return '';
  for (const entry of entries) {
    const issue = referenceFormatIssue(entry, allowed, type);
    if (issue) return issue;
  }
  return '';
}
