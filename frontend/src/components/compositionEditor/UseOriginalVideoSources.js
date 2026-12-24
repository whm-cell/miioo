import { useCallback, useEffect, useRef, useState } from 'react';
import { readCompositionAssets } from '../../api/CompositionAssets';
import { useCompositionEditorStore } from '../../stores/compositionEditorStore';
import { compositionMediaSource } from '../../utils/CompositionMediaSource';

/** 进入原画模式时批量解析去重后的视频；单片重试只续签该资产。 */
export function useOriginalVideoSources(segments, enabled, projectId) {
  const canvasId = useCompositionEditorStore(state => state.canvasId);
  const scope = JSON.stringify([canvasId, projectId]);
  const [view, setView] = useState(null);
  const requests = useRef(new Map());
  const ids = JSON.stringify([...new Set(segments.filter(s => s.type === 'video' && s.assetId).map(s => s.assetId))].sort());
  const load = useCallback(async (assetIds) => {
    if (!assetIds.length || (!canvasId && !projectId)) return;
    const controller = new AbortController();
    for (const id of assetIds) requests.current.set(id, controller);
    function publish(result) {
      const next = {};
      for (const id of assetIds) if (requests.current.get(id) === controller) next[id] = result(id);
      if (Object.keys(next).length) setView(old => ({ scope, sources: { ...(old?.scope === scope ? old.sources : {}), ...next } }));
    }
    publish(() => ({ status: 'loading' }));
    try {
      const assets = await readCompositionAssets(projectId, assetIds, { signal: controller.signal, canvasId });
      const urls = new Map(assets.filter(asset => asset.type === 'video').map(asset => [asset.id, compositionMediaSource(asset)]));
      publish(id => urls.has(id) ? { status: 'ready', url: urls.get(id) } : { status: 'failed', error: '原视频地址不可用' });
    } catch (error) {
      publish(() => ({ status: 'failed', error: error.message }));
    }
  }, [projectId, canvasId, scope]);
  const refresh = useCallback(id => load([id]), [load]);
  const cancel = useCallback(() => {
    for (const request of requests.current.values()) request.abort();
    requests.current.clear();
  }, []);
  useEffect(() => {
    if (enabled) load(JSON.parse(ids));
    return cancel;
  }, [ids, enabled, load, cancel]);
  const reset = useCallback(() => { cancel(); setView(null); }, [cancel]);
  return { sources: enabled && view?.scope === scope ? view.sources : {}, refresh, reset };
}
