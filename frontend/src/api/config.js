import { assertAuthSessionGeneration, getAuthSessionGeneration, requestJson } from './request.js';
import { publishModelConfig } from './ModelConfigEvents.js';

const PROVIDER_URL = '/api/v1/providers/onelink';

export function apiGetProvider({ signal } = {}) {
  return requestJson(PROVIDER_URL, { signal });
}

async function writeProvider(path, options) {
  const generation = getAuthSessionGeneration();
  try {
    const result = await requestJson(`${PROVIDER_URL}${path}`, options);
    assertAuthSessionGeneration(generation);
    publishModelConfig(generation);
    return result;
  } catch (error) {
    if (error.status === 409 && error.code === 'PROVIDER_REVISION_CONFLICT') {
      try {
        error.currentProvider = await apiGetProvider({ signal: options.signal });
        assertAuthSessionGeneration(generation);
        publishModelConfig(generation);
      } catch (readError) {
        if (readError.status === 401 || readError.name === 'AbortError') throw readError;
        error.providerReadError = readError;
      }
    }
    throw error;
  }
}

export function apiSaveProviderCredential({ apiKey, expectedRevision }, { signal } = {}) {
  return writeProvider('/credential', { method: 'PUT', body: { apiKey, expectedRevision }, signal });
}

export function apiUpdateProvider({ expectedRevision, enabled, defaultImageWatermark, defaultVideoWatermark }, { signal } = {}) {
  return writeProvider('', {
    method: 'PATCH',
    body: { expectedRevision, enabled, defaultImageWatermark, defaultVideoWatermark },
    signal,
  });
}

export function apiTestConnection({ signal } = {}) {
  return writeProvider('/test', { method: 'POST', body: {}, signal });
}

export function apiGetProviderModels({ category, signal } = {}) {
  const query = category === undefined ? '' : `?${new URLSearchParams({ category })}`;
  return requestJson(`${PROVIDER_URL}/models${query}`, { signal });
}

export function apiUpdateProviderModel({ modelRef, expectedRevision, name, description, usage, enabled, isDefault }, { signal } = {}) {
  return writeProvider('/models', {
    method: 'PATCH',
    body: { modelRef, expectedRevision, name, description, usage, enabled, isDefault },
    signal,
  });
}

// Existing generation entry points consume the items array.
export async function apiListModels({ category, signal } = {}) {
  const { items } = await apiGetProviderModels({ category, signal });
  return items;
}

export function getModelAvailability(item, category) {
  if (category === 'image') return item.image;
  if (category === 'video') return item.video;
  if (category === 'voice') return item.voice;
  if (category === 'music') return item.music;
  if (category === 'chat') return item;
  return null;
}

export function getUsageDefaultEntry(defaults, usage) {
  return Array.isArray(defaults) ? defaults.find(entry => entry && entry.usage === usage) : undefined;
}

export function resolveEffectiveDefaultModel(items, defaults, usage) {
  const defaultEntry = getUsageDefaultEntry(defaults, usage) ?? null;
  const model = usage !== 'music' && defaultEntry?.effective === true && typeof defaultEntry.modelRef === 'string'
    ? items.find(item => item.modelRef === defaultEntry.modelRef && getModelAvailability(item, usage)?.runnable === true) ?? null
    : null;
  return { model, defaultEntry };
}

export function isMusicDefaultPreset(entry) {
  return entry?.usage === 'music' && entry.source != null && entry.unavailableReason === 'ADAPTER_PENDING';
}

export function hasChatContextWindow(model) {
  const contextWindow = model?.adaptation?.metadata?.contextWindow;
  return Number.isSafeInteger(contextWindow) && contextWindow > 0;
}
