import { getDramaMedia } from './project';
import { resolveAssets } from './AssetLibrary';
import { readWorkbenchAsset } from './WorkbenchUpload';

export async function apiCompositionPreview(projectId, assetId, { signal, quality } = {}) {
  let asset = (await getDramaMedia(projectId, [assetId], { signal })).get(assetId);
  if (!asset) asset = (await resolveAssets({ assetIds: [assetId], signal })).assets.find(item => item.assetId === assetId && item.available);
  if (!asset) {
    const uploaded = await readWorkbenchAsset(assetId, { signal });
    if (uploaded.assetId === assetId && uploaded.status === 'ready') {
      asset = { contentType: uploaded.contentType, originalUrl: uploaded.playbackUrl, downloadUrl: uploaded.downloadUrl };
    }
  }
  if (!asset?.contentType?.startsWith('video/')) throw new Error('预览视频暂不可用');
  const original = asset.originalUrl || asset.downloadUrl;
  const url = quality === 'original' ? original : asset.previewVideoUrl || original;
  if (!url) throw new Error('预览视频地址不可用');
  return { url, ratio: asset.width > 0 && asset.height > 0 ? { num: asset.width, den: asset.height } : null };
}
