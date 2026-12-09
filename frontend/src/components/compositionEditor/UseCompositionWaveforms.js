import { useEffect, useRef, useState } from 'react';
import { apiGetAssetWaveform, normalizeAssetWaveform } from '../../api/AssetWaveforms';
import { getAuthSessionGeneration } from '../../api/request';
import { createWaveformSession } from './CompositionWaveforms';

const ONGOING_STATES = new Set(['accepted', 'pending', 'queued', 'running', 'reconciling', 'cancel_requested']);

export function useCompositionWaveforms(segments, projectId, compositionId, saveSequence = 0) {
  const [view, setView] = useState(null);
  const session = useRef(null);
  const types = new Map();
  for (const { assetId, type } of segments) {
    if (assetId && (type === 'video' || (type === 'audio' && !types.has(assetId)))) types.set(assetId, type);
  }
  const assets = JSON.stringify([...types].sort());
  const auth = getAuthSessionGeneration();
  const key = JSON.stringify([projectId, compositionId, auth]);
  useEffect(() => {
    const jobs = new Map();
    const pendingAfterSave = new Map();
    const retriedAfterSave = new Set();
    let assetTypes;
    let lastSaveSequence;
    const isCurrent = () => getAuthSessionGeneration() === auth;
    const read = async (id, signal) => {
      let job = jobs.get(id);
      if (!job) {
        job = { requestId: crypto.randomUUID() };
        jobs.set(id, job);
      }
      job.requestSaveSequence = lastSaveSequence;
      const result = await apiGetAssetWaveform(projectId, id, job.requestId, signal);
      if (job.jobId && result.jobId !== job.jobId) throw new Error('波形回执与原任务不符');
      job.jobId = result.jobId;
      job.terminalFailure = ['failed', 'cancelled'].includes(result.state);
      let status = 'failed';
      if (ONGOING_STATES.has(result.state)) status = 'pending';
      else if (result.state === 'succeeded') status = 'ready';
      else if (result.state === 'failed' && result.errorCode === 'INPUT_INVALID' && assetTypes.get(id) === 'video') status = 'no_audio';
      return normalizeAssetWaveform({ status, peaks: result.peaks, duration_seconds: result.durationSeconds, version: result.jobId });
    };
    const ensure = id => {
      pendingAfterSave.delete(id);
      if (jobs.get(id)?.terminalFailure) jobs.delete(id);
    };
    const controller = createWaveformSession({ read, ensure, isCurrent,
      publish: (id, value, error) => {
        setView((old) => ({ key, values: { ...(old?.key === key ? old.values : {}), [id]: value } }));
        if (error?.status !== 404 || retriedAfterSave.has(id)) return;
        pendingAfterSave.set(id, jobs.get(id).requestSaveSequence);
        retryAfterSave(id);
      },
    });
    function retryAfterSave(id) {
      const requestSaveSequence = pendingAfterSave.get(id);
      if (requestSaveSequence === undefined || requestSaveSequence >= lastSaveSequence) return;
      pendingAfterSave.delete(id);
      retriedAfterSave.add(id);
      controller.retry(id);
    }
    session.current = {
      sync(nextTypes, save) {
        assetTypes = nextTypes;
        for (const id of pendingAfterSave.keys()) if (!assetTypes.has(id)) pendingAfterSave.delete(id);
        const saved = lastSaveSequence !== undefined && save > lastSaveSequence;
        lastSaveSequence = save;
        controller.sync(assetTypes.keys());
        if (saved) for (const id of pendingAfterSave.keys()) retryAfterSave(id);
      },
      retry: controller.retry,
    };
    return () => { controller.stop(); session.current = null; };
  }, [key, auth, projectId]);
  useEffect(() => { session.current?.sync(new Map(projectId ? JSON.parse(assets) : []), saveSequence); }, [assets, projectId, key, saveSequence]);
  return { waveforms: view?.key === key ? view.values : {}, retryWaveform: (id) => session.current?.retry(id) };
}
