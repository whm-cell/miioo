import { resolvePublicErrorMessage } from '../../utils/ProviderModelMessages.js';

export function materialFailureMessage(material) {
  const { state } = material;
  if (state !== 'failed' && state !== 'rejected') return '';
  const fallback = state === 'rejected' ? '素材审核未通过，请更换清晰合规素材' : '素材处理失败，请重新上传';
  return resolvePublicErrorMessage({ code: material.errorCode, message: material.errorMessage, fallback });
}

// Card properties are derived from the material and the signed preview in this view.
export function toSeedanceMaterialCard(material) {
  const { materialId, state, assetType, preview } = material;
  const isVideo = assetType === 'video';
  return {
    ...material,
    id: materialId,
    status: state,
    asset_type: assetType,
    url: isVideo ? preview?.previewVideoUrl ?? preview?.originalUrl : preview?.thumbnailUrl ?? preview?.originalUrl,
    source_url: preview?.originalUrl,
    preview_url: isVideo ? preview?.posterUrl : preview?.thumbnailUrl ?? preview?.originalUrl,
    posterUrl: preview?.posterUrl,
  };
}

export function toSeedanceReference(asset) {
  const isVideo = asset.assetType === 'video';
  return {
    id: asset.materialId,
    materialId: asset.materialId,
    assetType: asset.assetType,
    groupId: asset.groupId,
    groupType: asset.groupType,
    name: asset.name,
    isAsset: true,
    isLiveMaterial: asset.isLiveMaterial,
    isAigcMaterial: asset.isAigcMaterial,
    isSeedanceMaterial: true,
    isSeedanceCertifiedMaterial: true,
    type: isVideo ? 'video/mp4' : 'image/jpeg',
    size: 0,
    url: isVideo ? asset.source_url : asset.preview_url,
    previewUrl: asset.preview_url,
    posterUrl: asset.posterUrl,
  };
}

export function applySeedanceReferencePreview(reference, preview) {
  const posterUrl = preview?.posterUrl;
  const imageUrl = preview?.thumbnailUrl ?? preview?.originalUrl;
  const isVideo = reference.assetType === 'video';
  return {
    ...reference,
    url: isVideo ? preview?.originalUrl : imageUrl,
    previewUrl: isVideo ? posterUrl : imageUrl,
    posterUrl,
  };
}
