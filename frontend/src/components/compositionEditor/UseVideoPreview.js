import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { apiCompositionPreview } from '../../api/CompositionPreview';
import { useCompositionMediaSource } from './UseCompositionMediaSource';

export const CompositionVideoSources = createContext(null);

export function useVideoPreview(projectId, assetId, quality) {
  const sources = useContext(CompositionVideoSources);
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null);
  const [loadedRatio, setLoadedRatio] = useState(null);
  const key = JSON.stringify([projectId, assetId, quality, attempt]);
  const current = result?.key === key ? result : null;
  const media = useCompositionMediaSource(current?.source?.url, attempt);

  useEffect(() => {
    if (!assetId || !projectId) return;
    const controller = new AbortController();
    apiCompositionPreview(projectId, assetId, { signal: controller.signal, quality, sources }).then(source => {
      if (!controller.signal.aborted) setResult({ key, source });
    }).catch(cause => {
      if (!controller.signal.aborted) setError({ key, message: cause.message });
    });
    return () => controller.abort();
  }, [assetId, projectId, quality, key, sources]);

  const failedUrl = current?.source.url;
  const retry = useCallback(() => {
    if (failedUrl) sources?.expire(assetId, failedUrl);
    setAttempt(value => value + 1);
  }, [assetId, failedUrl, sources]);
  const mediaError = useCallback(() => setError({ key, message: '预览视频加载失败' }), [key]);
  const reportSize = useCallback((num, den) => {
    if (num > 0 && den > 0) setLoadedRatio({ key, ratio: { num, den } });
  }, [key]);
  const ratio = loadedRatio?.key === key ? loadedRatio.ratio : current?.source?.ratio;
  const data = useMemo(() => ({ source: { display_aspect_ratio: ratio }, preview: { url: media.source } }), [ratio, media.source]);
  const message = (error?.key === key ? error.message : null) || media.error;
  return { status: message ? 'failed' : media.source ? 'ready' : 'loading', data, error: message, retry, mediaError, reportSize };
}
