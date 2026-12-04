import { apiCreateComposition, apiGetCompositions, apiUpdateComposition } from './compositions.js';
import { prepareInitialStoryboardTimeline } from '../utils/InitialStoryboardTimeline.js';

const draftKey = (projectId, episodeId) => `miioo:composition-draft:${projectId}:${episodeId}`;

export async function createStoryboardDraft(projectId, episodeId, draftCount = 0) {
  if (!episodeId) throw new Error('请先选择分集');
  const key = draftKey(projectId, episodeId);
  let intent = JSON.parse(localStorage.getItem(key) ?? 'null');
  if (!intent) {
    const { timeline, skipped } = await prepareInitialStoryboardTimeline(projectId, episodeId);
    intent = { timeline, skipped, requestId: crypto.randomUUID(), seedRequestId: crypto.randomUUID(),
      name: '草稿' + String(draftCount + 1).padStart(2, '0'), resolution: '1080p' };
    localStorage.setItem(key, JSON.stringify(intent));
  }
  let draft;
  try {
    draft = await apiCreateComposition(projectId, { episodeId, name: intent.name, resolution: intent.resolution, requestId: intent.requestId });
    if (intent.timeline.length) {
      draft = await apiUpdateComposition(projectId, draft.id, { requestId: intent.seedRequestId,
        baseRevision: draft.revision, resolution: draft.resolution, aspectRatio: draft.aspectRatio, timeline: intent.timeline });
    }
  } catch (error) {
    if (error.status >= 400 && error.status < 500 && ![408, 429].includes(error.status)) localStorage.removeItem(key);
    throw error;
  }
  localStorage.removeItem(key);
  return { draft, skipped: intent.skipped };
}

export async function prepareOnlineEditing(projectId, episodeId) {
  if (!episodeId) throw new Error('请先选择分集');
  if (localStorage.getItem(draftKey(projectId, episodeId))) return createStoryboardDraft(projectId, episodeId);
  const drafts = await apiGetCompositions(projectId, episodeId);
  if (drafts.length) return { draft: null, skipped: 0 };
  return createStoryboardDraft(projectId, episodeId);
}
