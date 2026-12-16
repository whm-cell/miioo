import { mediaContentType, placeholderImageLabel, referenceFormatIssue } from '../utils/MediaInputFormats.js';
import { apiGetLiveMaterialAsset } from './liveMaterials.js';
import { resolveAssets } from './assets.js';
import { readWorkbenchAsset, uploadWorkbenchMedia } from './WorkbenchUpload.js';
import { waitForCreationVideoImages } from './CreationVideoReferences.js';
import { checkImageReferenceSizes, packVideoReference } from '../utils/WorkbenchParameters.js';

export async function refreshDraftReference(reference, { signal } = {}) {
  if (reference.file) return reference;
  try {
    if (reference.materialId || reference.inputHistoryId) {
      const result = await resolveAssets({
        assetIds: reference.materialId ? [] : [reference.assetId],
        materialIds: reference.materialId ? [reference.materialId] : [],
        historyId: reference.inputHistoryId, signal,
      });
      return { ...reference, ...result.assets[0], ...result.materials[0], assetId: reference.assetId };
    }
    if (!reference.assetId) return { ...reference, available: false };
    const asset = await readWorkbenchAsset(reference.assetId, { signal });
    return { ...reference, contentType: asset.contentType ?? reference.contentType, originalUrl: asset.playbackUrl ?? asset.downloadUrl, size: asset.size, available: asset.status === 'ready' };
  } catch (error) {
    if (error.status !== 404) throw error;
    return { ...reference, available: false };
  }
}

export async function prepareWorkbenchReferences(type, references, { signal, allowedInputFormats, preflight = waitForCreationVideoImages } = {}) {
  if (references.some(entry => entry.available === false)) throw new Error('请移除或更换不可用的参考素材');
  for (const reference of references) {
    const issue = referenceFormatIssue(reference, allowedInputFormats);
    if (issue) throw new Error(issue);
  }
  if (type === 'image') checkImageReferenceSizes(references.map(entry => entry.file ?? entry));
  if (type === 'video') {
    // Probe browser pixels from the actual local/signed original, never a resized thumbnail.
    const images = references.filter(entry => entry.mediaType === 'image' && !entry.previewUnavailable
      && !placeholderImageLabel(entry) && mediaContentType(entry) !== 'image/tiff');
    const originals = await Promise.all(images.map(async entry => {
      if (entry.file) return { file: entry.file, name: entry.name };
      const resolved = entry.materialId || entry.inputHistoryId
        ? await refreshDraftReference(entry, { signal })
        : { originalUrl: (await readWorkbenchAsset(entry.assetId, { signal })).downloadUrl };
      return { url: resolved.originalUrl, name: entry.name };
    }));
    await preflight(originals, { signal });
    for (const reference of references.filter(entry => entry.materialId)) {
      const item = await apiGetLiveMaterialAsset(reference.materialId, { signal });
      if (item.state !== 'active') throw new Error('认证素材已失效，请更换素材');
    }
  }
  const prepared = [];
  for (const entry of references) {
    signal?.throwIfAborted();
    if (entry.materialId && (entry.file || entry.assetId)) throw new Error('每个参考槽只接受一种素材身份');
    const assetId = entry.assetId ?? (entry.file ? (await uploadWorkbenchMedia(entry.file, { signal })).assetId : undefined);
    prepared.push({ ...entry, assetId });
  }
  return prepared;
}

export function imageReferenceParameters(entries) {
  const images = entries.filter(entry => !entry.slot).map(entry => entry.assetId);
  const maskAssetId = entries.find(entry => entry.slot === 'mask')?.assetId;
  return {
    ...(images.length ? { imageAssetIds: images } : {}),
    ...(maskAssetId ? { maskAssetId } : {}),
  };
}

export function videoReferenceParameters(entries) {
  const parameters = {};
  const references = [];
  const subjects = new Map();
  for (const entry of entries) {
    if (entry.slot) parameters[entry.slot] = { assetId: entry.assetId };
    else if (entry.subject) {
      if (!subjects.has(entry.subject)) subjects.set(entry.subject, []);
      subjects.get(entry.subject).push({ assetId: entry.assetId });
    } else references.push(packVideoReference(entry));
  }
  if (references.length) parameters.references = references;
  if (subjects.size) parameters.subjects = [...subjects].map(([name, images]) => ({ name, images }));
  return parameters;
}
