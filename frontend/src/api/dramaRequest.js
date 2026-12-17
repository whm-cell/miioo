import { requestJson } from './request.js';
import { checkSmartUpscaleSize } from '../utils/MediaEditPolicy.js';
import { resolvePublicErrorMessage } from '../utils/ProviderModelMessages.js';

const ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export function dramaId(value) {
  if (typeof value !== 'string' || !ID_PATTERN.test(value)) throw new Error('漫剧资源编号无效');
  return value;
}

export function dramaRevision(value) {
  if (!Number.isSafeInteger(value) || value < 1) throw new Error('请先读取当前修订版本');
  return value;
}

export function dramaModelRef(value) {
  if (typeof value !== 'string' || !value.trim()) throw new Error('请选择可用模型');
  return value;
}

export function dramaSmartUpscaleParameters(parameters, modelRef) {
  if (modelRef !== undefined) throw new Error('智能超清由平台选模，请省略 modelRef');
  if (!parameters || typeof parameters !== 'object' || Array.isArray(parameters)
    || Object.keys(parameters).some(key => key !== 'size' && key !== 'aspect_ratio')) {
    throw new Error('智能超清仅接受画质和图片比例');
  }
  checkSmartUpscaleSize(parameters.size);
  return parameters;
}

export const dramaProjectPath = (projectId) => '/api/v1/drama-projects/' + dramaId(projectId);
export const dramaEpisodePath = (episodeId) => '/api/v1/drama-episodes/' + dramaId(episodeId);
export const dramaSubjectPath = (subjectId) => '/api/v1/drama-subjects/' + dramaId(subjectId);

export function readDrama(path, query = {}, signal) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value != null && value !== '') params.set(key, value);
  }
  return requestJson(params.size ? `${path}?${params}` : path, { signal });
}

export function writeDrama(path, method, body, signal) {
  return requestJson(path, { method, body, signal });
}

export function dramaItems(payload) {
  if (!Array.isArray(payload?.items)) throw new Error('漫剧列表响应格式无效');
  return payload.items;
}

export function dramaWriteVersion(baseRevision, requestId = crypto.randomUUID()) {
  return { baseRevision: dramaRevision(baseRevision), requestId: dramaId(requestId) };
}

export function waitDramaPoll(interval, signal) {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      signal?.removeEventListener('abort', abort);
      resolve();
    }, interval);
    function abort() {
      clearTimeout(timeout);
      reject(signal.reason);
    }
    signal?.addEventListener('abort', abort, { once: true });
  });
}

// 汇总保存首个失败项的快照，其他失败项只能使用自己的错误码与说明。
export function dramaFailureFields(task, item, firstFailure) {
  const first = firstFailure === undefined && item && Array.isArray(task?.output)
    ? task.output.find(row => row.status === 'failed') : firstFailure;
  const aggregate = item && first && first !== item ? null : task;
  return {
    code: item?.errorCode ?? aggregate?.errorCode,
    message: item?.errorMessage ?? aggregate?.errorMessage,
  };
}

export function dramaCompleted(result, label, itemId = result.itemId) {
  if (result.state === 'succeeded') return result;
  if (!['failed', 'conflicted', 'unknown'].includes(result.state)) throw new Error('漫剧任务状态无效');
  const item = result.state === 'failed' && Array.isArray(result.output) && itemId
    ? result.output.find(row => row.status === 'failed' && (row.shotId === itemId || row.subjectId === itemId)) : null;
  const failure = dramaFailureFields(result, item);
  const message = result.state === 'unknown'
    ? `${label}结果待确认，请勿重复提交`
    : result.state === 'conflicted' ? `${label}期间内容已变更，请刷新后检查`
      : resolvePublicErrorMessage({ ...failure, fallback: `${label}失败` });
  throw Object.assign(new Error(message), {
    code: failure.code,
    state: result.state,
    taskTerminal: result.state !== 'unknown',
    result,
  });
}

export async function followDramaWork(initial, read, {
  label, signal, interval = 1200, timeout = 10 * 60 * 1000, maxReadFailures = 3,
} = {}) {
  const id = dramaId(initial.id);
  const deadline = Date.now() + timeout;
  let result = initial;
  let failedReads = 0;
  while (['pending', 'running'].includes(result.state)) {
    if (Date.now() >= deadline) throw new Error(`${label}仍在处理，请稍后查询原任务`);
    await waitDramaPoll(interval, signal);
    try {
      result = await read(id, { signal });
      failedReads = 0;
    } catch (error) {
      signal?.throwIfAborted();
      const temporary = error.isNetworkError || error.status === 429 || error.status >= 500;
      if (!temporary || ++failedReads >= maxReadFailures) throw error;
      continue;
    }
    if (result.id !== id) throw new Error('漫剧任务响应与原编号不符');
  }
  signal?.throwIfAborted();
  return dramaCompleted(result, label);
}
