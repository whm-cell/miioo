import { requestJson, getAuthSessionGeneration, assertAuthSessionGeneration } from './request';

const requests = new Map();
export function normalizeCompositionWaveform(result) {
  const processing = ['accepted', 'queued', 'pending', 'running', 'processing', 'reconciling', 'cancel_requested', 'unknown'].includes(result.state);
  const valid = Array.isArray(result.peaks) && result.peaks.length > 0 && result.peaks.every(value => Number.isFinite(value) && value >= 0 && value <= 1)
    && Number.isFinite(result.durationSeconds) && result.durationSeconds > 0;
  return { status: processing ? 'pending' : result.state === 'succeeded' && valid ? 'ready' : 'failed',
    peaks: result.state === 'succeeded' && valid ? result.peaks : [], duration: valid ? result.durationSeconds : 0, errorCode: result.errorCode };
}

/** 同一授权范围内轮询复用请求号，画布与分集不共享任务身份。 */
export async function readCompositionWaveform({ canvasId, projectId }, assetId, signal, retry = false) {
  const generation = getAuthSessionGeneration();
  const scope = canvasId ? 'canvases/' + encodeURIComponent(canvasId) : 'drama-projects/' + encodeURIComponent(projectId);
  const key = generation + ':' + scope + ':' + assetId;
  if (retry || !requests.has(key)) requests.set(key, crypto.randomUUID());
  const result = await requestJson('/api/v1/' + scope + '/media-waveforms',
    { method: 'POST', body: { requestId: requests.get(key), assetId }, signal });
  assertAuthSessionGeneration(generation);
  if (result.assetId !== assetId) throw new Error('波形资产身份异常');
  return normalizeCompositionWaveform(result);
}
