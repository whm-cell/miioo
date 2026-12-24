import { useEffect, useRef, useState } from 'react';
import { readCompositionWaveform } from '../../api/CompositionWaveformsV1';
import { getAuthSessionGeneration } from '../../api/request';
import { useCompositionEditorStore } from '../../stores/compositionEditorStore';
import { createWaveformSession } from './CompositionWaveforms';

export function useCompositionWaveforms(segments, projectId, compositionId) {
  const canvasId = useCompositionEditorStore(state => state.canvasId);
  const [view, setView] = useState(null);
  const session = useRef(null);
  const ids = JSON.stringify([...new Set(segments.filter((s) => ['audio', 'video'].includes(s.type) && s.assetId).map((s) => s.assetId))].sort());
  const auth = getAuthSessionGeneration();
  const key = JSON.stringify([canvasId, projectId, compositionId, auth]);
  useEffect(() => {
    if (!canvasId && !projectId) return;
    const scope = { canvasId, projectId };
    const controller = createWaveformSession({
      read: (id, signal) => readCompositionWaveform(scope, id, signal),
      ensure: (id, signal) => readCompositionWaveform(scope, id, signal, true),
      isCurrent: () => getAuthSessionGeneration() === auth,
      publish: (id, value) => setView((old) => ({ key, values: { ...(old?.key === key ? old.values : {}), [id]: value } })),
    });
    session.current = controller;
    return () => { controller.stop(); session.current = null; };
  }, [key, auth, projectId, canvasId]);
  useEffect(() => { session.current?.sync(JSON.parse(ids)); }, [ids, key]);
  return { waveforms: view?.key === key ? view.values : {}, retryWaveform: (id) => session.current?.retry(id) };
}
