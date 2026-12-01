import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { apiGetProviderModels, getModelAvailability } from '../api/config.js';
import { getAuthSessionGeneration, hasAuthSession } from '../api/request.js';
import { subscribeModelConfig } from '../api/ModelConfigEvents.js';

const EMPTY_MODELS = [];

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

  useEffect(() => {
    if (!enabled) return;
    const unsubscribe = subscribeModelConfig(auth => { if (auth === generation) retry(); });
    return unsubscribe;
  }, [enabled, generation, retry]);

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    const current = () => !controller.signal.aborted && generation === getAuthSessionGeneration();
    apiGetProviderModels({ category, signal: controller.signal }).then(({ items }) => {
      if (!current()) return;
      const models = items.filter(item => getModelAvailability(item, category)?.runnable === true);
      setState({ models, category, generation, attempt, error: '' });
    }).catch(error => {
      if (current() && error.name !== 'AbortError') {
        setState({ models: EMPTY_MODELS, category, generation, attempt, error: error.message });
      }
    });
    return () => controller.abort();
  }, [enabled, category, generation, attempt]);

  const valid = enabled && state?.category === category && state.generation === generation && state.attempt === attempt;
  return { models: valid ? state.models : EMPTY_MODELS, loading: enabled && !valid, error: valid ? state.error : '', retry };
}
