import { useCallback, useEffect, useState } from 'react';
import { useAvailableModels } from '../../hooks/useAvailableModels.js';
import { apiGetWorkbenchVideoCapabilities, apiListWorkbenchAudioModels } from '../../api/creation.js';
import { getAuthRequestSignal } from '../../api/request.js';
import { workbenchDefaultModel } from '../../utils/WorkbenchParameters.js';

const EMPTY = [];

export function useWorkbenchAudioModels(operation, active = true) {
  const [result, setResult] = useState(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    const signal = getAuthRequestSignal(controller.signal);
    apiListWorkbenchAudioModels(operation, { signal }).then(({ items }) => {
      if (!signal.aborted) setResult({ items, attempt });
    }).catch(error => {
      if (!signal.aborted && error.name !== 'AbortError') setResult({ items: EMPTY, error: error.message, attempt });
    });
    return () => controller.abort();
  }, [active, attempt, operation]);
  const current = active && result?.attempt === attempt ? result : null;
  return { models: current?.items ?? EMPTY, loading: active && !current, error: current?.error, retry: () => setAttempt(value => value + 1) };
}

export function useWorkbenchModelDirectory(type, active) {
  const directory = useAvailableModels(type === 'video' ? 'video' : 'image', active && type !== 'dubbing');
  const audio = useWorkbenchAudioModels('tts', active && type === 'dubbing');
  return type === 'dubbing' ? audio : directory;
}

export function selectWorkbenchModel(catalog, type, selectedModel) {
  const model = selectedModel
    ? catalog.models.find(item => item.modelRef === selectedModel)
    : workbenchDefaultModel(catalog.models, type, catalog.defaultModel?.modelRef);
  const modelRef = selectedModel || model?.modelRef;
  return { ...catalog, modelRef, model, options: catalog.models.map(item => ({ value: item.modelRef, label: item.name || item.modelId || item.modelRef })) };
}

export function useWorkbenchVideoCapabilities(modelRef) {
  const [result, setResult] = useState(null);

  const reload = useCallback(async (ref, signal) => {
    try {
      const capability = await apiGetWorkbenchVideoCapabilities(ref, { signal });
      if (!signal.aborted) setResult({ ref, capability });
      return capability;
    } catch (error) {
      if (!signal.aborted && error.name !== 'AbortError') setResult({ ref, error: error.message });
      throw error;
    }
  }, []);

  useEffect(() => {
    if (!modelRef) return;
    const controller = new AbortController();
    const signal = getAuthRequestSignal(controller.signal);
    queueMicrotask(() => {
      if (!signal.aborted) void reload(modelRef, signal).catch(() => {/* the read state carries the error */});
    });
    return () => controller.abort();
  }, [modelRef, reload]);

  return { ...(result?.ref === modelRef ? result : {}), loading: Boolean(modelRef && result?.ref !== modelRef), reload };
}
