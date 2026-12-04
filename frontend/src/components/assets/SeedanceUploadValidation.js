import { validateSeedanceMaterialFile } from '../../utils/SeedanceMaterialFile';

function loadImageMetadata(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => {
      URL.revokeObjectURL(url);
      resolve({ width: image.naturalWidth, height: image.naturalHeight });
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('无法读取图片尺寸'));
    };
    image.src = url;
  });
}

/** 从本地视频读取 0 秒画面，生成仅用于前端预览的首帧封面。 */
export function createVideoFirstFrame(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const video = document.createElement('video');
    let settled = false;

    const cleanup = () => {
      video.removeEventListener('loadedmetadata', handleMetadata);
      video.removeEventListener('seeked', handleFrameReady);
      video.removeEventListener('loadeddata', handleLoadedData);
      video.removeEventListener('error', handleError);
      video.removeAttribute('src');
      video.load();
      URL.revokeObjectURL(url);
    };
    const finish = (callback, value) => {
      if (settled) return;
      settled = true;
      cleanup();
      callback(value);
    };
    const handleError = () => finish(reject, new Error('无法生成视频首帧'));
    const handleFrameReady = () => {
      // seeked 只表示时间轴已定位，必须等浏览器提交一帧后再读取画面。
      if (typeof video.requestVideoFrameCallback === 'function') {
        video.requestVideoFrameCallback(() => { if (!settled) captureFrame(); });
        return;
      }
      window.requestAnimationFrame(() => {
        window.requestAnimationFrame(() => { if (!settled) captureFrame(); });
      });
    };
    const captureFrame = () => {
      try {
        const canvas = document.createElement('canvas');
        const scale = Math.min(1, 640 / video.videoWidth, 640 / video.videoHeight);
        canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
        canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
        if (!canvas.width || !canvas.height) throw new Error('视频没有有效画面');
        const context = canvas.getContext('2d');
        if (!context) throw new Error('无法创建视频封面');
        context.drawImage(video, 0, 0, canvas.width, canvas.height);
        finish(resolve, canvas.toDataURL('image/jpeg', 0.86));
      } catch (error) {
        finish(reject, error);
      }
    };
    const handleLoadedData = () => {
      // 某些浏览器在当前时间已经是 0 时不会触发 seeked，主动播放一帧后再截取。
      if (video.currentTime !== 0) return;
      video.play()
        .then(() => {
          video.pause();
          handleFrameReady();
        })
        .catch(() => handleFrameReady());
    };
    const handleMetadata = () => {
      video.currentTime = 0;
    };

    video.addEventListener('loadedmetadata', handleMetadata, { once: true });
    video.addEventListener('loadeddata', handleLoadedData, { once: true });
    video.addEventListener('seeked', handleFrameReady, { once: true });
    video.addEventListener('error', handleError, { once: true });
    video.preload = 'auto';
    video.muted = true;
    video.playsInline = true;
    video.src = url;
  });
}

export async function validateSeedanceUpload(file) {
  const result = validateSeedanceMaterialFile(file);
  if (result.type !== 'image') return result;
  let image;
  try {
    image = await loadImageMetadata(file);
  } catch {
    // The backend validates images supported by its decoder.
    return result;
  }
  const { width, height } = image;
  if (width < 300 || width > 6000 || height < 300 || height > 6000) {
    return { error: '图片宽高需在 300 到 6000 像素之间', errorCode: 'resolution' };
  }
  if (width / height < 0.4 || width / height > 2.5) {
    return { error: '图片宽高比需在 0.4 到 2.5 之间', errorCode: 'aspect-ratio' };
  }
  return result;
}
