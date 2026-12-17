import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAvailableModels } from '../../hooks/useAvailableModels.js';
import { apiGetWorkbenchVideoCapabilities, apiListWorkbenchAudioModels, workbenchErrorMessage } from '../../api/creation.js';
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
  const options = catalog.models.map(item => ({
    value: item.modelRef, label: item.name || item.modelId, providerName: item.providerName,
  }));
  return { ...catalog, modelRef, model, options };
}

export function useWorkbenchVideoCapabilities(modelRef) {
  const scope = useMemo(() => ({ modelRef }), [modelRef]);
  const active = useRef(null);
  const [result, setResult] = useState(null);

  const reload = useCallback(async (ref, signal = getAuthRequestSignal()) => {
    const session = active.current;
    if (session?.scope !== scope || ref !== scope.modelRef) throw new DOMException('视频模型已切换', 'AbortError');
    session.controller?.abort();
    session.controller = new AbortController();
    const request = AbortSignal.any([session.controller.signal, signal]);
    setResult({ scope, loading: true });
    try {
      const capability = await apiGetWorkbenchVideoCapabilities(ref, { signal: request });
      request.throwIfAborted();
      if (capability.available === false) {
        const code = capability.unavailableReason;
        throw Object.assign(new Error(code ? workbenchErrorMessage({ code }) : '当前视频模型暂不可用'), { code });
      }
      setResult({ scope, capability });
      return capability;
    } catch (error) {
      request.throwIfAborted();
      if (error.name !== 'AbortError') setResult({ scope, error: workbenchErrorMessage(error) });
      throw error;
    }
  }, [scope]);

  useEffect(() => {
    if (!scope.modelRef) return;
    const session = { scope };
    active.current = session;
    queueMicrotask(() => {
      if (active.current === session && !session.controller) {
        void reload(scope.modelRef).catch(() => {/* the read state carries the error */});
      }
    });
    return () => {
      active.current = null;
      session.controller?.abort();
    };
  }, [scope, reload]);

  const current = result?.scope === scope ? result : null;
  return {
    ref: modelRef, capability: current?.capability, error: current?.error,
    loading: Boolean(modelRef && (!current || current.loading)), reload,
  };
}
