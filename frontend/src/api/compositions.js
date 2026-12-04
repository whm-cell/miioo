import { dramaEpisodePath, dramaId, dramaItems, dramaWriteVersion, readDrama, writeDrama } from './dramaRequest.js';
import { invalidate } from '../utils/cache.js';
import { K, MEDIUM } from '../utils/cacheKeys.js';
import {
  readDramaCompositionTimeline, readDramaCompositionTracks, serializeDramaCompositionTimeline, serializeDramaCompositionTracks,
} from '../utils/DramaCompositionTimeline.js';

const episodeCompositions = episodeId => `${dramaEpisodePath(episodeId)}/compositions`;
const compositionPath = id => `/api/v1/drama-compositions/${dramaId(id)}`;

export function normalizeComposition(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const composition = {
    ...raw,
    id: raw.id ?? null,
    episodeId: raw.episodeId ?? raw.episode_id ?? null,
    name: raw.name ?? '',
    libraryAssetIds: raw.libraryAssetIds ?? raw.library_asset_ids ?? [],
    resolution: raw.resolution ?? '',
    aspectRatio: raw.aspectRatio ?? raw.aspect_ratio ?? '',
    status: raw.status ?? '',
    outputUrl: raw.outputUrl ?? raw.output_url ?? null,
    taskId: raw.taskId ?? raw.task_id ?? null,
    createdAt: raw.createdAt ?? raw.created_at ?? null,
    updatedAt: raw.updatedAt ?? raw.updated_at ?? null,
  };
  return { ...composition,
    timeline: readDramaCompositionTimeline(raw.timeline ?? [], composition),
    trackSettings: readDramaCompositionTracks(raw.trackSettings ?? raw.track_settings ?? {}),
  };
}

export function invalidateCompositionDependents(projectId) {
  invalidate(K.projectAssets(projectId), MEDIUM.CONTENT);
  invalidate(K.projectOverview(projectId));
}

export function buildCompositionBody({ name, timeline, resolution, aspectRatio, libraryAssetIds, trackSettings, subtitleStyle }) {
  return { name, resolution, aspectRatio,
    timeline: timeline === undefined ? undefined : serializeDramaCompositionTimeline(timeline, { resolution, aspectRatio }),
    libraryAssetIds: libraryAssetIds === undefined ? undefined : [...new Set(libraryAssetIds)].map(dramaId),
    trackSettings: trackSettings === undefined ? undefined : serializeDramaCompositionTracks(trackSettings),
    subtitleStyle,
  };
}

function belongsToProject(projectId, item, episodeId, compositionId) {
  if (item?.projectId !== projectId || (episodeId && item.episodeId !== episodeId) || (compositionId && item.id !== compositionId)) {
    throw new Error('剪辑草稿不属于当前项目或分集');
  }
  dramaId(item.id);
  return normalizeComposition(item);
}

export async function apiGetCompositions(projectId, episodeId, { signal } = {}) {
  const list = dramaItems(await readDrama(episodeCompositions(episodeId), {}, signal));
  return list.map(item => belongsToProject(projectId, item, episodeId));
}

export async function apiGetComposition(projectId, compositionId, { signal } = {}) {
  return belongsToProject(projectId, await readDrama(compositionPath(compositionId), {}, signal), undefined, compositionId);
}

export async function apiCreateComposition(projectId, { episodeId, name, resolution, aspectRatio, requestId = crypto.randomUUID(), signal }) {
  const row = await writeDrama(episodeCompositions(episodeId), 'POST', { requestId: dramaId(requestId), name, resolution, aspectRatio }, signal);
  invalidateCompositionDependents(projectId);
  return belongsToProject(projectId, row, episodeId);
}

export async function apiUpdateComposition(projectId, compositionId, { requestId, baseRevision, signal, ...options }) {
  const row = await writeDrama(compositionPath(compositionId), 'PATCH', {
    ...dramaWriteVersion(baseRevision, requestId), ...buildCompositionBody(options),
  }, signal);
  invalidateCompositionDependents(projectId);
  return belongsToProject(projectId, row, undefined, compositionId);
}

export async function apiCopyComposition(projectId, compositionId, { requestId, baseRevision, name, signal }) {
  const row = await writeDrama(`${compositionPath(compositionId)}/copies`, 'POST', { ...dramaWriteVersion(baseRevision, requestId), name }, signal);
  invalidateCompositionDependents(projectId);
  return belongsToProject(projectId, row);
}

export async function apiDeleteComposition(projectId, compositionId, { requestId, baseRevision, signal }) {
  const row = await writeDrama(compositionPath(compositionId), 'DELETE', dramaWriteVersion(baseRevision, requestId), signal);
  invalidateCompositionDependents(projectId);
  return row;
}

export function apiRenderComposition(compositionId, { requestId, baseRevision, signal }) {
  return writeDrama(`${compositionPath(compositionId)}/renders`, 'POST', dramaWriteVersion(baseRevision, requestId), signal);
}

export function apiGetCompositionRender(compositionId, renderId, { signal } = {}) {
  return readDrama(`${compositionPath(compositionId)}/renders/${dramaId(renderId)}`, {}, signal);
}
