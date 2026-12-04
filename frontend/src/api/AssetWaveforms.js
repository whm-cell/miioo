import { dramaId, dramaProjectPath, writeDrama } from './dramaRequest';
const STATUSES = new Set(['ready', 'pending', 'failed', 'missing_source', 'no_audio', 'unsupported']);

export function normalizeAssetWaveform(data) {
  const peaks = data?.peaks;
  const duration = data?.duration_seconds;
  const valid = Array.isArray(peaks) && peaks.length > 0 && peaks.every((p) => typeof p === 'number' && Number.isFinite(p) && p >= 0 && p <= 1)
    && typeof duration === 'number' && Number.isFinite(duration) && duration > 0;
  const status = STATUSES.has(data?.status) ? data.status : 'failed';
  return { status: status === 'ready' && !valid ? 'failed' : status,
    peaks: valid && status === 'ready' ? peaks : [], duration: valid ? duration : 0, version: data?.version };
}
export async function apiGetAssetWaveform(projectId, assetId, requestId, signal) {
  const row = await writeDrama(`${dramaProjectPath(projectId)}/media-waveforms`, 'POST', { requestId: dramaId(requestId), assetId: dramaId(assetId) }, signal);
  if (row.assetId !== assetId) throw new Error('波形回执与原素材不符');
  return row;
}
