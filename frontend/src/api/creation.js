import { requestJson } from './request.js';
import { resolveAssets } from './assets.js';
import { apiGetProviderModels } from './config.js';
import { readWorkbenchAsset, uploadWorkbenchMedia } from './WorkbenchUpload.js';
import {
  imageCapabilities, imagePayloadParameters, packVideoReference, pickDefined,
} from '../utils/WorkbenchParameters.js';

const JOB_PATHS = {
  image: '/api/v1/compute/images',
  video: '/api/v1/compute/videos',
  audio: '/api/v1/audio/jobs',
  clone: '/api/v1/audio/jobs',
  media: '/api/v1/compute/media',
};
const ACTIVE = {
  image: ['accepted', 'submitted', 'processing', 'materializing'],
  video: ['accepted', 'submitted', 'processing', 'materializing'],
  audio: ['queued', 'submitted', 'materializing'],
  clone: ['queued', 'submitted', 'materializing'],
  media: ['accepted', 'queued', 'running', 'reconciling', 'cancel_requested'],
};
const MEDIA_ERRORS = {
  VIDEO_MATERIAL_MODE_UNSUPPORTED: '当前视频模式不支持选中的认证素材，请更换模式或素材',
  MATERIAL_NOT_FOUND: '认证素材不存在或已移除，请重新选择',
  MATERIAL_NOT_ACTIVE: '认证素材已失效，请重新认证或更换素材',
  MATERIAL_VERIFICATION_UNAVAILABLE: '暂时无法核验认证素材，请稍后手动重试',
  IMAGE_INPUT_INVALID: '图片参数或参考素材不受当前操作支持。编辑时可移除比例或改用尺寸后再试。',
};
const IMAGE_FIELDS = ['prompt', 'operation', 'size', 'aspect_ratio', 'n', 'async', 'imageAssetId', 'imageAssetIds',
  'maskAssetId', 'geometry', 'quality', 'background', 'moderation', 'output_format', 'output_compression'];
const VIDEO_FIELDS = ['mode', 'prompt', 'ratio', 'resolution', 'durationSeconds', 'generateAudio',
  'audioSetting', 'watermark', 'offPeak', 'firstFrame', 'lastFrame', 'references', 'subjects'];

function post(path, body, signal) {
  return requestJson(path, { method: 'POST', body, signal });
}
function jobPath(type, id) {
  return `${JOB_PATHS[type]}/${encodeURIComponent(id)}`;
}
function assetIdentity({ assetId }) { return { assetId }; }

export function apiSubmitWorkbenchImage({ requestId, modelRef, parameters }, { signal } = {}) {
  const body = pickDefined(parameters, IMAGE_FIELDS);
  if (body.geometry) body.geometry = pickDefined(body.geometry, ['left', 'top', 'right', 'bottom']);
  return post(JOB_PATHS.image, { requestId, modelRef, parameters: body }, signal);
}

export function apiGetWorkbenchVideoCapabilities(modelRef, { signal } = {}) {
  return requestJson(`/api/v1/compute/video-capabilities/${encodeURIComponent(modelRef)}`, { signal });
}

export function apiSubmitWorkbenchVideo({ requestId, modelRef, expectedCapabilitiesVersion, parameters }, { signal } = {}) {
  const body = pickDefined(parameters, VIDEO_FIELDS);
  if (body.firstFrame) body.firstFrame = assetIdentity(body.firstFrame);
  if (body.lastFrame) body.lastFrame = assetIdentity(body.lastFrame);
  if (body.references) body.references = body.references.map(packVideoReference);
  if (body.subjects) body.subjects = body.subjects.map(({ name, images }) => ({ name, images: images.map(assetIdentity) }));
  return post(JOB_PATHS.video, { requestId, modelRef, expectedCapabilitiesVersion, parameters: body }, signal);
}

export function apiSubmitWorkbenchAudio({ requestId, modelRef, voiceRef, text, parameters }, { signal } = {}) {
  const body = { requestId, modelRef, voiceRef, text, mode: 'standard' };
  if (parameters) {
    body.parameters = pickDefined(parameters, ['speed', 'volume', 'pitch', 'format', 'emotion', 'voiceModify']);
    if (body.parameters.voiceModify) {
      body.parameters.voiceModify = pickDefined(body.parameters.voiceModify, ['pitch', 'intensity', 'timbre', 'soundEffects']);
    }
  }
  return post(JOB_PATHS.audio, body, signal);
}

export function apiListWorkbenchAudioModels(operation, { signal } = {}) {
  return requestJson(`/api/v1/audio/models?${new URLSearchParams({ operation })}`, { signal });
}

export function apiListWorkbenchAudioRecords({ before, limit, signal } = {}) {
  const query = new URLSearchParams();
  if (before != null) query.set('before', before);
  if (limit != null) query.set('limit', limit);
  return requestJson(`/api/v1/audio/records${query.size ? '?' + query : ''}`, { signal });
}

export function apiGetWorkbenchAudioRecord(recordId, { signal } = {}) {
  return requestJson(`/api/v1/audio/records/${encodeURIComponent(recordId)}`, { signal });
}

export function apiGetWorkbenchJob(type, id, { signal } = {}) {
  return requestJson(jobPath(type, id), { signal });
}

export function apiRecoverWorkbenchJob(type, id, { signal } = {}) {
  return post(`${jobPath(type, id)}/recover`, {}, signal);
}

export function apiCancelWorkbenchAudio(id, { signal } = {}) {
  return post(`${jobPath('audio', id)}/cancel`, {}, signal);
}

export function apiSubmitWorkbenchMedia({ requestId, operation, inputs, parameters }, { signal } = {}) {
  return post(JOB_PATHS.media, { requestId, operation, inputs: inputs.map(assetIdentity), parameters }, signal);
}

export function readWorkbenchJob(type, job, knownAsync = false) {
  const status = type === 'video' ? job.state : job.status;
  const awaitingImageQuery = type === 'image' && status === 'failed' && job.errorCode === 'IMAGE_QUERY_UNKNOWN';
  // IMAGE_QUERY_UNKNOWN is recorded by the query runner after reserving a query against a persisted upstream ID.
  const hasAsyncIdentity = knownAsync || awaitingImageQuery || (type === 'image' && ['submitted', 'processing'].includes(status));
  const active = ACTIVE[type].includes(status);
  const recoverable = type === 'image'
    ? status === 'materialization_failed' || (hasAsyncIdentity && ['unknown', 'failed'].includes(status))
    : type === 'video' ? job.recovery?.available === true : job.recoverable === true;
  return {
    id: type === 'video' ? job.id : job.jobId,
    type, status, active, recoverable, hasAsyncIdentity, outputs: job.outputs ?? [],
    errorCode: type === 'video' ? job.error?.code : job.errorCode,
    requestedCount: job.requestedCount, stage: job.stage, recordId: job.recordId,
    voiceRef: job.voiceRef, cancelRequested: job.cancelRequested,
  };
}

export function canCancelWorkbenchAudio(job) {
  return job.type === 'audio' && (job.cancelRequested
    ? job.status === 'materializing' && job.recoverable
    : job.active || job.status === 'unknown');
}

export function workbenchErrorMessage(error) {
  return MEDIA_ERRORS[error.code] ?? error.message;
}

/** 过期能力仅触发一次读取，始终由用户确认后再次发送。 */
export async function submitVersionedVideo(input, { signal, submit = apiSubmitWorkbenchVideo, reload } = {}) {
  try {
    return await submit(input, { signal });
  } catch (error) {
    if (error.code !== 'VIDEO_CAPABILITIES_STALE' || !reload) throw error;
    await reload(input.modelRef);
    throw Object.assign(new Error('视频模型能力已更新，请核对当前参数后重新发送'), { code: error.code });
  }
}

function delay(signal, ms) {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', abort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', abort, { once: true });
  });
}

export async function waitForWorkbenchJob(type, accepted, { signal, onProgress, intervalMs = 3000 } = {}) {
  let view = readWorkbenchJob(type, accepted);
  while (view.active) {
    onProgress?.(view);
    await delay(signal, intervalMs);
    try {
      view = readWorkbenchJob(type, await apiGetWorkbenchJob(type, view.id, { signal }), view.hasAsyncIdentity);
    } catch (error) {
      if (!(error.isNetworkError || [408, 429, 500, 502, 503, 504].includes(error.status))) throw error;
    }
  }
  return view;
}

/** W5/W6 的上传入口在接入各自业务上下文前继续消费原签名和结果字段。 */
async function uploadForLegacyCaller({ file, asset_name, signal }, type) {
  const asset = await uploadWorkbenchMedia(file, { signal });
  const url = asset.playbackUrl ?? asset.downloadUrl;
  return {
    ...asset, id: asset.assetId, asset_id: asset.assetId, asset_type: type,
    name: asset_name ?? asset.filename, url, originalUrl: asset.downloadUrl,
    fileUrl: url, uploadedUrl: url,
  };
}
export const apiUploadCreationImage = options => uploadForLegacyCaller(options, 'image');
export const apiUploadCreationVideo = options => uploadForLegacyCaller(options, 'video');
export const apiUploadCreationAudio = options => uploadForLegacyCaller(options, 'audio');

/** 分镜仍复用本地尾帧方法；输入和输出是短时组件预览。 */
export async function apiGetVideoLastFrame(videoUrl) {
  const video = document.createElement('video');
  video.crossOrigin = 'anonymous';
  video.preload = 'auto';
  video.muted = true;
  try {
    await new Promise((resolve, reject) => {
      video.onloadeddata = resolve;
      video.onerror = () => reject(new Error('无法读取视频末帧'));
      video.src = videoUrl;
    });
    if (!Number.isFinite(video.duration) || !video.videoWidth) throw new Error('无法读取视频末帧');
    const time = Math.max(0, video.duration - 0.05);
    if (time > 0 && video.currentTime !== time) {
      await new Promise((resolve, reject) => {
        video.onseeked = resolve;
        video.onerror = () => reject(new Error('无法定位视频末帧'));
        video.currentTime = time;
      });
    }
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext('2d').drawImage(video, 0, 0);
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
    if (!blob) throw new Error('生成尾帧图片失败');
    return { blob, lastFrameUrl: URL.createObjectURL(blob) };
  } finally {
    video.removeAttribute('src');
    video.load();
  }
}

/** 画布节点和多机位沿用旧入口签名；工作台使用上方单次提交接口。 */
export async function apiGenerateCreation(input, { signal, onTaskCreated, onProgress } = {}) {
  signal?.throwIfAborted();
  if (input.session_id || input.project_id || input.shot_id || input.canvasId || input.canvas_id
    || input.business_context?.project_id || input.business_context?.session_id || input.business_context?.shot_id) {
    throw Object.assign(new Error('此业务生成入口尚未接入 Mio，无法写入对应的画布或分镜。'), { code: 'BUSINESS_GENERATION_UNAVAILABLE' });
  }
  if (input.genType !== 'image') throw new Error('该旧入口仅用于独立图片编辑');
  const options = { signal };
  const { items } = await apiGetProviderModels({ category: 'image', signal });
  const model = items.find(item => item.image?.runnable && [item.modelId, item.modelRef].includes(input.model));
  const spec = imageCapabilities(model);
  const refs = [];
  for (const entry of input.files ?? []) {
    const file = entry instanceof Blob ? entry : entry.file;
    const assetId = entry.assetId ?? entry.asset_id ?? (file ? (await uploadWorkbenchMedia(file, options)).assetId : undefined);
    if (!assetId) throw new Error('现有参考媒体缺少资产编号，请重新选择');
    refs.push(assetId);
  }
  const parameters = imagePayloadParameters({
    prompt: input.prompt ?? input.internal_prompt,
    operation: refs.length ? 'edit' : 'generate',
    ...(spec?.allowExplicitN && input.count != null ? { n: Number(input.count) } : {}),
    ...(refs.length ? { imageAssetIds: refs } : {}),
  }, spec);
  const accepted = await apiSubmitWorkbenchImage({ requestId: crypto.randomUUID(), modelRef: model.modelRef, parameters }, options);
  const { id } = readWorkbenchJob('image', accepted);
  onTaskCreated?.({ taskId: id, taskIds: [id], params: input });
  const job = await waitForWorkbenchJob('image', accepted, { signal, onProgress: job => onProgress?.({ message: job.stage ?? job.status }) });
  const outputs = job.outputs.filter(item => item.assetId);
  if (!outputs.length) throw new Error(job.errorCode ?? '任务未返回可用产物');
  const resolved = await resolveAssets({ assetIds: outputs.map(item => item.assetId), signal });
  const urls = [];
  const ids = [];
  for (const { index, assetId } of outputs) {
    const preview = resolved.assets.find(entry => entry.assetId === assetId);
    const asset = preview?.available ? null : await readWorkbenchAsset(assetId, options);
    urls[index] = preview?.originalUrl ?? asset?.playbackUrl ?? asset?.downloadUrl;
    ids[index] = assetId;
  }
  return { taskId: id, images: urls, imageOriginalUrls: urls, imageDownloadUrls: urls, imageAssetIds: ids, cardIds: ids };
}
