/** 按候选 ID 标记已采用媒体，支持分镜的独立图片与视频定稿。 */
import { areStoryboardMediaSame } from './storyboardMediaDedup.js';

export function findFinalizedCandidate(items = []) {
  return items.find((item) => !item.pending && (item.is_finalized ?? item.isFinalized) === true) || null;
}

export function applyStoryboardFinalization(items = [], finalized = null) {
  const selected = new Set((Array.isArray(finalized) ? finalized : finalized ? [finalized] : []).map(final => {
    const exact = items.findIndex(item => !item.pending && item.id && final.id && String(item.id) === String(final.id));
    return exact >= 0 ? exact : items.findIndex(item => !item.pending && areStoryboardMediaSame(item, final));
  }));
  return items.map((item, index) => ({
    ...item,
    is_finalized: selected.has(index),
    isFinalized: selected.has(index),
  }));
}

export function dramaFinalizedCandidates(items = []) {
  return items.filter(item => !item.pending && (item.is_finalized ?? item.isFinalized) === true);
}
