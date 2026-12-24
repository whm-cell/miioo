import { trackProjectWrite } from './projectWriteTracker.js';
import { apiCreateComposition, apiGetCompositions } from './compositions';
import { prepareInitialStoryboardTimeline } from '../utils/InitialStoryboardTimeline';

export function createStoryboardDraft(projectId, episodeId, draftCount = 0) {
  return trackProjectWrite(createDraft(projectId, episodeId, draftCount));
}

async function createDraft(projectId, episodeId, draftCount) {
  if (!episodeId) throw new Error('请先选择分集');
  const { timeline, skipped } = await prepareInitialStoryboardTimeline(projectId, episodeId);
  const draft = await apiCreateComposition(projectId, {
    episodeId,
    name: '草稿' + String(draftCount + 1).padStart(2, '0'),
    resolution: '1080p',
    aspectRatio: '16:9',
    ...(timeline.length ? { timeline } : {}),
  });
  if (!draft?.id) throw new Error('新建剪辑失败：未返回工程 ID');
  return { draft, skipped };
}

export async function prepareOnlineEditing(projectId, episodeId) {
  if (!episodeId) throw new Error('请先选择分集');
  return trackProjectWrite(apiGetCompositions(projectId, episodeId).then(drafts =>
    drafts.length ? { draft: null, skipped: 0 } : createDraft(projectId, episodeId, 0)
  ));
}
