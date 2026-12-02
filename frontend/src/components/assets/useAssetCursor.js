import { useCallback, useEffect, useRef, useState } from 'react';
import { getAuthSessionGeneration } from '../../api/request.js';

const EMPTY = { items: [], nextCursor: null, loading: true, error: null, failedCursor: undefined };

export default function useAssetCursor(readPage, { active = true, revision = 0, queryKey } = {}) {
  const [state, setState] = useState({ queryKey, page: EMPTY });
  const page = state.queryKey === queryKey ? state.page : EMPTY;
  const requested = useRef(null);
  const loaded = useRef(null);
  const setPage = useCallback(update => setState(current => ({
    queryKey, page: update(current.queryKey === queryKey ? current.page : EMPTY),
  })), [queryKey]);

  const load = useCallback(async (cursor) => {
    if (requested.current) return;
    const controller = new AbortController();
    const owner = getAuthSessionGeneration();
    const isCurrent = () => !controller.signal.aborted && owner === getAuthSessionGeneration();
    requested.current = controller;
    setPage(current => ({ ...current, loading: true, error: null }));
    try {
      const result = await readPage({ cursor, signal: controller.signal });
      if (!isCurrent()) return;
      loaded.current = { revision, queryKey };
      setPage(current => ({
        items: cursor ? [...current.items, ...result.items] : result.items,
        nextCursor: result.nextCursor,
        context: result.context,
        loading: false,
        error: null,
      }));
    } catch (error) {
      if (isCurrent()) {
        loaded.current = { revision, queryKey };
        const failure = error.name === 'AbortError' ? new Error('登录请求期间列表读取已中止，请重试', { cause: error }) : error;
        setPage(current => ({ ...current, loading: false, error: failure, failedCursor: cursor }));
      }
    } finally {
      if (requested.current === controller) requested.current = null;
    }
  }, [queryKey, readPage, revision, setPage]);

  useEffect(() => {
    if (!active) return;
    let canceled = false;
    if (loaded.current?.revision !== revision || loaded.current?.queryKey !== queryKey) {
      queueMicrotask(() => { if (!canceled) void load(); });
    }
    return () => {
      canceled = true;
      if (requested.current) {
        loaded.current = null;
        requested.current.abort();
        requested.current = null;
      }
    };
  }, [active, load, queryKey, revision]);

  return {
    ...page,
    loadMore: () => { if (page.nextCursor) void load(page.nextCursor); },
    retry: () => void load(page.failedCursor),
  };
}
