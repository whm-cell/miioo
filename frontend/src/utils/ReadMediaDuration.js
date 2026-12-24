export function readMediaDuration(file, type, { signal, onVideoSize } = {}) {
  if (!['video', 'audio'].includes(type)) return Promise.resolve(null);
  if (signal?.aborted) return Promise.reject(new DOMException('已停止读取媒体', 'AbortError'));
  return new Promise((resolve, reject) => {
    const media = document.createElement(type);
    const local = typeof file !== 'string';
    const url = local ? URL.createObjectURL(file) : file;
    let settled = false;
    const finish = (duration, error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      media.onloadedmetadata = null;
      media.onerror = null;
      media.removeAttribute('src');
      media.load();
      if (local) URL.revokeObjectURL(url);
      if (error) reject(error);
      else resolve(Number.isFinite(duration) && duration > 0 ? duration : null);
    };
    const abort = () => finish(null, new DOMException('已停止读取媒体', 'AbortError'));
    const timer = setTimeout(() => finish(null), 10000);
    media.preload = 'metadata';
    media.onloadedmetadata = () => {
      if (media.videoWidth && media.videoHeight) onVideoSize?.(media.videoWidth, media.videoHeight);
      finish(media.duration);
    };
    media.onerror = () => finish(null);
    signal?.addEventListener('abort', abort, { once: true });
    media.src = url;
  });
}
