import { formatsForMedia, mediaAccept, mediaContentType, mediaExtensions, referenceFormatIssue } from '../../utils/MediaInputFormats.js';

const EXTENSIONS = {
  image: [...mediaExtensions('image').map(ext => ext.slice(1)), 'avif', 'svg'],
  video: [...mediaExtensions('video').map(ext => ext.slice(1)), 'm4v'],
  audio: [...mediaExtensions('audio').map(ext => ext.slice(1)), 'opus', 'aiff'],
};

export function canvasFileFormatIssue(files, allowedInputFormats) {
  for (const file of files) {
    const reason = referenceFormatIssue(file, allowedInputFormats);
    if (reason) return reason;
  }
  return '';
}

export function getCanvasMediaAccept(type, allowedInputFormats) {
  const formats = type === 'all' ? allowedInputFormats : formatsForMedia(allowedInputFormats, type);
  if (formats != null) return mediaAccept(formats);
  if (type === 'all') return ['image', 'video', 'audio'].map(kind => getCanvasMediaAccept(kind)).join(',');
  return type === 'audio' ? EXTENSIONS.audio.map((extension) => `.${extension}`).join(',') : `${type}/*`;
}

export function getCanvasMediaFileType(file, nodeType) {
  return (['video', 'all'].includes(nodeType) ? ['image', 'video', 'audio'] : [nodeType])
    .find((type) => isCanvasMediaFile(file, type)) || null;
}

export function isCanvasMediaFile(file, type) {
  if (!file || !file.size || !EXTENSIONS[type]) return false;
  const suffixType = mediaContentType(file.name);
  if (suffixType && !suffixType.startsWith(type + '/')) return false;
  if (type === 'audio') {
    const extension = file.name?.split('.').pop()?.toLowerCase();
    const mime = (file.type || '').toLowerCase();
    return EXTENSIONS.audio.includes(extension)
      && (!mime || mime.startsWith('audio/') || mime === 'application/octet-stream' || (mime === 'application/ogg' && ['ogg', 'opus'].includes(extension)));
  }
  if (file.type) return file.type.startsWith(`${type}/`);
  return EXTENSIONS[type].includes(file.name?.split('.').pop()?.toLowerCase());
}
