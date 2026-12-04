import { useEffect, useRef, useState } from 'react';
import { apiGetAssetWaveform, normalizeAssetWaveform } from '../../api/AssetWaveforms';
import { getAuthSessionGeneration } from '../../api/request';
import { createWaveformSession } from './CompositionWaveforms';

export function useCompositionWaveforms(segments, projectId, compositionId) {
  const [view, setView] = useState(null);
  const session = useRef(null);
  const ids = JSON.stringify([...new Set(segments.filter((s) => ['audio', 'video'].includes(s.type) && s.assetId).map((s) => s.assetId))].sort());
  const auth = getAuthSessionGeneration();
  const key = JSON.stringify([projectId, compositionId, auth]);
  useEffect(() => {
    const jobs = new Map();
    const read = async (id, signal) => {
      let job = jobs.get(id);
      if (!job) {
        job = { requestId: crypto.randomUUID() };
        jobs.set(id, job);
      }
      const result = await apiGetAssetWaveform(projectId, id, job.requestId, signal);
      if (job.jobId && result.jobId !== job.jobId) throw new Error('波形回执与原任务不符');
      job.jobId = result.jobId;
      job.terminalFailure = ['failed', 'cancelled'].includes(result.state);
      const status = result.state === 'succeeded' ? 'ready' : ['pending', 'queued', 'running'].includes(result.state) ? 'pending' : 'failed';
      return normalizeAssetWaveform({ status, peaks: result.peaks, duration_seconds: result.durationSeconds, version: result.jobId });
    };
    const ensure = id => { if (jobs.get(id)?.terminalFailure) jobs.delete(id); };
    const controller = createWaveformSession({ read, ensure,
      isCurrent: () => getAuthSessionGeneration() === auth,
      publish: (id, value) => setView((old) => ({ key, values: { ...(old?.key === key ? old.values : {}), [id]: value } })),
    });
    session.current = controller;
    return () => { controller.stop(); session.current = null; };
  }, [key, auth, projectId]);
  useEffect(() => { session.current?.sync(projectId ? JSON.parse(ids) : []); }, [ids, projectId, key]);
  return { waveforms: view?.key === key ? view.values : {}, retryWaveform: (id) => session.current?.retry(id) };
}
