import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { apiGetProviderModels, getModelAvailability, resolveEffectiveDefaultModel } from '../api/config.js';
import { getAuthSessionGeneration, hasAuthSession } from '../api/request.js';
import { subscribeModelConfig } from '../api/ModelConfigEvents.js';

const EMPTY_MODELS = [];
const EMPTY_SCENES = {};

function subscribeSession(listener) {
  window.addEventListener('auth:session-changed', listener);
  return () => window.removeEventListener('auth:session-changed', listener);
}

export function useAvailableModels(category, active = true) {
  const generation = useSyncExternalStore(subscribeSession, getAuthSessionGeneration);
  const [state, setState] = useState(null);
  const [attempt, setAttempt] = useState(0);
  const enabled = active && hasAuthSession();
  const retry = useCallback(() => setAttempt(value => value + 1), []);
  const request = useMemo(() => ({ enabled, category, generation, attempt }), [enabled, category, generation, attempt]);

  useEffect(() => {
    if (!enabled) return;
    const unsubscribe = subscribeModelConfig(auth => { if (auth === generation) retry(); });
    return unsubscribe;
  }, [enabled, generation, retry]);

  useEffect(() => {
    if (!request.enabled) return;
    const controller = new AbortController();
    const current = () => !controller.signal.aborted && request.generation === getAuthSessionGeneration();
    apiGetProviderModels({ category: request.category, signal: controller.signal }).then(({ items, defaults, scenes }) => {
      if (!current()) return;
      const models = items.filter(item => getModelAvailability(item, request.category)?.runnable === true);
      const { model: defaultModel, defaultEntry: defaultInfo } = resolveEffectiveDefaultModel(models, defaults, request.category);
      setState({ request, models, defaultModel, defaultInfo, scenes, error: '' });
    }).catch(error => {
      if (current() && error.name !== 'AbortError') {
        setState({ request, error: error.message });
      }
    });
    return () => controller.abort();
  }, [request]);

  const currentState = state?.request === request ? state : null;
  return {
    models: currentState?.models ?? EMPTY_MODELS,
    defaultModel: currentState?.defaultModel ?? null,
    defaultInfo: currentState?.defaultInfo ?? null,
    scenes: currentState?.scenes ?? EMPTY_SCENES,
    loading: enabled && !currentState,
    error: currentState?.error ?? '',
    retry,
  };
}
