import { mediaExtensions } from '../../utils/MediaInputFormats.js';

export const ALLOWED_EXTS = ['.txt', '.md', '.pdf', '.docx'];
export const ALLOWED_IMAGE_EXTS = mediaExtensions('image');
export const ALLOWED_VIDEO_EXTS = [...mediaExtensions('video'), '.wmv', '.flv'];
export const ALLOWED_AUDIO_EXTS = [...mediaExtensions('audio'), '.wma'];
export const ALLOWED_MEDIA_EXTS = [...ALLOWED_IMAGE_EXTS, ...ALLOWED_VIDEO_EXTS, ...ALLOWED_AUDIO_EXTS];

export const MAX_CREATION_FILES = 20;
export const MAX_CREATION_IMAGE_BYTES = 20 * 1024 * 1024;

export const IMAGE_EXTS_SET = new Set(ALLOWED_IMAGE_EXTS);
export const AUDIO_EXTS_SET = new Set(ALLOWED_AUDIO_EXTS);
export const VIDEO_EXTS_SET = new Set(ALLOWED_VIDEO_EXTS);

export function getCreationUploadExtensions(genType, supportsAudio = false) {
  if (genType === 'image') return ALLOWED_IMAGE_EXTS;
  if (genType === 'video') {
    return supportsAudio ? ALLOWED_MEDIA_EXTS : [...ALLOWED_IMAGE_EXTS, ...ALLOWED_VIDEO_EXTS];
  }
  if (genType === 'dubbing' || genType === 'music') return ALLOWED_AUDIO_EXTS;
  return ALLOWED_EXTS;
}

export function getCreationAcceptAttr(genType, supportsAudio = false) {
  return getCreationUploadExtensions(genType, supportsAudio).join(',');
}

export function getModelReferenceLimits(capabilitiesMap, model) {
  return capabilitiesMap?.[model] || null;
}

export function getEffectiveReferenceCapabilities(_files, capabilities = {}) {
  return capabilities;
}

export function getReferenceLimitMessage(files = [], capabilities, previousFiles = []) {
  const labels = getReferenceLimitLabels(files, capabilities, previousFiles);
  if (labels.length === 0) return '';
  return `${labels.join('、')}已达该模型的上限`;
}

export function getReferenceLimitLabels(files = [], capabilities, previousFiles = []) {
  const addedFiles = files.filter((file) => !previousFiles.includes(file));
  const effectiveCapabilities = getEffectiveReferenceCapabilities(files, capabilities);
  const labels = [];
  const checks = [
    ['参考图', isImageFile, effectiveCapabilities.max_reference_images],
    ['参考视频', isVideoFile, effectiveCapabilities.max_reference_videos],
    ['参考音频', isAudioFile, effectiveCapabilities.max_reference_audios],
  ];

  for (const [label, predicate, limit] of checks) {
    if (limit != null && addedFiles.some(predicate) && files.filter(predicate).length > limit) {
      labels.push(label);
    }
  }
  return labels;
}

export function trimFilesToModelReferenceLimits(files = [], capabilities) {
  const effectiveCapabilities = getEffectiveReferenceCapabilities(files, capabilities);
  const images = files.filter(isImageFile);
  const videos = files.filter(isVideoFile);
  const audios = files.filter(isAudioFile);
  const others = files.filter((file) => !isImageFile(file) && !isVideoFile(file) && !isAudioFile(file));
  const trimmedImages = effectiveCapabilities.max_reference_images != null
    ? images.slice(0, effectiveCapabilities.max_reference_images)
    : images;
  const trimmedVideos = effectiveCapabilities.max_reference_videos != null
    ? videos.slice(0, effectiveCapabilities.max_reference_videos)
    : videos;
  const trimmedAudios = effectiveCapabilities.max_reference_audios != null
    ? audios.slice(0, effectiveCapabilities.max_reference_audios)
    : audios;
  return [...trimmedImages, ...trimmedVideos, ...trimmedAudios, ...others];
}

export function appendFilesWithinLimit(files = [], additions = [], maxFiles = MAX_CREATION_FILES) {
  return [...files, ...additions].slice(0, maxFiles);
}

export function isFileOverLimit(file, maxBytes) {
  return Number.isFinite(file?.size) && file.size > maxBytes;
}

export function formatFileSize(bytes = 0) {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return Math.round(bytes / 1024) + ' KB';
  return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
}

export function truncateFileName(name = '') {
  const dotIndex = name.lastIndexOf('.');
  if (dotIndex === -1) return name;
  const base = name.slice(0, dotIndex);
  const ext = name.slice(dotIndex);
  const maxBase = 12;
  if (base.length <= maxBase) return name;
  return base.slice(0, maxBase) + '… ' + ext;
}

function matchesMediaType(file, type, extensions) {
  if (file?.contentType) return file.contentType.startsWith(type + '/');
  if (file?.type?.startsWith(type + '/')) return true;
  const names = file?.isAsset ? [file.name, file.originalUrl, file.url, file.previewUrl] : [file?.name];
  return names.some(name => {
    if (typeof name !== 'string') return false;
    const path = name.split(/[?#]/)[0].toLowerCase();
    return extensions.has(path.slice(path.lastIndexOf('.')));
  });
}

export const isImageFile = file => matchesMediaType(file, 'image', IMAGE_EXTS_SET);
export const isVideoFile = file => matchesMediaType(file, 'video', VIDEO_EXTS_SET);
export const isAudioFile = file => matchesMediaType(file, 'audio', AUDIO_EXTS_SET);
