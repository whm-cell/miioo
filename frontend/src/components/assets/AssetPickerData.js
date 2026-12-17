import { resolveAssets } from '../../api/AssetLibrary.js';
import { materialFailureMessage, toSeedanceMaterialCard } from './SeedanceMaterialView.js';

const TYPES = ['image', 'video', 'audio'];

export function assetPickerTypes(accept) {
  if (accept === 'all') return TYPES;
  if (accept === 'media') return TYPES.slice(0, 2);
  return TYPES.includes(accept) ? [accept] : [];
}

export function assetPickerCertifiedTypes(types, { certifiedImages, certifiedVideos, includeSeedanceLibrary }) {
  if (certifiedImages !== undefined || certifiedVideos !== undefined) {
    return types.filter(type => (type === 'image' && certifiedImages === true) || (type === 'video' && certifiedVideos === true));
  }
  return includeSeedanceLibrary === true ? types.filter(type => type !== 'audio') : [];
}

export function assetPickerShowsSeedance(types, options) {
  return assetPickerCertifiedTypes(types, options).length > 0;
}

export function toAssetPickerMedia(row, preview, source) {
  const { assetId, mediaType, sourceSnapshot } = row;
  const name = row.displayName ?? row.name;
  const isVideo = mediaType === 'video';
  const isAudio = mediaType === 'audio';
  const originalUrl = preview?.originalUrl;
  const thumbnailUrl = preview?.thumbnailUrl;
  const parameters = sourceSnapshot?.parameters;
  const logicalId = source === 'history' ? row.historyId : row.libraryItemId;
  const identity = source === 'history' ? { historyId: logicalId } : { libraryItemId: logicalId };
  return {
    ...identity,
    pickerId: `${source}:${logicalId}`,
    id: assetId, assetId, asset_id: assetId, backendId: assetId,
    name, filename: name, asset_type: mediaType, assetType: mediaType, mediaType,
    source, sourceSnapshot, created_at: row.completedAt, prompt: row.displayPrompt,
    gen_params: parameters, generation_params: parameters,
    url: isVideo || isAudio ? originalUrl : thumbnailUrl ?? originalUrl,
    previewUrl: isVideo ? preview?.previewVideoUrl ?? originalUrl : thumbnailUrl ?? originalUrl,
    fileUrl: originalUrl, originalUrl, sourceUrl: originalUrl, thumbnailUrl, posterUrl: preview?.posterUrl,
    previewVideoUrl: preview?.previewVideoUrl,
    videoUrl: isVideo ? originalUrl : undefined,
    audioUrl: isAudio ? originalUrl : undefined,
    contentType: preview?.contentType ?? row.contentType ?? '',
    size: preview?.size ?? row.size,
    width: preview?.width ?? row.width,
    height: preview?.height ?? row.height,
    durationSeconds: preview?.durationSeconds ?? row.durationSeconds,
    duration: preview?.durationSeconds ?? row.durationSeconds,
    transcript: row.transcript ?? preview?.transcript,
  };
}

export function toAssetPickerMaterial(row, preview, group) {
  const card = toSeedanceMaterialCard({ ...row, preview });
  const isAigcMaterial = group.type === 'aigc';
  return {
    ...card,
    pickerId: `seedance:${row.materialId}`,
    name: row.name || group.name || '未命名素材',
    url: row.assetType === 'video' ? card.source_url : card.url,
    fullUrl: card.source_url,
    fileUrl: card.source_url,
    previewUrl: card.preview_url,
    originalUrl: card.source_url,
    thumbnailUrl: preview?.thumbnailUrl,
    previewVideoUrl: preview?.previewVideoUrl,
    sourceUrl: card.source_url,
    isLiveMaterial: !isAigcMaterial,
    isAigcMaterial,
    isSeedanceCertifiedMaterial: true,
    groupType: group.type,
    isSeedanceMaterial: true,
  };
}

const MATERIAL_STATE_REASON = {
  registering: '素材登记中',
  processing: '素材审核中',
  unknown: '素材状态待核对，可能已失效',
  deleting: '素材正在删除',
  deleted: '素材已删除',
};

export function assetPickerMaterialReason(row, preview, group) {
  if (row.state !== 'active') return materialFailureMessage(row) || MATERIAL_STATE_REASON[row.state] || '认证素材当前不可用';
  if (group.state !== 'ready' || (group.type === 'real' && group.authStatus !== 'verified')) return '素材组尚未就绪';
  if (preview?.available !== true) return '认证素材已失效或暂不可用，请核对认证状态';
  return '';
}

function previewPath(value) {
  if (!value || typeof value !== 'string') return '';
  try {
    return new URL(value, 'https://local.invalid').pathname;
  } catch {
    return '';
  }
}

export function matchesAssetPickerReference(asset, { ids = [], urls = [], subjectIds = [] }) {
  const knownIds = new Set((ids ?? []).filter(id => id != null).map(String));
  if (asset.materialId) return knownIds.has(String(asset.materialId));
  if ([asset.assetId, asset.id, asset.libraryItemId, asset.historyId].some(id => id != null && knownIds.has(String(id)))) return true;
  if (asset.subject_id && subjectIds?.includes(asset.subject_id)) return true;
  const paths = new Set((urls ?? []).map(previewPath).filter(Boolean));
  return [asset.url, asset.fileUrl, asset.thumbnailUrl, asset.posterUrl, asset.previewUrl].some(url => paths.has(previewPath(url)));
}

export async function refreshAssetPickerSelection(entries, { signal, resolve = resolveAssets } = {}) {
  const assetIds = entries.filter(entry => entry.source !== 'seedance').map(({ row }) => row.assetId);
  const materialIds = entries.filter(entry => entry.source === 'seedance').map(({ row }) => row.materialId);
  const resolved = await resolve({ assetIds, materialIds, signal });
  signal?.throwIfAborted();
  const assets = new Map(resolved.assets.map(entry => [entry.assetId, entry]));
  const materials = new Map(resolved.materials.map(entry => [entry.materialId, entry]));
  return entries.map(({ row, source, group }) => {
    if (source === 'seedance') {
      const preview = materials.get(row.materialId);
      const reason = assetPickerMaterialReason(row, preview, group);
      if (reason) throw new Error(reason);
      return toAssetPickerMaterial(row, preview, group);
    }
    const preview = assets.get(row.assetId);
    if (preview?.available !== true || !preview.originalUrl) throw new Error(`「${row.displayName ?? row.name}」原件不可用，请重新选择`);
    return toAssetPickerMedia(row, preview, source);
  });
}

export function createAssetPickerConfirmation(update, refresh = refreshAssetPickerSelection) {
  let busy = false;
  return async ({ entries, signal, isCurrent = () => !signal.aborted, isEligible = () => true, validateSelection, onConfirm, onClose }) => {
    if (busy || signal.aborted || !entries.length) return;
    busy = true;
    update({ busy, error: '' });
    try {
      const currentEntries = entries.filter(entry => isEligible(entry.asset));
      if (!currentEntries.length) throw new Error('所选素材已被添加或当前不可用，请重新选择');
      const refreshed = await refresh(currentEntries, { signal });
      signal.throwIfAborted();
      const assets = refreshed.filter(isEligible);
      if (!assets.length) throw new Error('所选素材已被添加或当前不可用，请重新选择');
      if (validateSelection && !validateSelection(assets)) return;
      if (await onConfirm?.(assets) === false) return;
      signal.throwIfAborted();
      onClose?.();
    } catch (error) {
      if (isCurrent()) {
        const message = signal.aborted ? '登录请求期间素材确认已中止，请重试' : error.message || '素材确认失败，请检查后重试';
        update({ busy, error: message });
      }
    } finally {
      busy = false;
      if (isCurrent()) update(previous => ({ ...previous, busy }));
    }
  };
}
