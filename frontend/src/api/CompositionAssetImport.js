import { resolveAssets } from './AssetLibrary';
import { getDramaMedia } from './project';
import { signedCompositionVideo } from './CompositionPreview';

// 选择素材只建立草稿引用，不创建项目资产或修改原资产归属。
export async function prepareCompositionAsset(item, projectId, mediaType) {
  if (!projectId) throw new Error('缺少当前项目信息，请重新打开剪辑页面');
  const id = item.assetId || item.asset_id || item.id;
  if (!id) throw new Error('所选素材缺少资产编号，请重新选择');
  const startedAt = Date.now();
  const selected = (await resolveAssets({ assetIds: [id] })).assets.find(asset => asset.assetId === id && asset.available);
  const source = selected ?? (await getDramaMedia(projectId, [id])).get(id);
  if (!source?.originalUrl || !source.contentType?.startsWith(mediaType + '/')) {
    throw new Error('所选素材不可用，请重新生成、上传或选择其他素材');
  }
  return {
    id, name: item.name, asset_type: mediaType,
    ...(mediaType === 'video' && { videoSource: signedCompositionVideo(source, startedAt, selected ? 'library' : 'project') }),
    originalUrl: source.originalUrl, file_url: source.originalUrl, download_url: source.downloadUrl,
    thumbnail_url: source.thumbnailUrl, poster_url: source.posterUrl, duration: source.durationSeconds,
  };
}
