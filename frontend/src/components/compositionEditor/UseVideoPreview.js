import { useCallback, useEffect, useRef, useState } from 'react';
import { apiCompositionPreview } from '../../api/CompositionPreview';
import { useCompositionEditorStore } from '../../stores/compositionEditorStore';

/** 画布和分集只读取已签名素材。媒体加载失败时按原作用域续签，切换时取消旧请求。 */
export function useVideoPreview(assetId, projectId) {
  const canvasId = useCompositionEditorStore(state => state.canvasId);
  const [generation, setGeneration] = useState(0);
  const [state, setState] = useState(null);
  const operation = useRef(null);
  const key = JSON.stringify([canvasId, projectId, assetId, generation]);
  useEffect(() => {
    if (!assetId || (!canvasId && !projectId)) return;
    const controller = new AbortController();
    let timer, attempt = 0, lastData = null;
    const update = (value) => { if (!controller.signal.aborted) setState({ ...value, assetId, key }); };
    const fail = (error) => update({ status: 'failed', error: error.message, data: lastData });
    const schedule = (error) => {
      if (controller.signal.aborted || timer) return;
      if (attempt >= 3) { fail(error); return; }
      update({ status: 'loading', data: lastData });
      timer = setTimeout(request, [1000, 2000, 4000][attempt++]);
    };
    async function request() {
      timer = undefined;
      const deadline = AbortSignal.timeout(300000);
      const signal = AbortSignal.any([controller.signal, deadline]);
      try {
        const data = await apiCompositionPreview(assetId, { signal, projectId, canvasId });
        lastData = data;
        update({ status: 'ready', data, attempt });
      } catch (error) {
        if (controller.signal.aborted) return;
        if (deadline.aborted) fail(new Error('预览视频处理超时'));
        else if (error.isNetworkError || error.status >= 500) schedule(error);
        else fail(error);
      }
    }
    operation.current = schedule;
    request();
    return () => { controller.abort(); clearTimeout(timer); operation.current = null; };
  }, [assetId, key, projectId, canvasId]);
  const retry = useCallback(() => setGeneration((n) => n + 1), []);
  const mediaError = useCallback(() => operation.current?.(new Error('预览视频加载失败')), []);
  const current = state?.key === key ? state : { assetId, status: assetId ? 'loading' : 'idle', data: null };
  return { ...current, retry, mediaError };
}
