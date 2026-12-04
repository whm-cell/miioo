import { dramaEpisodePath, dramaId, dramaRevision, readDrama, writeDrama } from './dramaRequest.js';

const jianyingPath = episodeId => `${dramaEpisodePath(episodeId)}/jianying-exports`;

export function apiCreateDramaJianyingExport(episodeId, { requestId, baseRevision, compositionId, signal }) {
  return writeDrama(jianyingPath(episodeId), 'POST', {
    requestId: dramaId(requestId), format: 'jypack',
    compositionId: compositionId === undefined ? undefined : dramaId(compositionId),
    baseRevision: baseRevision === undefined ? undefined : dramaRevision(baseRevision),
  }, signal);
}

export function apiGetDramaJianyingExport(episodeId, exportId, { signal } = {}) {
  return readDrama(`${jianyingPath(episodeId)}/${dramaId(exportId)}`, {}, signal);
}
