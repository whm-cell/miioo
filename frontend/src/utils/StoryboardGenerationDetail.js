import { videoReferences } from './videoReferences.js';

/** 领域任务编号与原生任务编号不能直接比较。 */
export function findCandidateHistory(candidate, items) {
  const assetId = candidate.assetId || candidate.asset_id;
  if (!assetId) return null;
  const matches = items.filter(item => item.assetId === assetId
    && item.mediaType === (candidate.mediaType || candidate.media_type)
    && (candidate.outputIndex == null || item.outputIndex === candidate.outputIndex));
  return matches.length === 1 ? matches[0] : null;
}

/** 无候选快照时，仅将唯一匹配的公开历史投影为详情字段。参考素材统一由项目上下文重签。 */
export function applyCandidateHistory(candidate, history, native = {}) {
  if (!history || candidate.generation) return candidate;
  const snapshot = history.sourceSnapshot || {};
  const params = snapshot.parameters || {};
  const references = [
    ...(params.imageAssetIds || []).map(assetId => ({ assetId, mediaType: 'image', role: 'reference_image' })),
    ...videoReferences(params),
  ];
  if (history.mediaType === 'video' && snapshot.sourceAssetId) {
    references.push({ assetId: snapshot.sourceAssetId, mediaType: 'video', role: 'reference_video' });
  }
  return {
    ...candidate, historyId: history.historyId, displayPrompt: candidate.displayPrompt ?? history.displayPrompt,
    generation: {
      modelName: snapshot.modelName, modelRef: snapshot.modelRef ?? native.modelRef,
      editMode: snapshot.editMode, mode: params.mode ?? native.mode,
      resolution: snapshot.resolution ?? params.resolution ?? params.size ?? native.resolution,
      ratio: params.ratio ?? params.aspect_ratio ?? native.ratio,
      durationSeconds: params.durationSeconds ?? native.durationSeconds,
      generateAudio: params.generateAudio ?? native.generateAudio,
      completedAt: history.completedAt ?? native.completedAt, references,
    },
  };
}
