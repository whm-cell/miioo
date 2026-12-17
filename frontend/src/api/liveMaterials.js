import { apiUpdateSubject } from './subject.js';
import { assertAuthSessionGeneration, getAuthSessionGeneration, getAuthSessionUserId, requestJson } from './request.js';
import { uploadAssetToCos } from './assets.js';
import { validateSeedanceMaterialFile } from '../utils/SeedanceMaterialFile.js';
import { resolvePublicErrorMessage } from '../utils/ProviderModelMessages.js';

const BASE = '/api/v1/materials';
const LOCAL_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const GROUP_STATES = ['creating', 'ready', 'unknown', 'deleting', 'deleted', 'failed'];
const MATERIAL_STATES = ['registering', 'processing', 'active', 'rejected', 'unknown', 'deleting', 'deleted', 'failed'];
const AUTH_STATES = ['creating', 'pending', 'verifying', 'completed', 'failed', 'expired', 'unknown'];
const OPERATION_KINDS = ['create_group', 'register_material', 'delete_material_upstream', 'delete_group_upstream'];

const isLocalId = id => typeof id === 'string' && LOCAL_ID.test(id);

function localId(id) {
  if (!isLocalId(id)) throw new Error('缺少有效的本地素材库编号');
  return id;
}

const groupPath = id => `${BASE}/groups/${localId(id)}`;
const itemPath = id => `${BASE}/items/${localId(id)}`;
const sessionPath = id => `${BASE}/auth-sessions/${localId(id)}`;
const send = (path, method, body, signal) => requestMaterial(path, { method, body, signal });

function operationMessage(code, message) {
  return resolvePublicErrorMessage({
    code, message, fallback: '素材操作失败',
    overrides: {
      UPSTREAM_REJECTED: '服务商拒绝了本次操作，请检查账号配置和素材',
      MATERIAL_BUSY: '素材正在处理中，请稍后再试',
      MATERIAL_GROUP_NOT_READY: '素材组尚未就绪，请核对素材组状态',
      MATERIAL_NOT_FOUND: '认证素材不存在或已移除，请重新选择',
      REVISION_CONFLICT: '素材信息已变化，请刷新后再试',
    },
  });
}

function requestMaterial(path, options) {
  return requestJson(path, options).catch(error => {
    if (error.code && error.isFallbackMessage) {
      error.message = operationMessage(error.code);
      delete error.isFallbackMessage;
    }
    throw error;
  });
}

function groupView({
  groupId, type, name, authStatus, state, revision, materialCount, coverMaterials, lastSyncedAt, lastSyncStatus, lastSyncErrorCode,
}) {
  localId(groupId);
  if (!['real', 'aigc'].includes(type) || typeof name !== 'string' || !GROUP_STATES.includes(state)
    || !Number.isInteger(revision) || revision < 1 || !Number.isInteger(materialCount) || materialCount < 0
    || !Array.isArray(coverMaterials) || (state !== 'ready' && coverMaterials.length !== 0)
    || coverMaterials.some(cover => !isLocalId(cover?.materialId) || !['image', 'video'].includes(cover.assetType))) {
    throw new Error('素材组响应格式无效');
  }
  return { groupId, type, name, authStatus, state, revision, materialCount, coverMaterials, lastSyncedAt, lastSyncStatus, lastSyncErrorCode };
}

function materialView({ materialId, groupId, sourceAssetId, assetType, name, state, revision, lastSyncedAt, errorCode, errorMessage = null, pollAfterMs }) {
  localId(materialId);
  localId(groupId);
  if (sourceAssetId !== null) localId(sourceAssetId);
  if (!['image', 'video'].includes(assetType) || typeof name !== 'string' || !MATERIAL_STATES.includes(state)
    || (errorMessage !== null && typeof errorMessage !== 'string')
    || !Number.isInteger(revision) || revision < 1 || !Number.isInteger(pollAfterMs) || pollAfterMs < 0) {
    throw new Error('素材响应格式无效');
  }
  return { materialId, groupId, sourceAssetId, assetType, name, state, revision, lastSyncedAt, errorCode, pollAfterMs,
    errorMessage: ['unknown', 'deleted'].includes(state) || errorMessage === errorCode ? null : errorMessage };
}

function sessionView({
  sessionId, state, expiresAt, pollAfterMs, errorCode, errorMessage = null, launchUrl, groupId, originChanged,
}) {
  localId(sessionId);
  if (!AUTH_STATES.includes(state) || !Number.isFinite(Date.parse(expiresAt))
    || (errorMessage !== null && typeof errorMessage !== 'string')
    || !Number.isInteger(pollAfterMs) || pollAfterMs < 0) throw new Error('认证会话响应格式无效');
  if (state === 'completed') localId(groupId);
  if (launchUrl !== undefined) {
    const url = new URL(launchUrl);
    if (url.protocol !== 'https:' || url.pathname !== `${sessionPath(sessionId)}/launch` || url.search
      || url.hash || url.username || url.password || !['pending', 'unknown'].includes(state)) {
      throw new Error('认证二维码地址无效');
    }
  }
  return {
    sessionId, state, expiresAt, pollAfterMs, errorCode, errorMessage, launchUrl, groupId,
    originChanged: state === 'pending' && originChanged === true,
  };
}

function operationView({ operationId, kind, state, resultLocalId, errorCode, errorMessage = null, pollAfterMs }, expectedKind) {
  localId(operationId);
  if (!OPERATION_KINDS.includes(kind) || (expectedKind && kind !== expectedKind)
    || !['creating', 'deleting', 'succeeded', 'failed', 'unknown'].includes(state)
    || (errorMessage !== null && typeof errorMessage !== 'string')
    || !Number.isInteger(pollAfterMs) || pollAfterMs < 0) throw new Error('素材操作响应格式无效');
  if (state === 'succeeded') localId(resultLocalId);
  return { operationId, kind, state, resultLocalId, errorCode, pollAfterMs, errorMessage: state === 'failed' ? errorMessage : null };
}

function checkCursor(nextCursor) {
  if (nextCursor !== null && (typeof nextCursor !== 'string' || !nextCursor)) {
    throw new Error('素材列表游标无效');
  }
}

async function readPage(path, view, { type, cursor, limit, signal }) {
  const params = new URLSearchParams();
  if (type !== undefined) params.set('type', type);
  if (cursor !== undefined) params.set('cursor', cursor);
  if (limit !== undefined) params.set('limit', limit);
  const { items, nextCursor } = await requestMaterial(params.size ? `${path}?${params}` : path, { signal });
  if (!Array.isArray(items)) throw new Error('素材列表响应格式无效');
  checkCursor(nextCursor);
  return { items: items.map(view), nextCursor };
}

async function collectPages(read) {
  const result = [];
  const seen = new Set();
  let cursor;
  do {
    const page = await read(cursor);
    result.push(...page.items);
    cursor = page.nextCursor;
    if (seen.has(cursor)) throw new Error('素材列表游标重复');
    seen.add(cursor);
  } while (cursor !== null);
  return result;
}

export function isMaterialAuthConfigRejection(error) {
  return (error.status === 409 && ['MATERIAL_AUTH_DISABLED', 'MATERIAL_AUTH_UNAVAILABLE'].includes(error.code))
    || (error.status === 404 && error.code === 'NOT_FOUND');
}

export async function apiCreateLiveMaterialAuthSession({ requestId = crypto.randomUUID(), signal } = {}) {
  try {
    // 认证会话保留配置拒绝以及扫码页读取、复核各自的专属提示。
    return sessionView(await requestJson(`${BASE}/auth-sessions`, {
      method: 'POST', signal, body: { requestId: localId(requestId), source: 'materials', returnTarget: 'materials' },
    }));
  } catch (error) {
    if (isMaterialAuthConfigRejection(error)) {
      error.message = error.code === 'MATERIAL_AUTH_UNAVAILABLE'
        ? '真人认证暂不可用，请联系管理员检查服务配置。'
        : '真人认证暂未开启，请联系管理员。';
    }
    throw error;
  }
}

export async function apiGetLiveMaterialAuthSessionStatus(sessionId, { signal } = {}) {
  const view = sessionView(await requestJson(sessionPath(sessionId), { signal }));
  if (view.sessionId !== sessionId) throw new Error('认证会话编号不匹配');
  return view;
}

export async function apiRefreshLiveMaterialAuthSession(sessionId, { signal } = {}) {
  const view = sessionView(await requestJson(`${sessionPath(sessionId)}/refresh`, { method: 'POST', body: {}, signal }));
  if (view.sessionId !== sessionId) throw new Error('认证会话编号不匹配');
  return view;
}

export async function apiCreateAigcMaterialGroup({ name, requestId = crypto.randomUUID(), signal }) {
  const { group, operation } = await send(`${BASE}/groups`, 'POST', {
    requestId: localId(requestId), type: 'aigc', name,
  }, signal);
  return { group: group === undefined ? undefined : groupView(group), operation: operationView(operation, 'create_group') };
}

export async function createReadyAigcMaterialGroup(name, { signal } = {}) {
  const key = `mio:material-group-create:${JSON.stringify([getAuthSessionUserId() ?? getAuthSessionGeneration(), name])}`;
  const draft = loadMaterialDraft(key) ?? { requestId: crypto.randomUUID() };
  saveMaterialDraft(key, draft);
  try {
    let group;
    if (!draft.operation) {
      const result = await apiCreateAigcMaterialGroup({ name, requestId: draft.requestId, signal });
      draft.operation = result.operation;
      saveMaterialDraft(key, draft);
      group = result.group;
    }
    const groupId = await waitForLiveMaterialOperation(draft.operation, { signal });
    const confirmed = group ?? await apiGetLiveMaterialGroup(groupId, { signal });
    if (confirmed.groupId !== groupId || confirmed.type !== 'aigc' || confirmed.state !== 'ready') {
      throw new Error('新建素材组的状态未确认');
    }
    saveMaterialDraft(key, null);
    return confirmed;
  } catch (error) {
    if (error.operationState === 'failed') saveMaterialDraft(key, null);
    throw error;
  }
}

export function apiListMaterialGroups({ type, signal } = {}) {
  return collectPages(cursor => readPage(`${BASE}/groups`, groupView, { type, cursor, signal }));
}

export async function apiGetLiveMaterialGroup(groupId, { signal } = {}) {
  return groupView(await requestMaterial(groupPath(groupId), { signal }));
}

export async function apiUpdateLiveMaterialGroup(groupId, { revision, name, signal }) {
  return groupView(await send(groupPath(groupId), 'PATCH', { revision, name }, signal));
}

export async function apiSyncLiveMaterialGroup(groupId, { signal } = {}) {
  let group;
  await collectPages(async cursor => {
    const result = await send(`${groupPath(groupId)}/sync`, 'POST', cursor === undefined ? {} : { cursor }, signal);
    group = groupView(result.group);
    checkCursor(result.nextCursor);
    return { items: [], nextCursor: result.nextCursor };
  });
  return group;
}

export function apiListLiveMaterialAssets(groupId, { limit, signal } = {}) {
  const path = `${groupPath(groupId)}/materials`;
  if (limit !== undefined) return readPage(path, materialView, { limit, signal }).then(page => page.items);
  return collectPages(cursor => readPage(path, materialView, { cursor, signal }));
}

export async function apiGetLiveMaterialAsset(materialId, { signal } = {}) {
  return materialView(await requestMaterial(itemPath(materialId), { signal }));
}

export async function apiRefreshLiveMaterialAsset(materialId, { signal } = {}) {
  return materialView(await send(`${itemPath(materialId)}/refresh`, 'POST', {}, signal));
}

export async function apiGetLiveMaterialOperation(operationId, { signal } = {}) {
  const view = operationView(await requestMaterial(`${BASE}/operations/${localId(operationId)}`, { signal }));
  if (view.operationId !== operationId) throw new Error('素材操作编号不匹配');
  return view;
}

function wait(ms, signal) {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const timer = setTimeout(() => { signal?.removeEventListener('abort', abort); resolve(); }, ms);
    const abort = () => { clearTimeout(timer); reject(signal.reason); };
    signal?.addEventListener('abort', abort, { once: true });
  });
}

export async function waitForLiveMaterialReview(material, { groupId, sourceAssetId, signal }) {
  let current = material;
  for (;;) {
    signal?.throwIfAborted();
    if (current.materialId !== material.materialId || current.groupId !== groupId
      || current.sourceAssetId !== sourceAssetId || current.assetType !== 'image') {
      throw new Error('认证回执与原定稿图不符，请核对原素材');
    }
    if (current.state !== 'processing') return current;
    await wait(current.pollAfterMs, signal);
    current = await apiRefreshLiveMaterialAsset(material.materialId, { signal });
  }
}

export async function waitForLiveMaterialOperation(operation, { signal } = {}) {
  let current = operation;
  while (current.state === 'creating' || current.state === 'deleting') {
    await wait(current.pollAfterMs, signal);
    current = await apiGetLiveMaterialOperation(operation.operationId, { signal });
  }
  if (current.state === 'unknown') current = await apiGetLiveMaterialOperation(operation.operationId, { signal });
  if (current.state !== 'succeeded') {
    const message = current.state === 'failed'
      ? operationMessage(current.errorCode, current.errorMessage)
      : '素材操作结果尚未确认，请核对原操作';
    throw Object.assign(new Error(message), {
      code: current.errorCode, operationId: current.operationId, operationState: current.state,
    });
  }
  return current.resultLocalId;
}

const registrationQueues = new Map();
const activeUploads = new Map();
const materialDrafts = new Map();

async function registrationKey(groupId, file, sourceAssetId, name, owner) {
  if (sourceAssetId !== undefined) return `mio:material-upload:${JSON.stringify([owner, groupId, localId(sourceAssetId), name])}`;
  const validation = validateSeedanceMaterialFile(file);
  if (validation.error) throw new Error(validation.error);
  const hash = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
  const digest = Array.from(new Uint8Array(hash), value => value.toString(16).padStart(2, '0')).join('');
  return `mio:material-upload:${JSON.stringify([owner, groupId, digest, file.type, file.name, name])}`;
}

function loadMaterialDraft(key) {
  if (materialDrafts.has(key)) return materialDrafts.get(key);
  try { return JSON.parse(sessionStorage.getItem(key)); } catch { return null; }
}

function saveMaterialDraft(key, registration) {
  if (registration) materialDrafts.set(key, registration);
  else materialDrafts.delete(key);
  try {
    if (registration) sessionStorage.setItem(key, JSON.stringify(registration));
    else sessionStorage.removeItem(key);
  } catch { /* The original registration can still be resumed in this page. */ }
}

async function uploadAndRegister(groupId, file, { key, sourceAssetId, name, signal, generation }) {
  const path = `${groupPath(groupId)}/materials`;
  const registration = loadMaterialDraft(key) ?? { requestId: crypto.randomUUID(), assetId: sourceAssetId };
  if (!registration.assetId) {
    const uploaded = await uploadAssetToCos(file, { signal });
    if (uploaded.status !== 'ready') throw new Error('上传原件尚未完成登记');
    registration.assetId = localId(uploaded.assetId);
  }
  saveMaterialDraft(key, registration);

  const register = async () => {
    signal?.throwIfAborted();
    assertAuthSessionGeneration(generation);
    if (!registration.operation) {
      const { material, operation } = await send(path, 'POST', {
        requestId: localId(registration.requestId), assetId: localId(registration.assetId), name,
      }, signal);
      registration.operation = operationView(operation, 'register_material');
      saveMaterialDraft(key, registration);
      if (material !== undefined && registration.operation.state === 'succeeded') return materialView(material);
    }
    const materialId = await waitForLiveMaterialOperation(registration.operation, { signal });
    return apiGetLiveMaterialAsset(materialId, { signal });
  };
  const queued = (registrationQueues.get(groupId) ?? Promise.resolve()).then(register, register);
  registrationQueues.set(groupId, queued);
  try {
    const material = await queued;
    saveMaterialDraft(key, null);
    return material;
  } catch (error) {
    if (error.operationState === 'failed') saveMaterialDraft(key, null);
    throw error;
  } finally {
    if (registrationQueues.get(groupId) === queued) registrationQueues.delete(groupId);
  }
}

export async function apiUploadLiveMaterialAsset(groupId, file, { name = file?.name, sourceAssetId, signal } = {}) {
  const generation = getAuthSessionGeneration();
  const owner = getAuthSessionUserId() ?? generation;
  const key = await registrationKey(localId(groupId), file, sourceAssetId, name, owner);
  signal?.throwIfAborted();
  assertAuthSessionGeneration(generation);
  if (activeUploads.has(key)) return activeUploads.get(key);
  const work = uploadAndRegister(groupId, file, { key, sourceAssetId, name, signal, generation });
  activeUploads.set(key, work);
  try {
    return await work;
  } finally {
    activeUploads.delete(key);
  }
}

export async function apiDeleteLiveMaterialAsset(materialId, { revision, signal }) {
  const { material } = await send(`${itemPath(materialId)}/delete`, 'POST', {
    requestId: crypto.randomUUID(), revision, scope: 'local',
  }, signal);
  const deleted = materialView(material);
  if (deleted.materialId !== materialId || deleted.state !== 'deleted') throw new Error('素材删除结果未确认');
  return deleted;
}

export async function apiDeleteLiveMaterialGroup(groupId, { revision, signal }) {
  const { group } = await send(`${groupPath(groupId)}/delete`, 'POST', {
    requestId: crypto.randomUUID(), revision, scope: 'local',
  }, signal);
  const deleted = groupView(group);
  if (deleted.groupId !== groupId || deleted.state !== 'deleted') throw new Error('素材组删除结果未确认');
  return deleted;
}

export async function apiResolveLiveMaterialPreviews(materialIds, { signal } = {}) {
  const ids = [...new Set(materialIds.map(localId))];
  const result = new Map();
  for (let offset = 0; offset < ids.length; offset += 200) {
    const batch = ids.slice(offset, offset + 200);
    const { assets, materials } = await send('/api/v1/assets/resolve', 'POST', { assetIds: [], materialIds: batch }, signal);
    if (!Array.isArray(assets) || assets.length !== 0 || !Array.isArray(materials) || materials.length !== batch.length) {
      throw new Error('认证素材预览响应格式无效');
    }
    materials.forEach(({ materialId, available, previewUnavailable, originalUrl, thumbnailUrl, posterUrl, previewVideoUrl }, index) => {
      if (materialId !== batch[index] || typeof available !== 'boolean'
        || (available && typeof previewUnavailable !== 'boolean')) throw new Error('认证素材预览响应格式无效');
      result.set(materialId, available && !previewUnavailable
        ? { available, previewUnavailable, originalUrl, thumbnailUrl, posterUrl, previewVideoUrl }
        : { available, previewUnavailable: true });
    });
  }
  return result;
}

export async function apiAddLiveMaterialPreviews(items, { signal } = {}) {
  const previews = await apiResolveLiveMaterialPreviews(
    items.filter(item => item.state === 'active').map(item => item.materialId), { signal },
  );
  return items.map(item => ({ ...item, preview: previews.get(item.materialId) ?? null }));
}

export async function apiReadLiveMaterialAssets(groupId, options) {
  const items = await apiListLiveMaterialAssets(groupId, options);
  return apiAddLiveMaterialPreviews(items, options);
}

export async function apiReadLiveMaterialCovers(groupId, { signal } = {}) {
  const items = await apiReadLiveMaterialAssets(groupId, { limit: 2, signal });
  return items.flatMap(({ assetType, preview }) => {
    if (!preview?.originalUrl) return [];
    if (assetType === 'video') {
      return [{ url: preview.previewVideoUrl ?? preview.originalUrl, type: 'video', posterUrl: preview.posterUrl }];
    }
    return [{ url: preview.thumbnailUrl ?? preview.originalUrl, type: 'image' }];
  });
}

export async function apiGetLiveMaterialPreview(materialId, { signal } = {}) {
  const asset = await apiGetLiveMaterialAsset(materialId, { signal });
  const previews = await apiResolveLiveMaterialPreviews([materialId], { signal });
  const preview = previews.get(materialId);
  return { asset, previewUrl: preview.originalUrl ?? null };
}

export async function resolveLiveMaterialReference(src, { materialId, signal } = {}) {
  if (!materialId) return typeof src === 'string' && !src.startsWith('asset://') ? src : null;
  const previews = await apiResolveLiveMaterialPreviews([materialId], { signal });
  return previews.get(materialId).originalUrl ?? null;
}

// W6a still uses the old subject menu. Only its group choice can be read from Mio.
export async function apiListLiveMaterialGroups({ includeAigc = false, ...options } = {}) {
  const groups = await apiListMaterialGroups({ ...options, type: includeAigc ? undefined : 'real' });
  return groups.filter(group => group.state === 'ready')
    .map(({ groupId, name, type }) => ({ id: groupId, name, type }));
}

export function apiListLiveMaterialSubjectBindings(subjects, { signal } = {}) {
  return Promise.all(subjects.filter(subject => subject.materialId).map(async subject => {
    let material;
    try {
      material = await apiGetLiveMaterialAsset(subject.materialId, { signal });
    } catch (error) {
      if (error.status !== 404) throw error;
    }
    return {
      subjectId: subject.id, materialId: subject.materialId,
      status: material?.state === 'active' && material.assetType === 'image' ? 'approved' : 'failed',
    };
  }));
}

export async function apiBindSubjectFinalAsset(projectId, subjectId, { materialId, baseRevision, signal }) {
  if (materialId !== null) {
    const material = await apiGetLiveMaterialAsset(materialId, { signal });
    if (material.materialId !== materialId || material.state !== 'active' || material.assetType !== 'image') {
      throw new Error('请选择已审核通过的图片素材');
    }
  }
  return apiUpdateSubject(projectId, subjectId, { materialId, baseRevision, signal });
}
