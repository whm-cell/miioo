import { dramaId, dramaWriteVersion, writeDrama } from './dramaRequest.js';
import { invalidate } from '../utils/cache.js';
import { K } from '../utils/cacheKeys.js';
import { isEpisodeEditingUnlocked } from '../utils/EpisodeEditingProgress.js';

export async function apiStartEpisodeEditing(projectId, episodeId, baseRevision) {
  if (!projectId || !episodeId) throw new Error('请先选择分集');
  const episode = await writeDrama(`/api/v1/drama-episodes/${dramaId(episodeId)}/start-edit`, 'POST', dramaWriteVersion(baseRevision));
  if (episode?.id !== episodeId || episode.projectId !== projectId || !isEpisodeEditingUnlocked(episode)) {
    throw new Error('服务器未确认该分集的剪辑状态，请刷新后重试');
  }
  invalidate(K.episodes(projectId));
  invalidate(K.projectOverview(projectId));
  return episode;
}
