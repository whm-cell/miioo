import { useEffect, useState } from 'react';
import { resolveAssets } from '../../api/assets';

const EMPTY = { active: false, previews: new Map(), failed: new Set(), revision: 0, request: null };

function reconcilePreviews(previous, assetIds, active) {
  const sameVisit = previous.active && active;
  const wanted = new Set(assetIds);
  const previews = sameVisit ? new Map([...previous.previews].filter(([id]) => wanted.has(id))) : new Map();
  const failed = sameVisit ? new Set([...previous.failed].filter(id => wanted.has(id))) : new Set();
  const retryAssetId = sameVisit ? previous.request?.retryAssetId : undefined;
  const unfinished = new Set(sameVisit ? previous.request?.ids : []);
  const pending = active
    ? [...wanted].filter(id => !previews.has(id) || failed.has(id) || unfinished.has(id))
    : [];
  return {
    assetIds, active, previews, failed,
    error: failed.size ? previous.error : null,
    revision: previous.revision,
    request: pending.length ? { ids: pending, retryAssetId } : null,
  };
}

export default function useAssetPreviews(assetIds, active = true) {
  const [stored, setView] = useState(() => reconcilePreviews(EMPTY, assetIds, active));
  let view = stored;
  if (stored.active !== active || stored.assetIds !== assetIds) {
    view = reconcilePreviews(stored, assetIds, active);
    setView(view);
  }
  const request = view.request;

  useEffect(() => {
    if (!request) return;
    const controller = new AbortController();
    resolveAssets({ assetIds: request.ids, signal: controller.signal }).then(({ assets }) => {
      if (controller.signal.aborted) return;
      setView(current => {
        if (current.request !== request) return current;
        const previews = new Map(current.previews);
        for (const item of assets) previews.set(item.assetId, item);
        return { ...current, previews, failed: new Set(), error: null, revision: current.revision + 1, request: null };
      });
    }, (error) => {
      if (controller.signal.aborted || error.name === 'AbortError') return;
      setView(current => current.request !== request ? current : {
        ...current, error, failed: new Set(request.ids), request: null,
      });
    });
    return () => controller.abort();
  }, [request]);

  const refresh = (retryAssetId) => setView(current => {
    const retryAll = !retryAssetId && current.failed.size === 0;
    const ids = current.assetIds.filter(id => retryAll || id === retryAssetId || current.failed.has(id) || !current.previews.has(id));
    return current.active && ids.length
      ? { ...current, error: null, request: { ids, retryAssetId } }
      : current;
  });

  return {
    previews: view.previews,
    error: view.error,
    loading: Boolean(request && request.ids.some(id => !view.previews.has(id))),
    revision: view.revision,
    retryingAssetId: request?.retryAssetId,
    refresh: () => refresh(),
    refreshAsset: refresh,
  };
}
