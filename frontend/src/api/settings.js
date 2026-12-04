import { apiGetProvider, apiUpdateProvider } from './config.js';
import { requestJson } from './request.js';

export function apiGetSiteDisplay({ signal } = {}) {
  return requestJson('/api/v1/site-display', { signal, sessionScoped: false });
}

export function apiGetWatermarkSettings(options) {
  return apiGetProvider(options);
}

export function apiUpdateWatermarkSettings({ expectedRevision, defaultImageWatermark, defaultVideoWatermark }) {
  return apiUpdateProvider({ expectedRevision, defaultImageWatermark, defaultVideoWatermark });
}
