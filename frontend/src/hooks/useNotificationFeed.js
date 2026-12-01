import { useCallback, useEffect, useRef, useState } from 'react';
import { apiGetNotifications, apiGetUserAnnouncements } from '../api/user';
import { notificationKey, mergeConfirmedReads } from '../utils/NotificationReadState';

export default function useNotificationFeed({ open, userId, activeTab, confirmedReads, deletedIds }) {
  const [notifications, setNotifications] = useState([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [revision, setRevision] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const session = useRef(null);
  const [sentinel, setSentinel] = useState(null);
  const loadNotifications = useCallback(async () => {
    const current = session.current;
    if (!current || current.busy || !current.more) return;
    current.busy = true;
    setLoading(true);
    setLoadError('');
    try {
      const options = { page: current.page, pageSize: 10, signal: current.controller.signal };
      const system = current.tab === 'system';
      const data = system
        ? await apiGetUserAnnouncements(options)
        : await apiGetNotifications({ ...options, cursor: current.cursor });
      if (session.current !== current) return;
      current.more = data.hasMore;
      if (!system) current.cursor = data.nextCursor;
      current.page++;
      setNotifications((items) => {
        const merged = new Map(items.map((item) => [notificationKey(item), item]));
        for (const item of data.items) {
          if (!system && deletedIds.current.has(item.id)) continue;
          const entry = { ...item, kind: system ? 'announcement' : 'creation_log' };
          merged.set(notificationKey(entry), entry);
        }
        return mergeConfirmedReads([...merged.values()], confirmedReads.current);
      });
      setHasMore(current.more);
    } catch (error) {
      if (session.current === current && error.name !== 'AbortError' && error.status !== 401) setLoadError(error.message);
    } finally {
      if (session.current === current) { current.busy = false; setLoading(false); }
    }
  }, [confirmedReads, deletedIds]);

  const reload = useCallback(() => {
    session.current?.controller.abort();
    session.current = null;
    setRevision(value => value + 1);
  }, []);

  useEffect(() => {
    if (!open || !userId) return;
    const current = { tab: activeTab, page: 1, cursor: undefined, more: true, busy: false, controller: new AbortController() };
    session.current = current;
    // 新账号或页签从第一页开始；旧请求通过会话引用和取消信号双重隔离。
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setNotifications([]);
    setHasMore(false);
    loadNotifications();
    return () => { session.current = null; current.controller.abort(); };
  }, [open, userId, activeTab, revision, loadNotifications]);

  useEffect(() => {
    if (!sentinel || !hasMore || loading || loadError) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) loadNotifications();
    }, { root: sentinel.parentElement });
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [sentinel, hasMore, loading, loadError, loadNotifications]);

  return { notifications, setNotifications, loading, loadError, hasMore, loadNotifications, reload, setSentinel };
}
