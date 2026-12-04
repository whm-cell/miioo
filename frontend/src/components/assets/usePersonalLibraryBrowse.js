import { useCallback, useState } from 'react';
import { LIBRARY_ROOT, readLibraryPage } from './PersonalLibraryBrowse.js';
import useAssetCursor from './useAssetCursor';

export function usePersonalLibraryLocation() {
  const [location, setLocation] = useState({ breadcrumbs: [LIBRARY_ROOT], query: '', locateId: null });
  const { breadcrumbs, query, locateId } = location;
  const folderId = breadcrumbs.at(-1).folderId;
  const q = query.trim();
  return {
    breadcrumbs, folderId, query, q, locateId,
    key: JSON.stringify([folderId, q, locateId]),
    changeQuery: value => setLocation(current => ({ ...current, query: value, locateId: null })),
    openPath: path => setLocation({ breadcrumbs: path, query: '', locateId: null }),
    locate: item => setLocation({ breadcrumbs: item.path, query: '', locateId: item.libraryItemId }),
  };
}

function waitForSearch(signal) {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort);
      resolve();
    }, 250);
    function abort() {
      clearTimeout(timer);
      reject(signal.reason);
    }
    signal.addEventListener('abort', abort, { once: true });
  });
}

export function usePersonalLibraryBrowse({ folderId, q, locateId, key }, { active = true, revision } = {}) {
  const read = useCallback(async ({ cursor, signal }) => {
    if (q && !cursor) await waitForSearch(signal);
    return readLibraryPage({ folderId, q, locateId, cursor, signal });
  }, [folderId, q, locateId]);
  return useAssetCursor(read, { active, revision, queryKey: key });
}
