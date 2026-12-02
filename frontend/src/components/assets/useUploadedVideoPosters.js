import { useEffect, useEffectEvent } from 'react';

export default function useUploadedVideoPosters(active, items, deadlines, previewState) {
  const refresh = useEffectEvent(() => {
    const now = Date.now();
    const ids = items.filter(({ assetId, libraryItemId }) => deadlines.get(libraryItemId) > now
      && previewState.previews.get(assetId)?.available === true
      && !previewState.previews.get(assetId)?.posterUrl).map(({ assetId }) => assetId);
    if (ids.length && !previewState.error) previewState.refreshAssets(ids);
  });
  const revision = previewState.revision;
  useEffect(() => {
    if (!active || !deadlines.size || !items.length) return;
    const timer = setTimeout(() => refresh(), 8000);
    return () => clearTimeout(timer);
  }, [active, deadlines, items, revision]);
}
