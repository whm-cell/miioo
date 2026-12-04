export function validateSeedanceMaterialFile(file) {
  const mime = file?.type.toLowerCase();
  const video = mime === 'video/mp4' || mime === 'video/quicktime';
  if (!video && !['image/jpeg', 'image/png', 'image/webp'].includes(mime)) {
    return { error: '仅支持 JPEG、PNG、WebP、MP4 和 MOV 素材' };
  }
  const maxMiB = video ? 50 : 20;
  if (file.size < 1 || file.size > maxMiB * 1024 * 1024) {
    return { error: video ? '视频大小不能超过 50 MiB' : '图片大小不能超过 20 MiB' };
  }
  return { type: video ? 'video' : 'image' };
}
