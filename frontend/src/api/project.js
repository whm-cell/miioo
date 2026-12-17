import { getAuthRequestSignal } from './request.js';
import { readResponseBlobWithProgress } from '../utils/responseBlobProgress.js';
import { uploadAssetToCos } from './assets.js';
import { resolveAssets } from './AssetLibrary.js';
import { resolveDramaPreviews } from './DramaMediaCache.js';
import {
  dramaId, dramaItems, dramaProjectPath, dramaRevision, dramaWriteVersion,
  followDramaWork, readDrama, writeDrama,
} from './dramaRequest.js';

export { apiGetVisualStyles, apiCreateUserStyle, apiUpdateUserStyle, apiDeleteUserStyle } from './user-styles.js';

const PROJECTS = '/api/v1/drama-projects';

export async function apiUploadProjectCover(file, { signal } = {}) {
  const asset = await uploadAssetToCos(file, { signal });
  if (asset.status !== 'ready') throw new Error('封面文件尚未完成登记');
  return dramaId(asset.assetId);
}

export function apiGetProjects({ q, status, limit, cursor, signal } = {}) {
  return readDrama(PROJECTS, { q, status, limit, cursor }, signal);
}

export async function apiGetWorkflowProjects({ isCurrent = () => true, signal } = {}) {
  const projects = new Map();
  const seenCursors = new Set();
  let cursor;
  do {
    if (!isCurrent()) return [];
    const page = await apiGetProjects({ cursor, limit: 100, signal });
    for (const project of dramaItems(page)) projects.set(dramaId(project.id), project);
    if (page.nextCursor !== null && (typeof page.nextCursor !== 'string' || !page.nextCursor || seenCursors.has(page.nextCursor))) {
      throw new Error('项目列表游标无效');
    }
    cursor = page.nextCursor;
    seenCursors.add(cursor);
  } while (cursor !== null);
  return isCurrent() ? [...projects.values()] : [];
}

export function apiGetProject(projectId, { signal } = {}) {
  return readDrama(dramaProjectPath(projectId), {}, signal);
}

export async function getDramaMedia(projectId, assetIds, { signal, reuse = false } = {}) {
  const ids = assetIds.filter(id => id !== null && id !== undefined).map(dramaId);
  if (reuse) return resolveDramaPreviews(dramaId(projectId), ids, signal);
  // 下载是短签，剪辑播放器有自己的失效重签逻辑，两者都需要直接读取。
  if (!ids.length) return new Map();
  const { assets } = await resolveAssets({ assetIds: ids, dramaProjectId: dramaId(projectId), signal });
  return new Map(assets.filter(asset => asset.available).map(asset => [asset.assetId, asset]));
}

export async function resolveProjectCover(project, { signal, reuse = true } = {}) {
  if (!project.coverAssetId) return { ...project, cover: null, coverExpiresAt: null };
  const started = Date.now();
  const media = await getDramaMedia(project.id, [project.coverAssetId], { signal, reuse });
  const cover = media.get(project.coverAssetId);
  return { ...project, cover: cover?.thumbnailUrl || cover?.originalUrl || null,
    coverExpiresAt: started + (cover?.expiresIn ?? 0) * 1000 };
}

// 外部调用仍来自旧分镜页面，转换其展示字段。
export async function apiGetProjectVoiceSettings(projectId) {
  const project = await apiGetProject(projectId);
  return { narrator_voice_id: project.narratorVoiceRef };
}

export async function apiUpdateProjectVoiceSettings(projectId, { narrator_voice_id }) {
  const { revision } = await apiGetProject(projectId);
  return apiUpdateProject(projectId, { baseRevision: revision, narratorVoiceRef: narrator_voice_id });
}

export function apiCreateProject({
  requestId = crypto.randomUUID(), name, description, aspectRatio, creationMode, visualStyle,
  coverAssetId, narratorVoiceRef, language, notes, signal,
}) {
  return writeDrama(PROJECTS, 'POST', {
    requestId: dramaId(requestId), name, description, aspectRatio, creationMode, visualStyle,
    coverAssetId: coverAssetId == null ? coverAssetId : dramaId(coverAssetId), narratorVoiceRef, language, notes,
  }, signal);
}

export function apiUpdateProject(projectId, {
  baseRevision, name, description, aspectRatio, creationMode, visualStyle,
  coverAssetId, narratorVoiceRef, language, notes, signal,
}) {
  return writeDrama(dramaProjectPath(projectId), 'PATCH', {
    baseRevision: dramaRevision(baseRevision), name, description, aspectRatio, creationMode,
    visualStyle, coverAssetId: coverAssetId == null ? coverAssetId : dramaId(coverAssetId), narratorVoiceRef, language, notes,
  }, signal);
}

export function apiCopyProject(projectId, { baseRevision, requestId, name, signal }) {
  return writeDrama(`${dramaProjectPath(projectId)}/copies`, 'POST', {
    ...dramaWriteVersion(baseRevision, requestId), name,
  }, signal);
}

export function apiGetDramaOperation(operationId, { signal } = {}) {
  return readDrama('/api/v1/drama-operations/' + dramaId(operationId), {}, signal);
}

export async function followProjectCopy(accepted, options) {
  const operation = await followDramaWork(accepted, apiGetDramaOperation, { ...options, label: '复制项目' });
  if (operation.projectId !== accepted.projectId) throw new Error('复制结果与目标项目不符');
  return apiGetProject(operation.projectId, options);
}

export function apiDeleteProject(projectId, { baseRevision, signal }) {
  return writeDrama(dramaProjectPath(projectId), 'DELETE', {
    baseRevision: dramaRevision(baseRevision),
  }, signal);
}

export function apiGetProjectOverview(projectId, { signal } = {}) {
  return readDrama(`${dramaProjectPath(projectId)}/overview`, {}, signal);
}

export async function apiDownloadDramaAsset(projectId, assetId, { signal, onProgress } = {}) {
  const requestSignal = getAuthRequestSignal(signal);
  const getDownload = async () => {
    const asset = (await getDramaMedia(projectId, [assetId], { signal: requestSignal })).get(assetId);
    if (!asset?.downloadUrl) throw new Error('文件暂不可下载');
    const url = new URL(asset.downloadUrl);
    if (url.protocol !== 'https:' || url.username || url.password) throw new Error('文件下载地址无效');
    return fetch(url.href, { credentials: 'omit', signal: requestSignal });
  };
  let response = await getDownload();
  if (response.status === 403) {
    await response.body?.cancel();
    response = await getDownload();
  }
  if (!response.ok) throw new Error(`文件下载失败（${response.status}）`);
  return readResponseBlobWithProgress(response, onProgress);
}
