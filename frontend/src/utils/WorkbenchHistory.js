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

export function toWorkbenchCard(item) {
  const { preview, sourceSnapshot: snapshot } = item;
  const parameters = snapshot?.parameters;
  return {
    ...item, id: item.historyId, backendId: item.assetId, type: item.mediaType,
    status: item.available ? 'done' : 'unavailable',
    name: item.displayName,
    prompt: snapshot?.text ?? item.displayPrompt ?? item.transcript ?? '',
    model: snapshot?.modelRef, modelRef: snapshot?.modelRef,
    voiceId: snapshot?.voiceRef, ratio: parameters?.ratio ?? parameters?.aspect_ratio,
    resolution: parameters?.resolution ?? parameters?.size,
    duration: parameters?.durationSeconds ?? preview?.durationSeconds,
    speed: parameters?.speed, pitch: parameters?.pitch, volume: parameters?.volume,
    createdAt: item.completedAt,
    originalUrl: preview?.originalUrl,
    imageUrl: preview?.thumbnailUrl ?? preview?.originalUrl,
    posterUrl: preview?.posterUrl,
    videoUrl: preview?.previewVideoUrl ?? preview?.originalUrl,
    downloadUrl: preview?.downloadUrl,
    audioUrl: preview?.originalUrl,
    width: preview?.width, height: preview?.height,
  };
}

export function workbenchSnapshotSlots(mediaType, parameters = {}) {
  if (mediaType === 'image') return [
    ...(parameters.imageAssetIds ?? (parameters.imageAssetId ? [parameters.imageAssetId] : [])).map(assetId => ({ assetId, mediaType: 'image' })),
    ...(parameters.maskAssetId ? [{ assetId: parameters.maskAssetId, mediaType: 'image', slot: 'mask' }] : []),
  ];
  if (mediaType !== 'video') return [];
  return [
    ...['firstFrame', 'lastFrame'].flatMap(slot => parameters[slot]?.assetId ? [{ ...parameters[slot], mediaType: 'image', slot }] : []),
    ...(parameters.references ?? []).map(entry => entry.materialId ? { materialId: entry.materialId }
      : { ...entry, mediaType: entry.mediaType ?? 'image' }),
    ...(parameters.subjects ?? []).flatMap(subject => subject.images.map(entry => ({ ...entry, mediaType: 'image', subject: subject.name }))),
  ];
}

export async function restoreWorkbenchSnapshot(item, { resolve, getMaterial, getVoice, signal }) {
  const snapshot = item.sourceSnapshot;
  if (!snapshot?.modelRef || !snapshot.parameters) {
    return {
      parameters: {}, references: [], prompt: item.displayPrompt ?? item.transcript ?? '',
      unavailable: '这条历史缺少可重用的生成参数，请核对后手动编辑',
    };
  }
  const references = workbenchSnapshotSlots(item.mediaType, snapshot.parameters);
  const assetIds = [...new Set(references.flatMap(ref => ref.assetId ? [ref.assetId] : []))];
  const materialIds = [...new Set(references.flatMap(ref => ref.materialId ? [ref.materialId] : []))];
  const resolved = references.length ? await resolve({ historyId: item.historyId, assetIds, materialIds, signal }) : { assets: [], materials: [] };
  const assets = new Map(resolved.assets.map(entry => [entry.assetId, entry]));
  const materials = new Map(resolved.materials.map(entry => [entry.materialId, entry]));
  const materialTypes = new Map(await Promise.all(materialIds.filter(id => materials.get(id)?.available === true).map(async id => {
    try {
      const material = await getMaterial(id, { signal });
      return [id, material.state === 'active' ? material.assetType : null];
    } catch (error) {
      if (error.status !== 404) throw error;
      return [id, null];
    }
  })));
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
    parameters: snapshot.parameters,
    prompt: snapshot.text ?? snapshot.parameters.prompt ?? item.displayPrompt ?? item.transcript ?? '',
    voice,
    references: references.map((reference, index) => {
      const identity = reference.materialId ?? reference.assetId;
      const preview = reference.materialId ? materials.get(identity) : assets.get(identity);
      const mediaType = reference.materialId ? materialTypes.get(identity) : reference.mediaType;
      return {
        ...preview, ...reference, assetId: reference.assetId, inputHistoryId: reference.assetId ? item.historyId : undefined, mediaType, _uid: `history:${index}:${identity}`,
        name: reference.slot === 'mask' ? 'PNG 蒙版'
          : reference.slot === 'firstFrame' ? '首帧' : reference.slot === 'lastFrame' ? '尾帧'
            : reference.subject ?? `参考素材 ${index + 1}`,
        available: preview?.available === true && Boolean(mediaType),
      };
    }),
  };
}
