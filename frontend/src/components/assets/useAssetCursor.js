import { useCallback, useEffect, useRef, useState } from 'react';

const EMPTY = { items: [], nextCursor: null, loading: true, error: null, failedCursor: undefined };

export default function useAssetCursor(readPage, { active = true, revision = 0 } = {}) {
  const [page, setPage] = useState(EMPTY);
  const requested = useRef(null);
  const loadedRevision = useRef(undefined);

  const load = useCallback(async (cursor) => {
    if (requested.current) return;
    const controller = new AbortController();
    requested.current = controller;
    setPage(current => ({ ...current, loading: true, error: null }));
    try {
      const result = await readPage({ cursor, signal: controller.signal });
      if (controller.signal.aborted) return;
      loadedRevision.current = revision;
      setPage(current => ({
        items: cursor ? [...current.items, ...result.items] : result.items,
        nextCursor: result.nextCursor,
        loading: false,
        error: null,
      }));
    } catch (error) {
      if (!controller.signal.aborted && error.name !== 'AbortError') {
        loadedRevision.current = revision;
        setPage(current => ({ ...current, loading: false, error, failedCursor: cursor }));
      }
    } finally {
      if (requested.current === controller) requested.current = null;
    }
  }, [readPage, revision]);

  useEffect(() => {
    if (!active) return;
    let canceled = false;
    if (loadedRevision.current !== revision) {
      queueMicrotask(() => { if (!canceled) void load(); });
    }
    return () => {
      canceled = true;
      if (requested.current) {
        loadedRevision.current = undefined;
        requested.current.abort();
        requested.current = null;
      }
    };
  }, [active, load, revision]);

  return {
    ...page,
    loadMore: () => { if (page.nextCursor) void load(page.nextCursor); },
    retry: () => void load(page.failedCursor),
  };
}
