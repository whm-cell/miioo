const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function groupTypeOf(asset) {
  return asset?.groupType || asset?.group_type || '';
}

export function isSeedanceCertifiedAsset(asset) {
  return Boolean(asset?.isLiveMaterial
    || asset?.isAigcMaterial
    || asset?.isSeedanceMaterial
    || asset?.isSeedanceCertifiedMaterial
    || String(groupTypeOf(asset)).toUpperCase() === 'AIGC');
}

export function validCreationAssetId(value) {
  return typeof value === 'string' && UUID_RE.test(value) ? value : undefined;
}

function publicUrl(...values) {
  for (const value of values) {
    if (typeof value !== 'string') continue;
    const url = value.trim();
    if (url && !url.startsWith('asset://')) return url;
  }
  return null;
}

function assetTypeOf(asset) {
  return String(asset?.asset_type || asset?.assetType || asset?.type || '').toLowerCase();
}

/** Normalize one AssetPicker selection into Mio's certified-material input shape. */
export function normalizeSeedanceCertifiedAsset(asset) {
  if (!isSeedanceCertifiedAsset(asset)) return null;

  const groupType = groupTypeOf(asset) || 'LivenessFace';
  const isAigcMaterial = Boolean(asset.isAigcMaterial)
    || String(groupType).toUpperCase() === 'AIGC';
  const rawMaterialId = asset.liveMaterialAssetId || asset.materialId || asset.id;
  const materialId = validCreationAssetId(rawMaterialId);
  const assetType = assetTypeOf(asset);
  const isVideo = assetType === 'video' || assetType.startsWith('video/');
  const isAudio = assetType === 'audio' || assetType.startsWith('audio/');
  const sourceUrl = publicUrl(asset.sourceUrl, asset.source_url);
  const fileUrl = publicUrl(asset.fileUrl, asset.file_url);
  const posterUrl = publicUrl(
    asset.posterUrl,
    asset.poster_url,
    asset.thumbnailUrl,
    asset.thumbnail_url,
    asset.coverUrl,
    asset.cover_url,
    asset.firstFrameUrl,
    asset.first_frame_url,
    asset.previewUrl,
    asset.preview_url,
  );
  const mediaUrl = publicUrl(
    asset.mediaUrl,
    asset.media_url,
    asset.videoUrl,
    asset.video_url,
    sourceUrl,
    fileUrl,
    asset.url,
  );
  const imageUrl = isAigcMaterial
    ? publicUrl(sourceUrl, fileUrl, asset.url, asset.previewUrl, asset.preview_url)
    : publicUrl(asset.url, asset.previewUrl, asset.preview_url);

  return {
    name: asset.name || asset.id || '认证素材',
    size: 0,
    resource_type: asset.resource_type,
    resource_id: asset.resource_id,
    referenceBinding: asset.referenceBinding,
    url: isVideo ? mediaUrl : imageUrl,
    videoUrl: isVideo ? mediaUrl : null,
    previewUrl: isVideo ? posterUrl : imageUrl,
    posterUrl: isVideo ? posterUrl : null,
    sourceUrl,
    fileUrl,
    assetRefUrl: asset.assetRefUrl || undefined,
    assetId: materialId,
    materialId,
    isAsset: true,
    isLiveMaterial: true,
    isAigcMaterial,
    isSeedanceMaterial: true,
    isSeedanceCertifiedMaterial: true,
    groupId: asset.groupId || asset.group_id,
    groupType,
    type: isVideo ? 'video/mp4' : isAudio ? 'audio/mpeg' : 'image/jpeg',
  };
}
