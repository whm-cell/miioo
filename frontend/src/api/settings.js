import { apiGetProviders, apiUpdateCustomProvider, apiUpdateProvider, selectEnabledProvider } from './config.js';
import { requestJson } from './request.js';

export function apiGetSiteDisplay({ signal } = {}) {
  return requestJson('/api/v1/site-display', { signal, sessionScoped: false });
}

export async function apiGetWatermarkSettings({ signal, providerId, providerType } = {}) {
  const providers = await apiGetProviders({ signal });
  if (!providerId) return selectEnabledProvider(providers) ?? providers.onelink;
  if (providerType === 'onelink') return providers.onelink?.id === providerId ? providers.onelink : null;
  if (providerType !== 'custom' || !providers.customProvidersEnabled) return null;
  return providers.customProviders.find(provider => provider.id === providerId && provider.enabled && provider.hasKey) ?? null;
}

export async function apiUpdateWatermarkSettings({
  providerId, providerType, expectedRevision, defaultImageWatermark, defaultVideoWatermark,
}, options) {
  if (!providerId || !['onelink', 'custom'].includes(providerType)) {
    throw new Error('请重新读取服务商的水印设置');
  }
  const input = { expectedRevision, defaultImageWatermark, defaultVideoWatermark };
  return providerType === 'custom'
    ? apiUpdateCustomProvider(providerId, input, options)
    : apiUpdateProvider(input, options);
}
