import { pickDefined, savedImageReferenceAssetIds, VIDEO_MODE_LABELS, WORKBENCH_IMAGE_SETTINGS } from './WorkbenchParameters.js';

export function groupWorkbenchHistory(items) {
  const byTask = new Map();
  for (const item of items) {
    const task = item.taskId ?? item.historyId;
    if (!byTask.has(task)) byTask.set(task, new Map());
    const group = byTask.get(task);
    const outputIndex = item.outputIndex ?? item.historyId;
    if (!group.has(outputIndex)) group.set(outputIndex, item);
  }
  return [...byTask].map(([taskId, group]) => ({
    taskId,
    outputs: [...group.values()].sort((left, right) => (left.outputIndex ?? Infinity) - (right.outputIndex ?? Infinity)),
  }));
}

export function toWorkbenchCard(item, modelName) {
  const { sourceSnapshot: snapshot } = item;
  const available = item.preview?.available === false ? false : item.available;
  const preview = available === false ? null : item.preview;
  const parameters = snapshot?.parameters;
  return {
    ...item, id: item.historyId, backendId: item.assetId, type: item.mediaType,
    available, preview, status: available ? 'done' : 'unavailable',
    name: item.displayName,
    prompt: snapshot?.text ?? item.displayPrompt ?? item.transcript ?? '',
    model: (typeof modelName === 'string' && modelName) || snapshot?.modelId || snapshot?.modelRef, modelRef: snapshot?.modelRef,
    voiceId: snapshot?.voiceRef, ratio: parameters?.ratio ?? parameters?.aspect_ratio,
    resolution: parameters?.resolution ?? parameters?.size,
    duration: parameters?.durationSeconds ?? preview?.durationSeconds,
    speed: parameters?.speed, pitch: parameters?.pitch, volume: parameters?.volume,
    createdAt: item.completedAt,
    originalUrl: preview?.originalUrl,
    thumbnailUrl: preview?.thumbnailUrl,
    imageUrl: preview?.thumbnailUrl ?? preview?.originalUrl,
    posterUrl: preview?.posterUrl,
    previewVideoUrl: preview?.previewVideoUrl,
    videoUrl: preview?.previewVideoUrl ?? preview?.originalUrl,
    downloadUrl: preview?.downloadUrl,
    audioUrl: preview?.originalUrl,
    width: preview?.width, height: preview?.height,
  };
}

export function workbenchSnapshotSlots(mediaType, parameters = {}) {
  if (mediaType === 'image') {
    return [...new Set(savedImageReferenceAssetIds(parameters))].map(assetId => ({ assetId, mediaType: 'image' }));
  }
  if (mediaType !== 'video') return [];
  return [
    ...['firstFrame', 'lastFrame'].flatMap(slot => parameters[slot]?.assetId ? [{ ...parameters[slot], mediaType: 'image', slot }] : []),
    ...(parameters.references ?? []).map(entry => entry.materialId ? { materialId: entry.materialId }
      : { ...entry, mediaType: entry.mediaType ?? 'image' }),
    ...(parameters.subjects ?? []).flatMap(subject => subject.images.map(entry => ({ ...entry, mediaType: 'image', subject: subject.name }))),
  ];
}

export async function resolveWorkbenchSnapshotReferences(item, { resolve, getMaterial, signal }) {
  const references = workbenchSnapshotSlots(item.mediaType, item.sourceSnapshot?.parameters);
  const assetIds = [...new Set(references.flatMap(ref => ref.assetId ? [ref.assetId] : []))];
  const materialIds = [...new Set(references.flatMap(ref => ref.materialId ? [ref.materialId] : []))];
  if (!references.length) return [];
  const resolved = await resolve({ historyId: item.historyId, assetIds, materialIds, signal });
  signal?.throwIfAborted();
  const assets = new Map(resolved.assets.map(entry => [entry.assetId, entry]));
  const materials = new Map(resolved.materials.map(entry => [entry.materialId, entry]));
  const materialTypes = new Map(await Promise.all(materialIds.filter(id => materials.get(id)?.available === true).map(async id => {
    const preview = materials.get(id);
    if (['image', 'video'].includes(preview.assetType)) return [id, preview.assetType];
    try {
      const material = await getMaterial(id, { signal });
      return [id, material.state === 'active' ? material.assetType : null];
    } catch (error) {
      if (error.status !== 404) throw error;
      return [id, null];
    }
  })));
  signal?.throwIfAborted();
  return references.map((reference, index) => {
    const identity = reference.materialId ?? reference.assetId;
    const preview = reference.materialId ? materials.get(identity) : assets.get(identity);
    const mediaType = reference.materialId ? materialTypes.get(identity) : reference.mediaType;
    return {
      ...preview, ...reference, assetId: reference.assetId, inputHistoryId: reference.assetId ? item.historyId : undefined,
      mediaType, _uid: `history:${index}:${identity}`, name: snapshotReferenceName(reference, index),
      available: preview?.available === true && Boolean(mediaType),
    };
  });
}

function snapshotReferenceName(reference, index) {
  if (reference.slot === 'firstFrame') return '首帧';
  if (reference.slot === 'lastFrame') return '尾帧';
  return reference.subject ?? `参考素材 ${index + 1}`;
}

export function workbenchDetailReferences(item, references) {
  const mode = item.sourceSnapshot?.parameters?.mode;
  const ordered = references.map((reference, index) => ({
    ...reference,
    historyRead: true,
    name: reference.name ?? snapshotReferenceName(reference, index),
    previewUrl: reference.available === true && !reference.previewUnavailable
      ? (reference.mediaType === 'video' ? reference.previewVideoUrl ?? reference.originalUrl
        : reference.mediaType === 'image' ? reference.thumbnailUrl ?? reference.originalUrl : reference.originalUrl)
      : undefined,
  }));
  return {
    historyReferences: ordered, refMode: mode, refModeLabel: VIDEO_MODE_LABELS[mode],
    firstFrame: ordered.find(reference => reference.slot === 'firstFrame'),
    lastFrame: ordered.find(reference => reference.slot === 'lastFrame'),
    refImages: ordered.filter(reference => reference.mediaType === 'image' && !['firstFrame', 'lastFrame'].includes(reference.slot)),
    refVideos: ordered.filter(reference => reference.mediaType === 'video'),
    refAudios: ordered.filter(reference => reference.mediaType === 'audio'),
  };
}

export async function restoreWorkbenchSnapshot(item, { resolve, getMaterial, getVoice, signal }) {
  const snapshot = item.sourceSnapshot;
  if (!snapshot?.modelRef || !snapshot.parameters) {
    return {
      parameters: {}, references: [], prompt: item.displayPrompt ?? item.transcript ?? '',
      unavailable: '这条历史缺少可重用的生成参数，请核对后手动编辑',
    };
  }
  const references = await resolveWorkbenchSnapshotReferences(item, { resolve, getMaterial, signal });
  let voice;
  if (item.mediaType === 'audio' && snapshot.voiceRef) {
    try { voice = await getVoice(snapshot.voiceRef, { signal }); }
    catch (error) {
      if (error.status !== 404) throw error;
      voice = { voiceRef: snapshot.voiceRef, generationAvailable: false };
    }
  }
  return {
    modelRef: snapshot.modelRef,
    parameters: item.mediaType === 'image' ? pickDefined(snapshot.parameters, WORKBENCH_IMAGE_SETTINGS) : snapshot.parameters,
    prompt: snapshot.text ?? snapshot.parameters.prompt ?? item.displayPrompt ?? item.transcript ?? '',
    voice,
    references,
  };
}
