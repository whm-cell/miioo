import { authFetch } from './request.js';
import { getDisplayErrorMessage } from './error.js';
import { invalidate } from '../utils/cache.js';
import { K } from '../utils/cacheKeys.js';

const BASE = import.meta.env.VITE_API_BASE_URL;

export async function readAnnouncementResponse(response, fallback) {
  const payload = await response.json().catch(() => null);
  if (!response.ok || !payload) {
    const error = new Error(getDisplayErrorMessage(payload, fallback));
    error.status = response.status;
    throw error;
  }
  return payload;
}

export function normalizeAnnouncement(item) {
  if (!item?.id) return null;
  return {
    id: String(item.id), title: item.title || '', content: item.content || '',
    announcementType: item.announcement_type || 'all',
    popupEnabled: item.popup_enabled !== false, isActive: item.is_active !== false,
    publishedAt: item.published_at || null, createdAt: item.created_at || null,
    updatedAt: item.updated_at || null, isRead: Boolean(item.is_read),
    kind: 'announcement', unread: !item.is_read, created_at: item.published_at || '',
  };
}

export async function apiGetUserAnnouncements({ page = 1, pageSize = 20, page_size, keyword = '', signal } = {}) {
  page = Math.max(1, Math.floor(Number(page) || 1));
  pageSize = Math.min(100, Math.max(1, Math.floor(Number(page_size ?? pageSize) || 20)));
  const query = new URLSearchParams({ page, page_size: pageSize });
  if (keyword.trim()) query.set('keyword', keyword.trim());
  // 已读和权限属于当前账号；不使用持久化缓存，也不去重跨账号请求。
  const response = await authFetch(`${BASE}/api/announcements?${query}`, { signal });
  const data = await readAnnouncementResponse(response, '获取公告列表失败');
  return {
    list: (Array.isArray(data.list) ? data.list : []).map(normalizeAnnouncement).filter(Boolean),
    total: Number(data.total) || 0, page: Number(data.page) || page,
    pageSize: Number(data.page_size) || pageSize,
  };
}

export async function apiGetLatestAnnouncementPopup({ force = false, signal } = {}) {
  const response = await authFetch(`${BASE}/api/announcements/latest-popup?force=${Boolean(force)}`, { signal });
  const data = await readAnnouncementResponse(response, '获取系统公告失败');
  return normalizeAnnouncement(data.announcement);
}

export async function apiMarkAnnouncementRead(id) {
  const response = await authFetch(`${BASE}/api/announcements/${encodeURIComponent(id)}/read`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
  });
  const data = await readAnnouncementResponse(response, '标记公告已读失败');
  invalidate(K.announcementPopupPrefix());
  return data;
}
