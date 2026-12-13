import { assertAuthSessionGeneration, getAuthSessionGeneration, requestJson } from './request.js';
import { publishModelConfig } from './ModelConfigEvents.js';

const PROVIDERS_URL = '/api/v1/providers';
const ONELINK_URL = `${PROVIDERS_URL}/onelink`;
const CUSTOM_URL = `${PROVIDERS_URL}/custom`;

export function apiGetProviders({ signal } = {}) {
  return requestJson(PROVIDERS_URL, { signal });
}

export function selectEnabledProvider({ onelink, customProvidersEnabled, customProviders }) {
  const enabled = provider => provider?.enabled && provider.hasKey;
  if (enabled(onelink)) return onelink;
  return customProvidersEnabled ? customProviders.find(enabled) ?? null : null;
}

export function apiGetProvider({ signal } = {}) {
  return requestJson(ONELINK_URL, { signal });
}

async function writeProvider(url, options, readCurrent) {
  const generation = getAuthSessionGeneration();
  try {
    const result = await requestJson(url, options);
    assertAuthSessionGeneration(generation);
    publishModelConfig(generation);
    return result;
  } catch (error) {
    if (error.status === 403 && error.code === 'CUSTOM_PROVIDER_DISABLED') {
      assertAuthSessionGeneration(generation);
      publishModelConfig(generation);
    } else if (readCurrent && error.status === 409 && error.code === 'PROVIDER_REVISION_CONFLICT') {
      try {
        error.currentProvider = await readCurrent({ signal: options.signal });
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

function writeOneLink(path, options) {
  return writeProvider(`${ONELINK_URL}${path}`, options, apiGetProvider);
}

export function apiSaveProviderCredential({ apiKey, expectedRevision }, { signal } = {}) {
  return writeOneLink('/credential', { method: 'PUT', body: { apiKey, expectedRevision }, signal });
}

export function apiUpdateProvider({ expectedRevision, enabled, defaultImageWatermark, defaultVideoWatermark }, { signal } = {}) {
  return writeOneLink('', {
    method: 'PATCH',
    body: { expectedRevision, enabled, defaultImageWatermark, defaultVideoWatermark },
    signal,
  });
}

export function apiTestConnection({ signal } = {}) {
  return writeOneLink('/test', { method: 'POST', body: {}, signal });
}

function readModels(url, category, signal) {
  const query = category === undefined ? '' : `?${new URLSearchParams({ category })}`;
  return requestJson(`${url}${query}`, { signal });
}

export function apiGetProviderModels({ category, signal } = {}) {
  return readModels(`${ONELINK_URL}/models`, category, signal);
}

export function apiGetModels({ category, signal } = {}) {
  return readModels(`${PROVIDERS_URL}/models`, category, signal);
}

export function apiUpdateProviderModel({ modelRef, expectedRevision, name, description, usage, enabled, isDefault, hidden }, { signal } = {}) {
  return writeOneLink('/models', {
    method: 'PATCH',
    body: { modelRef, expectedRevision, name, description, usage, enabled, isDefault, hidden },
    signal,
  });
}

function customCardUrl(id) {
  return `${CUSTOM_URL}/${encodeURIComponent(id)}`;
}

function writeCustomCard(id, path, options) {
  return writeProvider(`${customCardUrl(id)}${path}`, options, async (readOptions) => {
    const { providers } = await apiGetCustomProviders(readOptions);
    return providers.find(provider => provider.id === id) ?? null;
  });
}

function cardFields({
  displayName, baseUrl, authMode, defaultProtocol, sortOrder, enabled,
  defaultImageWatermark, defaultVideoWatermark,
}) {
  return {
    displayName, baseUrl, authMode, defaultProtocol, sortOrder, enabled,
    defaultImageWatermark, defaultVideoWatermark,
  };
}

function modelFields({
  displayName, operation, driver, submitPath, vision, contextWindow, maxOutputTokens, enabled, isDefault,
}) {
  return {
    displayName, operation, driver, vision, contextWindow, maxOutputTokens, enabled, isDefault,
    ...(operation === 'video.generate' ? { submitPath } : {}),
  };
}

export function apiGetCustomProviders({ signal } = {}) {
  return requestJson(CUSTOM_URL, { signal });
}

export function apiCreateCustomProvider(input, { signal } = {}) {
  return writeProvider(CUSTOM_URL, {
    method: 'POST', body: { ...cardFields(input), apiKey: input.apiKey }, signal,
  });
}

export function apiUpdateCustomProvider(id, input, { signal } = {}) {
  return writeCustomCard(id, '', {
    method: 'PATCH', body: { ...cardFields(input), expectedRevision: input.expectedRevision }, signal,
  });
}

export function apiSaveCustomProviderCredential(id, {
  apiKey, expectedRevision, displayName, baseUrl, defaultProtocol, authMode,
}, { signal } = {}) {
  return writeCustomCard(id, '/credential', {
    method: 'PUT', body: { apiKey, expectedRevision, displayName, baseUrl, defaultProtocol, authMode }, signal,
  });
}

export function apiDeleteCustomProvider(id, { signal } = {}) {
  return writeCustomCard(id, '', { method: 'DELETE', signal });
}

export function apiTestCustomProvider(id, { signal } = {}) {
  return writeCustomCard(id, '/test', { method: 'POST', body: {}, signal });
}

export function apiGetCustomProviderModels(id, { category, signal } = {}) {
  return readModels(`${customCardUrl(id)}/models`, category, signal);
}

export function apiGetCustomImageTemplates({ signal } = {}) {
  return requestJson(`${CUSTOM_URL}/image-templates`, { signal });
}

export function apiGetCustomVideoTemplates({ signal } = {}) {
  return requestJson(`${CUSTOM_URL}/video-templates`, { signal });
}

export function apiGetCustomVoiceTemplates({ signal } = {}) {
  return requestJson(`${CUSTOM_URL}/voice-templates`, { signal });
}

export function apiCreateCustomProviderModel(id, input, { signal } = {}) {
  return writeCustomCard(id, '/models', {
    method: 'POST', body: { rawModelId: input.rawModelId, usage: input.usage, ...modelFields(input) }, signal,
  });
}

export function apiUpdateCustomProviderModel(id, modelKey, input, { signal } = {}) {
  return writeCustomCard(id, `/models/${encodeURIComponent(modelKey)}`, {
    method: 'PATCH', body: modelFields(input), signal,
  });
}

export function apiDeleteCustomProviderModel(id, modelKey, { signal } = {}) {
  return writeCustomCard(id, `/models/${encodeURIComponent(modelKey)}`, { method: 'DELETE', signal });
}

// Existing generation entry points consume the items array.
export async function apiListModels({ category, signal } = {}) {
  const { items } = await apiGetModels({ category, signal });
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
  const model = defaultEntry?.effective === true && typeof defaultEntry.modelRef === 'string'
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
