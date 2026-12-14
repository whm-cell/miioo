import { assertAuthSessionGeneration, changeCookieSession, clearAuthSession, getAuthSessionGeneration, getAuthSessionUserId, requestJson } from './request.js';
import { uploadAssetToCos } from './assets.js';

export { apiGetUserAnnouncements, apiGetLatestAnnouncementPopup, apiMarkAnnouncementRead } from './Announcements.js';

const PROFILE_URL = '/api/v1/me/profile?view=display';
const TRIAL_URL = '/api/v1/me/trial';
const NOTIFICATIONS_URL = '/api/v1/notifications';
const STORAGE_USAGE_URL = '/api/v1/me/storage-usage';
const NOTIFICATION_TYPE = 'creation_log';
export const CREATION_NOTIFICATIONS_CHANGED = 'mio:creation-notifications-changed';

export function apiGetProfile({ signal } = {}) {
  return requestJson(PROFILE_URL, { signal });
}

export function apiGetTrialStatus({ signal } = {}) {
  return requestJson(TRIAL_URL, { signal });
}

export function apiDismissTrialReminder({ signal } = {}) {
  return requestJson(`${TRIAL_URL}/dismiss-reminder`, { method: 'POST', body: {}, signal });
}

// Existing asset and canvas callers use id as the account key.
export async function apiGetCurrentUser() {
  const { userId, ...profile } = await apiGetProfile();
  return { id: userId, ...profile };
}

export function apiUpdateProfile({ name, avatarAssetId }, { signal } = {}) {
  return requestJson(PROFILE_URL, { method: 'PATCH', body: { name, avatarAssetId }, signal });
}

export async function apiPrepareAvatar(file, { signal } = {}) {
  const generation = getAuthSessionGeneration();
  const { assetId } = await uploadAssetToCos(file, { signal });
  signal?.throwIfAborted();
  assertAuthSessionGeneration(generation);
  if (file.type.toLowerCase() !== 'image/gif') return assetId;
  const { avatarAssetId } = await requestJson('/api/v1/me/profile/avatar/normalize', {
    method: 'POST',
    body: { sourceAssetId: assetId },
    signal,
  });
  return avatarAssetId;
}

export function apiDeleteAccount(code) {
  return changeCookieSession(async (signal, cookieChange) => {
    const result = await requestJson('/api/v1/me', {
      method: 'DELETE',
      body: code === undefined ? {} : { code },
      signal,
      cookieChange,
    });
    clearAuthSession({ notify: true });
    return result;
  });
}

export function apiGetNotifications({ page = 1, pageSize = 10, cursor, signal } = {}) {
  if (page > 1 && !cursor) throw new Error('缺少下一页创作消息游标');
  const params = new URLSearchParams({ type: NOTIFICATION_TYPE, page, pageSize });
  if (cursor != null) params.set('cursor', cursor);
  return requestJson(`${NOTIFICATIONS_URL}?${params}`, { signal });
}

export function apiGetUnreadCount({ signal } = {}) {
  return requestJson(`${NOTIFICATIONS_URL}/unread-count?type=${NOTIFICATION_TYPE}`, { signal });
}

async function changeCreationNotification(action, id, url, options) {
  const generation = getAuthSessionGeneration();
  const userId = getAuthSessionUserId();
  const result = await requestJson(url, options);
  assertAuthSessionGeneration(generation);
  window.dispatchEvent(new CustomEvent(CREATION_NOTIFICATIONS_CHANGED, { detail: { action, id, generation, userId } }));
  return result;
}

export function apiMarkNotificationRead(id) {
  return changeCreationNotification('read', id, `${NOTIFICATIONS_URL}/${encodeURIComponent(id)}/read`, { method: 'PATCH', body: {} });
}

export function apiMarkAllNotificationsRead() {
  return changeCreationNotification('read-all', undefined, `${NOTIFICATIONS_URL}/read-all`, { method: 'POST', body: { type: NOTIFICATION_TYPE } });
}

export function apiDeleteNotification(id) {
  return changeCreationNotification('delete', id, `${NOTIFICATIONS_URL}/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export function apiGetStorageUsage({ signal } = {}) {
  return requestJson(STORAGE_USAGE_URL, { signal });
}

export function apiAcknowledgeStorageReminder(reminderVersion, { signal } = {}) {
  return requestJson(`${STORAGE_USAGE_URL}/reminders/ack`, { method: 'POST', body: { reminderVersion }, signal });
}

async function unbindLoginProvider(provider, { signal } = {}) {
  const generation = getAuthSessionGeneration();
  const userId = getAuthSessionUserId();
  try {
    await requestJson(`/api/v1/me/${provider}`, { method: 'DELETE', signal });
  } catch (error) {
    if (error.code === 'LAST_LOGIN_METHOD') {
      error.message = '这是账号当前唯一可用的登录方式，请先绑定其他登录方式。';
    }
    throw error;
  }
  const profile = await apiGetProfile({ signal });
  assertAuthSessionGeneration(generation);
  if ((userId && profile.userId !== userId) || profile[`${provider}Bound`] !== false) {
    throw new Error('解绑状态未确认，请重新打开个人中心核对。');
  }
  return profile;
}

export function apiUnbindWechat(options) {
  return unbindLoginProvider('wechat', options);
}

export function apiUnbindOnelink(options) {
  return unbindLoginProvider('onelink', options);
}
