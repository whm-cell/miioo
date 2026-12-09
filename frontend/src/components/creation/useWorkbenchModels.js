import { useCallback, useEffect, useMemo, useState } from 'react';
import { useAvailableModels } from '../../hooks/useAvailableModels.js';
import { apiGetWorkbenchVideoCapabilities, apiListWorkbenchAudioModels } from '../../api/creation.js';
import { subscribeModelConfig } from '../../api/ModelConfigEvents.js';
import { getAuthRequestSignal } from '../../api/request.js';
import { workbenchDefaultModel } from '../../utils/WorkbenchParameters.js';
import useAssetSessionGeneration from '../assets/useAssetSessionGeneration.js';

const EMPTY = [];

export function useWorkbenchAudioModels(operation, active = true) {
  const generation = useAssetSessionGeneration();
  const [result, setResult] = useState(null);
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt(value => value + 1), []);
  const request = useMemo(() => ({ active, operation, generation, attempt }), [active, operation, generation, attempt]);

  useEffect(() => {
    if (!active || operation !== 'tts') return;
    return subscribeModelConfig(auth => { if (auth === generation) retry(); });
  }, [active, operation, generation, retry]);

  useEffect(() => {
    if (!request.active) return;
    const controller = new AbortController();
    const signal = getAuthRequestSignal(controller.signal);
    apiListWorkbenchAudioModels(request.operation, { signal }).then(({ items, defaultModelRef }) => {
      if (signal.aborted) return;
      const defaultModel = request.operation === 'tts' && typeof defaultModelRef === 'string'
        ? items.find(item => item.modelRef === defaultModelRef) ?? null
        : null;
      setResult({ items, defaultModel, request });
    }).catch(error => {
      if (!signal.aborted && error.name !== 'AbortError') setResult({ request, error: error.message });
    });
    return () => controller.abort();
  }, [request]);

  const current = result?.request === request ? result : null;
  return {
    models: current?.items ?? EMPTY,
    ...(operation === 'tts' && { defaultModel: current?.defaultModel ?? null }),
    loading: active && !current,
    error: current?.error,
    retry,
  };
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
