import { BASE_UPLOAD_POLICY, fileContentType, formatMimeLabel } from '../utils/MediaInputFormats.js';
import { assertAuthSessionGeneration, getAuthRequestSignal, getAuthSessionGeneration, requestJson } from './request.js';

const LIBRARY = '/api/v1/personal-library';
const HISTORY = '/api/v1/asset-history';
const RECYCLE_BIN = '/api/v1/recycle-bin';
const SELECTION_LIMIT = 200;
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function uuid(value) {
  if (typeof value !== 'string' || !UUID_V4.test(value)) throw new Error('资产编号必须是有效的 UUID v4');
  return value.toLowerCase();
}

function selection(values) {
  if (!Array.isArray(values) || values.length < 1 || values.length > SELECTION_LIMIT) {
    throw new Error('一次请选择 1–200 项');
  }
  return values;
}

function selectedIds(values) {
  const ids = selection(values).map(uuid);
  if (new Set(ids).size !== ids.length) throw new Error('请移除重复选择的条目');
  return ids;
}

function read(path, query, signal) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value != null) params.set(key, value);
  }
  return requestJson(params.size ? `${path}?${params}` : path, { signal });
}

function write(path, body, signal, method = 'POST') {
  return requestJson(path, { method, body, signal });
}

function resolvedPreview(entry) {
  const { assetId, materialId, available, previewUnavailable } = entry;
  const identity = materialId ? { materialId } : { assetId };
  if (!available || previewUnavailable) {
    return { ...identity, available, ...(materialId && available ? { previewUnavailable } : {}) };
  }
  return {
    ...identity,
    ...(materialId ? { assetId, previewUnavailable } : {}),
    available,
    contentType: entry.contentType,
    size: entry.size,
    originalUrl: entry.originalUrl,
    downloadUrl: entry.downloadUrl,
    thumbnailUrl: entry.thumbnailUrl,
    posterUrl: entry.posterUrl,
    previewVideoUrl: entry.previewVideoUrl,
    hlsUrl: entry.hlsUrl,
    width: entry.width,
    height: entry.height,
    durationSeconds: entry.durationSeconds,
    transcript: entry.transcript,
    expiresIn: entry.expiresIn,
  };
}

export async function resolveAssets({ assetIds = [], materialIds = [], canvasId, dramaProjectId, historyId, signal, onBatchStart } = {}) {
  if (!Array.isArray(assetIds) || !Array.isArray(materialIds)) throw new Error('资产与素材编号必须为数组');
  const assets = [...new Set(assetIds.map(uuid))];
  const materials = [...new Set(materialIds.map(uuid))];
  const scopes = Object.entries({ canvasId, dramaProjectId, historyId })
    .filter(([, value]) => value !== undefined);
  if (scopes.length > 1) throw new Error('一次只能使用一个资产读取上下文');
  const context = Object.fromEntries(scopes.map(([key, value]) => [key, uuid(value)]));
  const total = assets.length + materials.length;
  if (!total) throw new Error('请选择需要解析的资产或素材');
  const generation = getAuthSessionGeneration();
  const requestSignal = getAuthRequestSignal(signal);
  const resolved = { assets: [], materials: [] };
  for (let offset = 0; offset < total; offset += SELECTION_LIMIT) {
    assertAuthSessionGeneration(generation);
    const end = offset + SELECTION_LIMIT;
    const body = {
      assetIds: assets.slice(offset, end),
      materialIds: materials.slice(Math.max(0, offset - assets.length), Math.max(0, end - assets.length)),
      ...context,
    };
    onBatchStart?.(body.assetIds, body.materialIds);
    const batch = await write('/api/v1/assets/resolve', body, requestSignal);
    resolved.assets.push(...batch.assets.map(resolvedPreview));
    resolved.materials.push(...batch.materials.map(resolvedPreview));
  }
  return resolved;
}

export function apiListAssetHistory({ mediaType, source, cursor, limit, signal } = {}) {
  return read(HISTORY, { mediaType, source, cursor, limit }, signal);
}

export function apiDeleteAssetHistory({ requestId = crypto.randomUUID(), historyIds, signal }) {
  return write(`${HISTORY}/deletions`, { requestId: uuid(requestId), historyIds: selectedIds(historyIds) }, signal);
}

export function apiClearAssetHistory({ requestId = crypto.randomUUID(), mediaType, signal }) {
  return write(`${HISTORY}/clear`, { requestId: uuid(requestId), source: 'workbench', mediaType }, signal);
}

export function apiListPersonalLibraryNodes({ folderId, cursor, limit, signal } = {}) {
  return read(`${LIBRARY}/nodes`, { folderId: folderId == null ? undefined : uuid(folderId), cursor, limit }, signal);
}

export function apiGetPersonalLibraryFolder(folderId, { signal } = {}) {
  return read(`${LIBRARY}/folders/${uuid(folderId)}`, {}, signal);
}

export function apiCreatePersonalLibraryFolder({ parentId, name, signal }) {
  return write(`${LIBRARY}/folders`, { parentId: parentId == null ? parentId : uuid(parentId), name }, signal);
}

export function apiRenamePersonalLibraryFolder(folderId, { name, baseRevision, signal }) {
  return write(`${LIBRARY}/folders/${uuid(folderId)}`, { name, baseRevision }, signal, 'PATCH');
}

export function apiRenamePersonalLibraryItem(libraryItemId, { name, baseRevision, signal }) {
  return write(`${LIBRARY}/items/${uuid(libraryItemId)}`, { name, baseRevision }, signal, 'PATCH');
}

function changeLibraryTree(action, { requestId = crypto.randomUUID(), targetFolderId, items, signal }) {
  return write(`${LIBRARY}/${action}`, {
    requestId: uuid(requestId),
    targetFolderId: targetFolderId == null ? targetFolderId : uuid(targetFolderId),
    items: selection(items),
  }, signal);
}

export function apiMovePersonalLibraryNodes(options) {
  return changeLibraryTree('moves', options);
}

export function apiCopyPersonalLibraryNodes(options) {
  return changeLibraryTree('copies', options);
}

export function apiDeletePersonalLibraryNodes({ requestId = crypto.randomUUID(), items, signal }) {
  return changeLibraryTree('deletions', { requestId, items, signal });
}

export function apiSavePersonalLibraryItems({ requestId = crypto.randomUUID(), targetFolderId, sources, signal }) {
  return write(`${LIBRARY}/saves`, {
    requestId: uuid(requestId),
    targetFolderId: targetFolderId == null ? targetFolderId : uuid(targetFolderId),
    sources: selection(sources),
  }, signal);
}

export function apiSearchPersonalLibrary({ q, cursor, limit, signal }) {
  return read(`${LIBRARY}/search`, { q, cursor, limit }, signal);
}

export function apiGetPersonalLibraryUploadPolicy({ signal } = {}) {
  return read(`${LIBRARY}/upload-policy`, {}, signal);
}

export function personalLibraryUploadMetadata(file, policy = BASE_UPLOAD_POLICY) {
  if (!file.name.isWellFormed() || /[\p{Cc}/\\]/u.test(file.name)) throw new Error('文件名称无效');
  const filename = file.name.trim();
  if (!policy?.items?.length || !Number.isInteger(policy.maxBytes)) throw new Error('上传策略不可用，请重新获取');
  const contentType = fileContentType(file, policy.items);
  if (!contentType) {
    const labels = policy.items.map(item => formatMimeLabel(item.contentType));
    throw new Error(`文件格式或扩展名不匹配，支持 ${labels.join('、')}`);
  }
  const limit = Math.min(policy.maxBytes, BASE_UPLOAD_POLICY.maxBytes);
  if (!Number.isInteger(file.size) || file.size < 1 || file.size > limit) {
    const maximum = limit % 1048576 === 0 ? `${limit / 1048576} MiB` : `${limit} 字节`;
    throw new Error(`文件大小须为 1 字节至 ${maximum}`);
  }
  if (new TextEncoder().encode(filename).length > 255) {
    throw new Error('文件名称无效');
  }
  return { filename, contentType, size: file.size };
}

export async function apiStartPersonalLibraryUploads({ targetFolderId, files, policy, signal }) {
  if (!Array.isArray(files) || !files.length || files.length > 20) throw new Error('一次请选择 1–20 个文件');
  return write(`${LIBRARY}/uploads`, {
    targetFolderId: targetFolderId == null ? targetFolderId : uuid(targetFolderId),
    files: files.map(file => personalLibraryUploadMetadata(file, policy)),
  }, signal);
}

export async function putPersonalLibraryUpload(file, { uploadUrl, uploadHeaders }, { signal, onProgress, policy } = {}) {
  const { contentType } = personalLibraryUploadMetadata(file, policy);
  const generation = getAuthSessionGeneration();
  const uploadSignal = getAuthRequestSignal(signal);
  const body = file.type === contentType ? file : file.slice(0, file.size, contentType);
  assertAuthSessionGeneration(generation);
  uploadSignal.throwIfAborted();
  let status;
  if (onProgress) {
    status = await new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      const abort = () => xhr.abort();
      const settle = (finish, value) => {
        uploadSignal.removeEventListener('abort', abort);
        finish(value);
      };
      xhr.upload.onprogress = ({ loaded }) => {
        if (!uploadSignal.aborted) onProgress({ loaded, total: file.size });
      };
      xhr.onload = () => settle(resolve, xhr.status);
      xhr.onerror = () => settle(reject, new Error('文件上传失败，请检查网络连接'));
      xhr.onabort = () => settle(reject, uploadSignal.reason ?? new DOMException('上传已中止', 'AbortError'));
      try {
        xhr.open('PUT', uploadUrl);
        xhr.withCredentials = false;
        for (const [name, value] of Object.entries(uploadHeaders ?? {})) xhr.setRequestHeader(name, value);
        uploadSignal.addEventListener('abort', abort, { once: true });
        xhr.send(body);
      } catch (error) {
        settle(reject, error);
      }
    });
  } else {
    const response = await fetch(uploadUrl, { method: 'PUT', credentials: 'omit', headers: uploadHeaders, body, signal: uploadSignal });
    status = response.status;
  }
  uploadSignal.throwIfAborted();
  assertAuthSessionGeneration(generation);
  if (status < 200 || status >= 300) throw Object.assign(new Error(`文件上传失败（${status}）`), { status });
}

export function apiCompletePersonalLibraryUpload(assetId, { signal } = {}) {
  return write(`${LIBRARY}/uploads/${uuid(assetId)}/complete`, {}, signal);
}

export function apiCancelPersonalLibraryUpload(assetId, { signal } = {}) {
  return write(`${LIBRARY}/uploads/${uuid(assetId)}`, undefined, signal, 'DELETE');
}

export function apiListRecycleBin({ cursor, limit, signal } = {}) {
  return read(RECYCLE_BIN, { cursor, limit }, signal);
}

export function apiRestoreRecycleBatches({ requestId = crypto.randomUUID(), batchIds, signal }) {
  return write(`${RECYCLE_BIN}/restores`, { requestId: uuid(requestId), batchIds: selectedIds(batchIds) }, signal);
}

export function apiPurgeRecycleBatches({ requestId = crypto.randomUUID(), batchIds, signal }) {
  return write(`${RECYCLE_BIN}/purges`, { requestId: uuid(requestId), batchIds: selectedIds(batchIds) }, signal);
}

export function apiEmptyRecycleBin({ requestId = crypto.randomUUID(), signal } = {}) {
  return write(`${RECYCLE_BIN}/empty`, { requestId: uuid(requestId) }, signal);
}

export function apiImportNewCanvasProject(input) {
  if (Object.hasOwn(input, 'targetProjectId')) throw new Error('素材只能添加到新画布项目');
  const { requestId = crypto.randomUUID(), projectName, items, signal } = input;
  const ids = new Set();
  const entries = selection(items).map(({ type, historyId, libraryItemId }) => {
    if (type !== 'history' && type !== 'libraryItem') throw new Error('画布导入来源无效');
    const id = uuid(type === 'history' ? historyId : libraryItemId);
    if (ids.has(id)) throw new Error('请移除重复选择的条目');
    ids.add(id);
    return type === 'history' ? { type, historyId: id } : { type, libraryItemId: id };
  });
  return write('/api/v1/canvas-project-imports', { requestId: uuid(requestId), projectName, items: entries }, signal);
}
