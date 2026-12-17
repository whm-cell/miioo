import { requestJson, getAuthSessionGeneration, assertAuthSessionGeneration } from './request.js';
import { findCandidateHistory, applyCandidateHistory } from '../utils/StoryboardGenerationDetail.js';

/** 详情按需读取。历史里的 taskId 仅在原生视频登记时指向 compute，不使用候选的领域 taskId。 */
export async function readCandidateGenerationDetail(shotId, candidate, { signal } = {}) {
  const generation = getAuthSessionGeneration();
  const items = [];
  const seen = new Set();
  let cursor;
  do {
    const query = new URLSearchParams({ mediaType: candidate.mediaType, limit: '10' });
    if (cursor) query.set('cursor', cursor);
    const page = await requestJson('/api/v1/drama-shots/' + encodeURIComponent(shotId) + '/generation-history?' + query, { signal });
    assertAuthSessionGeneration(generation);
    if (!Array.isArray(page?.items) || (page.nextCursor != null && typeof page.nextCursor !== 'string')) {
      throw new Error('分镜生成历史响应异常');
    }
    for (const item of page.items) {
      if (item.assetId === candidate.assetId) items.push(item);
    }
    cursor = page.nextCursor;
    if (cursor && seen.has(cursor)) throw new Error('分镜生成历史游标重复');
    if (cursor) seen.add(cursor);
  } while (cursor);

  const history = findCandidateHistory(candidate, items);
  if (!history || candidate.source !== 'generated' || candidate.mediaType !== 'video') {
    return applyCandidateHistory(candidate, history);
  }
  // 镜头视频原生生成登记保留镜头位置并追加路由型号。编辑也可能由媒体处理任务结算。
  const { episodeId, shotNumber, modelId, editMode } = history.sourceSnapshot || {};
  if (editMode || ![episodeId, modelId, history.taskId].every(value => typeof value === 'string' && value.length)
    || !Number.isSafeInteger(shotNumber) || !Number.isSafeInteger(history.outputIndex) || history.outputIndex < 0
    || history.taskId === candidate.taskId) {
    return applyCandidateHistory(candidate, history);
  }

  let native;
  try {
    const job = await requestJson('/api/v1/compute/videos/' + encodeURIComponent(history.taskId), { signal });
    assertAuthSessionGeneration(generation);
    if (job?.id !== history.taskId || !job.effectiveParameters || !Array.isArray(job.outputs)
      || !job.outputs.some(item => item.status === 'registered' && item.mediaType === 'video'
        && item.assetId === history.assetId && item.index === history.outputIndex)) {
      throw new Error('视频任务与候选输出不匹配');
    }
    // 旧任务的输入含系统编排，只取可靠的请求档位。提示词和参考素材仅来自公开历史或候选。
    const { ratio, resolution, durationSeconds, generateAudio } = job.effectiveParameters;
    native = { modelRef: job.modelRef, mode: job.mode, completedAt: job.completedAt,
      ratio, resolution, durationSeconds, generateAudio };
  } catch (error) {
    if (signal?.aborted || error.name === 'AbortError') throw error;
    console.warn('[分镜详情] 视频任务补查失败', error);
  }
  return applyCandidateHistory(candidate, history, native);
}
