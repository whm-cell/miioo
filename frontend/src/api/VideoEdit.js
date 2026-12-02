import { apiSubmitWorkbenchMedia, waitForWorkbenchJob } from './creation.js';
import { readWorkbenchAsset } from './WorkbenchUpload.js';
import { validateSourceAsset } from '../utils/MediaEditRequest.js';

export function videoEditPayload(options) {
  if (options.mode === 'frame_extract') {
    if (!Number.isFinite(options.timestamp) || options.timestamp < 0) throw new Error('未找到有效的选帧时间');
    return { operation: 'frames.extract', parameters: { mode: 'timestamps', timestamps: [options.timestamp], maxFrames: 1 } };
  }
  if (options.mode === 'last_frame') {
    return { operation: 'frames.extract', parameters: { mode: 'first_last' } };
  }
  if (options.mode === 'trim') {
    const { start_time, end_time, duration } = options;
    if (![start_time, end_time, duration].every(Number.isFinite) || start_time < 0 || end_time > duration || end_time - start_time < 0.1 - 1e-8) {
      throw new Error('请选择至少 0.1 秒且不超出原视频的剪辑区间');
    }
    if (end_time - start_time > 600) throw new Error('单段剪辑不能超过 600 秒');
    return { operation: 'video.trim', parameters: { startSeconds: start_time, endSeconds: end_time } };
  }
  throw Object.assign(new Error(options.mode === 'subtitle_remove' ? '去字幕尚未开放' : options.mode === 'upscale' ? '视频超清尚未开放' : '该视频编辑功能尚未开放'), { rejected: true });
}

export async function submitVideoEdit(source, options, { signal } = {}) {
  const assetId = validateSourceAsset(source);
  const payload = videoEditPayload(options);
  try {
    const job = await apiSubmitWorkbenchMedia({ requestId: crypto.randomUUID(), inputs: [{ assetId }], ...payload }, { signal });
    return { ...job, task_id: job.jobId };
  } catch (error) {
    if (error.status >= 400 && error.status < 500) error.rejected = true;
    throw error;
  }
}

export async function resolveVideoEdit(accepted, mode, { signal } = {}) {
  if (!accepted.jobId) throw Object.assign(new Error('原编辑任务缺少 Mio 任务编号，请核对原任务'), { resultInvalid: true });
  return resolveCompletedVideoEdit(await waitForWorkbenchJob('media', accepted, { signal }), mode, { signal });
}

export async function resolveCompletedVideoEdit(job, mode, { signal } = {}) {
  const frame = ['frame_extract', 'last_frame'].includes(mode);
  const output = mode === 'last_frame'
    ? job.outputs.find(item => item.name === 'frame-1.jpg')
    : job.outputs.find(item => item.role === (frame ? 'frame' : 'primary'));
  if (!output?.assetId) throw Object.assign(new Error(job.errorCode ?? '视频编辑未返回可用资产'), { resultInvalid: true, terminal: job.status !== 'unknown' });
  const asset = await readWorkbenchAsset(output.assetId, { signal });
  const url = asset.playbackUrl ?? asset.downloadUrl;
  if (!url) throw Object.assign(new Error('暂时无法读取编辑结果，请继续读取原任务'), { resultInvalid: true });
  return { ...asset, id: output.assetId, asset_id: output.assetId, ...(frame ? { original_url: url } : { video_url: url }) };
}
