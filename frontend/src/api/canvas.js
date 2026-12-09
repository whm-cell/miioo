import { apiDeleteAssetHistory } from './AssetLibrary.js';
import { throwResponseError } from './error.js';
import { requestJson } from './request.js';
import { SMART_UPSCALE_SCENE } from '../utils/MediaEditPolicy.js';
import { withSmartUpscaleErrorMessage } from '../utils/ProviderModelMessages.js';

const CANVASES = '/api/v1/canvases';
const SHARES = '/api/v1/canvas-shares';
const segment = encodeURIComponent;

export function readCanvasResource(path, query = {}, signal) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value != null && value !== '') params.set(key, value);
  }
  return requestJson(params.size ? `${path}?${params}` : path, { signal });
}

export function writeCanvasResource(path, method, body, signal) {
  return requestJson(path, { method, body, signal });
}

function canvasPath(canvasId, suffix = '') {
  return `${CANVASES}/${segment(canvasId)}${suffix}`;
}

export function apiListCanvasDocuments({ projectId, limit, cursor, signal }) {
  return readCanvasResource(CANVASES, { projectId, limit, cursor }, signal);
}

export function apiCreateCanvasDocument({ projectId, title, requestId = crypto.randomUUID(), signal }) {
  return writeCanvasResource(CANVASES, 'POST', { requestId, projectId, title }, signal);
}

export function apiReorderCanvasDocuments(projectId, { expectedOrderVersion, canvasIds, requestId = crypto.randomUUID(), signal }) {
  return writeCanvasResource(`/api/v1/canvas-projects/${segment(projectId)}/canvas-order`, 'PUT', {
    requestId, expectedOrderVersion, canvasIds,
  }, signal);
}

export function apiGetCanvasDocument(canvasId, { signal } = {}) {
  return readCanvasResource(canvasPath(canvasId), {}, signal);
}

export function apiUpdateCanvasDocument(canvasId, { baseRevision, title, document, requestId = crypto.randomUUID(), signal }) {
  return writeCanvasResource(canvasPath(canvasId), 'PATCH', { requestId, baseRevision, title, document }, signal);
}

export function apiArchiveCanvasDocument(canvasId, { requestId = crypto.randomUUID(), signal } = {}) {
  return writeCanvasResource(canvasPath(canvasId), 'DELETE', { requestId }, signal);
}

export function apiDuplicateCanvasDocument(canvasId, { requestId = crypto.randomUUID(), signal } = {}) {
  return writeCanvasResource(canvasPath(canvasId, '/copies'), 'POST', { requestId }, signal);
}

export function apiGetCanvasOperation(operationId, { signal } = {}) {
  return readCanvasResource(`/api/v1/canvas-operations/${segment(operationId)}`, {}, signal);
}

export async function waitForCanvasOperation(operationId, { signal, interval = 750, attempts = 160 } = {}) {
  for (let index = 0; index < attempts; index += 1) {
    const operation = await apiGetCanvasOperation(operationId, { signal });
    if (operation.status === 'succeeded') return operation.result;
    if (operation.status === 'failed') {
      throw Object.assign(new Error(operation.errorCode ?? '画布操作失败'), { code: operation.errorCode, operationFailed: true });
    }
    if (index + 1 < attempts) await new Promise((resolve) => setTimeout(resolve, interval));
    signal?.throwIfAborted();
  }
  throw new Error('操作仍在处理，请再次查询');
}

/** Keep the accepted operation across an interrupted read. Retry the same intent if the response was lost. */
export async function completeCanvasOperation(pending, key, start, { signal } = {}) {
  if (!pending.has(key)) pending.set(key, { requestId: crypto.randomUUID() });
  const intent = pending.get(key);
  try {
    if (!intent.operationId) {
      const accepted = await start(intent.requestId);
      intent.operationId = accepted.operationId;
    }
    const result = await waitForCanvasOperation(intent.operationId, { signal });
    pending.delete(key);
    return result;
  } catch (error) {
    if (error.operationFailed || (error.status >= 400 && error.status < 500 && error.status !== 408)) pending.delete(key);
    throw error;
  }
}

export function apiGetCanvasShareStatus(canvasId, { signal } = {}) {
  return readCanvasResource(canvasPath(canvasId, '/share'), {}, signal);
}

export function apiUpdateCanvasShare(canvasId, { enabled, rotate, requestId = crypto.randomUUID(), signal }) {
  return writeCanvasResource(canvasPath(canvasId, '/share'), 'PUT', { requestId, enabled, rotate }, signal);
}

async function readPublicShare(path, signal) {
  const response = await fetch(path, { signal, credentials: 'omit' });
  if (!response.ok) await throwResponseError(response, '读取分享画布失败');
  return response.json();
}

export function apiGetSharedCanvas(token, { signal } = {}) {
  return readPublicShare(`${SHARES}/${segment(token)}`, signal);
}

export function apiGetSharedCanvasAsset(token, assetId, { signal } = {}) {
  return readPublicShare(`${SHARES}/${segment(token)}/assets/${segment(assetId)}`, signal);
}

export function apiImportSharedCanvas(token, { requestId = crypto.randomUUID(), signal } = {}) {
  return writeCanvasResource(`${SHARES}/${segment(token)}/imports`, 'POST', { requestId }, signal);
}

export function apiListCanvasGenerationHistory(canvasId, { mediaType, limit, cursor, signal } = {}) {
  return readCanvasResource(canvasPath(canvasId, '/generation-history'), { mediaType, limit, cursor }, signal);
}

export function apiDeleteCanvasGenerationHistory(historyId, { requestId, signal } = {}) {
  return apiDeleteAssetHistory({ requestId, historyIds: [historyId], signal });
}

function resultsPath(canvasId, nodeId, action = 'results') {
  return canvasPath(canvasId, `/nodes/${segment(nodeId)}/${action}`);
}

export function apiGetCanvasNodeResults(canvasId, nodeId, { signal } = {}) {
  return readCanvasResource(resultsPath(canvasId, nodeId), {}, signal);
}

export function apiCreateCanvasNodeResult(canvasId, nodeId, { expectedOutputVersion, text, assetId, materialId, requestId = crypto.randomUUID(), signal }) {
  return writeCanvasResource(resultsPath(canvasId, nodeId), 'POST', { requestId, expectedOutputVersion, text, assetId, materialId }, signal);
}

export function apiSelectCanvasNodeResult(canvasId, nodeId, { expectedOutputVersion, resultId, requestId = crypto.randomUUID(), signal }) {
  return writeCanvasResource(resultsPath(canvasId, nodeId, 'current-result'), 'PUT', { requestId, expectedOutputVersion, resultId }, signal);
}

export function apiCreateCanvasExecution(canvasId, { nodeId, baseRevision, expectedOutputVersion, operation, modelRef, expectedCapabilitiesVersion, parameters, requestId = crypto.randomUUID(), signal }) {
  if (operation === 'image.edit' && parameters?.maskAssetId !== undefined && modelRef !== undefined) {
    throw new Error('蒙版编辑由平台选模，请省略 modelRef');
  }
  const smartUpscale = operation === SMART_UPSCALE_SCENE;
  if (smartUpscale && modelRef !== undefined) throw new Error('智能超清由平台选模，请省略 modelRef');
  const submitted = writeCanvasResource(canvasPath(canvasId, '/executions'), 'POST', {
    requestId, nodeId, baseRevision, expectedOutputVersion, operation, modelRef, expectedCapabilitiesVersion, parameters,
  }, signal);
  return smartUpscale ? submitted.catch(error => { throw withSmartUpscaleErrorMessage(error); }) : submitted;
}

export function apiListCanvasExecutions(canvasId, { limit, cursor, signal } = {}) {
  return readCanvasResource(canvasPath(canvasId, '/executions'), { limit, cursor }, signal);
}

function executionPath(canvasId, executionId) {
  return canvasPath(canvasId, `/executions/${segment(executionId)}`);
}

export function apiGetCanvasExecution(canvasId, executionId, { signal } = {}) {
  return readCanvasResource(executionPath(canvasId, executionId), {}, signal);
}

export function apiRecoverCanvasExecution(canvasId, executionId, { requestId = crypto.randomUUID(), signal } = {}) {
  return writeCanvasResource(`${executionPath(canvasId, executionId)}/recover`, 'POST', { requestId }, signal);
}

export function apiCancelCanvasExecution(canvasId, executionId, { requestId = crypto.randomUUID(), signal } = {}) {
  return writeCanvasResource(`${executionPath(canvasId, executionId)}/cancel`, 'POST', { requestId }, signal);
}

export function apiGetOwnedCanvasExportAsset(assetId, { signal } = {}) {
  return readCanvasResource(`/api/v1/assets/${segment(assetId)}`, {}, signal);
}
