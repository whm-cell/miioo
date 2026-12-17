import { apiResolveMediaAssets } from './MediaAssets.js';
import { getAuthSessionGeneration, assertAuthSessionGeneration } from './request.js';

/** 签名按资产和认证素材各自去重。一个输入可以同时承担多个用途，展示仍按原始槽位展开。 */
export async function resolveDramaReferences(projectId, references, { signal } = {}) {
  const generation = getAuthSessionGeneration();
  const assetIds = new Set();
  const materialIds = new Set();
  for (const ref of references) {
    if (ref.materialId) materialIds.add(ref.materialId);
    else if (ref.assetId) assetIds.add(ref.assetId);
    else throw new Error('参考素材缺少身份');
  }
  const response = await apiResolveMediaAssets({
    dramaProjectId: projectId, assetIds: [...assetIds],
    ...(materialIds.size ? { materialIds: [...materialIds] } : {}),
  }, { signal });
  assertAuthSessionGeneration(generation);
  if (!Array.isArray(response?.assets) || (materialIds.size && !Array.isArray(response.materials))) {
    throw new Error('项目参考素材响应异常');
  }
  const assets = new Map(response.assets.map(item => [item.assetId, item]));
  const materials = new Map(response.materials?.map(item => [item.materialId, item]));
  return references.flatMap(ref => {
    const item = ref.materialId ? materials.get(ref.materialId) : assets.get(ref.assetId);
    if (item?.available !== true) return [];
    const mediaType = ref.mediaType || 'image';
    const { originalUrl, thumbnailUrl, posterUrl, previewVideoUrl, filename, size, previewUnavailable } = item;
    const url = mediaType === 'video' ? previewVideoUrl || originalUrl : originalUrl;
    return [{ ...ref, mediaType, url, originalUrl, thumbnailUrl, posterUrl, previewVideoUrl, filename, size, previewUnavailable }];
  });
}
