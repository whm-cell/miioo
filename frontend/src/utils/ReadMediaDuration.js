export function readMediaDuration(source, type, { signal } = {}) {
  if (typeof document === 'undefined' || signal?.aborted || !['video', 'audio'].includes(type)) {
    return Promise.resolve(null);
  }
  const isBlob = source instanceof Blob;
  if (!isBlob && (typeof source !== 'string' || !source.trim())) return Promise.resolve(null);
  return new Promise((resolve) => {
    const media = document.createElement(type);
    const url = isBlob ? URL.createObjectURL(source) : source;
    const abort = () => finish(null);
    const finish = (duration) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      media.onloadedmetadata = null;
      media.onerror = null;
      media.removeAttribute('src');
      media.load();
      if (isBlob) URL.revokeObjectURL(url);
      resolve(Number.isFinite(duration) && duration > 0 ? duration : null);
    };
    const timer = setTimeout(() => finish(null), 10000);
    signal?.addEventListener('abort', abort, { once: true });
    media.preload = 'metadata';
    media.onloadedmetadata = () => finish(media.duration);
    media.onerror = () => finish(null);
    media.src = url;
  });
}
