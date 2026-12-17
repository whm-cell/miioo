import { requestJson, getAuthSessionGeneration, assertAuthSessionGeneration } from './request.js';
import { findCandidateHistory, applyCandidateHistory } from '../utils/StoryboardGenerationDetail.js';

/** 详情按需读取，每页10条；不影响候选列表加载。 */
export async function readCandidateGenerationDetail(shotId, candidate, { signal } = {}) {
  const generation = getAuthSessionGeneration();
  const items = [];
  const seen = new Set();
  let cursor;
  do {
    const query = new URLSearchParams({ mediaType: candidate.mediaType || candidate.media_type, limit: '10' });
    if (cursor) query.set('cursor', cursor);
    const page = await requestJson('/api/v1/drama-shots/' + encodeURIComponent(shotId) + '/generation-history?' + query, { signal });
    assertAuthSessionGeneration(generation);
    if (!Array.isArray(page?.items)) throw new Error('分镜生成历史响应异常');
    items.push(...page.items);
    cursor = page.nextCursor;
    if (cursor && seen.has(cursor)) throw new Error('分镜生成历史游标重复');
    if (cursor) seen.add(cursor);
  } while (cursor);
  return applyCandidateHistory(candidate, findCandidateHistory(candidate, items));
}
