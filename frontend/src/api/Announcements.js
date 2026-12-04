import { requestJson } from './request.js';

const ANNOUNCEMENTS_URL = '/api/v1/announcements';

export function apiGetUserAnnouncements({ page = 1, pageSize = 20, signal } = {}) {
  const query = new URLSearchParams({ page, pageSize });
  return requestJson(`${ANNOUNCEMENTS_URL}?${query}`, { signal });
}

export async function apiGetLatestAnnouncementPopup({ signal } = {}) {
  const { announcement } = await requestJson(`${ANNOUNCEMENTS_URL}/latest-popup`, { signal });
  return announcement;
}

export function apiMarkAnnouncementRead(id) {
  return requestJson(`${ANNOUNCEMENTS_URL}/${encodeURIComponent(id)}/read`, { method: 'POST', body: {} });
}
