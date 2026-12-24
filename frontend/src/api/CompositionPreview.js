import { displayRatio } from '../utils/CompositionTransform';
import { readCompositionAsset } from './CompositionAssets';

export async function apiCompositionPreview(assetId, { signal, projectId, canvasId } = {}) {
  if (!canvasId && !projectId) throw new Error('预览缺少画布或分集项目');
  let asset;
  try {
    asset = await readCompositionAsset(projectId, assetId, { signal, canvasId });
  } catch (error) {
    // 仅分集草稿可以补查个人素材，画布授权不得跨作用域重试。
    if (canvasId || (error.status !== 404 && error.code !== 'COMPOSITION_ASSET_UNAVAILABLE')) throw error;
    asset = await readCompositionAsset(null, assetId, { signal });
  }
  if (!asset.contentType?.startsWith('video/')) throw new Error('预览素材不是视频');
  const { width, height } = asset;
  const source = { width, height, display_aspect_ratio: null };
  if (width !== null || height !== null) {
    source.display_aspect_ratio = { num: width, den: height };
    if (!Number.isFinite(width) || !Number.isFinite(height) || !displayRatio(source)) throw new Error('预览视频显示比例无效');
  }
  return {
    asset_id: assetId, asset_type: 'video', source_version: assetId, source,
    preview: { status: 'ready', url: asset.preview_video_url || asset.original_url, error: null },
  };
}
