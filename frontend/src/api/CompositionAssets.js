import { apiResolveMediaAssets } from './MediaAssets';
import { getAuthSessionGeneration, assertAuthSessionGeneration } from './request';

export async function readCompositionAssets(projectId, ids, { signal, canvasId } = {}) {
  const generation = getAuthSessionGeneration();
  const scope = canvasId ? { canvasId } : projectId ? { dramaProjectId: projectId } : {};
  const unique = [...new Set(ids.filter(Boolean))], assets = [];
  for (let offset = 0; offset < unique.length; offset += 100) {
    const assetIds = unique.slice(offset, offset + 100);
    const result = await apiResolveMediaAssets({ ...scope, assetIds }, { signal });
    assertAuthSessionGeneration(generation);
    const pending = new Set(assetIds);
    for (const item of result.assets) {
      if (!pending.delete(item.assetId)) throw new Error('工程素材身份异常');
      if (item.available === false) continue;
      if (item.available !== true || !item.originalUrl) throw new Error('工程素材缺少原件地址');
      const type = item.contentType?.startsWith('video/') ? 'video' : item.contentType?.startsWith('audio/') ? 'audio' : 'image';
      assets.push({ ...item, id: item.assetId, asset_type: type, type, file_url: item.originalUrl, original_url: item.originalUrl,
        download_url: item.originalUrl, thumbnail_url: item.thumbnailUrl, poster_url: item.posterUrl,
        preview_video_url: item.previewVideoUrl, duration: item.durationSeconds, name: item.filename || '', metadata_json: {} });
    }
    if (pending.size) throw new Error('素材解析响应不完整');
  }
  return assets;
}

export async function readCompositionAsset(projectId, id, options) {
  const [asset] = await readCompositionAssets(projectId, [id], options);
  if (!asset) throw Object.assign(new Error('工程素材暂不可用，请检查项目授权'), { code: 'COMPOSITION_ASSET_UNAVAILABLE' });
  return asset;
}
