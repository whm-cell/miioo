/**
 * @file SharedCanvasPage.jsx
 * @structure-index
 *   分享状态与会话 L17，文件下载并续签 L23，匿名复制 L38。
 *   公开投影加载和清理 L47，沿用分享操作区 L65。
 *   2026-12-02 W5 接通公开预览、现有按钮的登录态克隆和公开画布文件。
 */
import { useEffect, useState } from 'react';
import { apiGetSharedCanvas, apiGetSharedCanvasAsset } from '../api/canvas';
import { readCanvasShareDocument, prepareCanvasShareMedia, safeCanvasMediaUrl } from '../components/canvas/CanvasShareDocument';
import { buildCanvasShareLink, copyCanvasShareLink } from '../components/canvas/CanvasShareLink';
import { useCanvasShareImport } from '../components/canvas/UseCanvasShareImport';
import SharedCanvasView from '../components/canvas/SharedCanvasView';
import { serializeSharedCanvasFile, downloadSharedCanvasFile } from '../components/canvas/SharedCanvasFile';
import { showGlobalToast } from '../stores/toastStore';

export default function SharedCanvasPage({ token }) {
  const clone = useCanvasShareImport(token);
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState({ loading: true });
  const [copying, setCopying] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const download = async () => {
    if (downloading || state.loading || state.error || state.token !== token || !state.payload) return;
    setDownloading(true);
    try {
      const text = await serializeSharedCanvasFile(state.payload, state.graph, {
        signAsset: async (assetId, signal) => {
          const asset = await apiGetSharedCanvasAsset(token, assetId, { signal });
          if (asset.assetId !== assetId) throw new Error('签发地址与素材编号不匹配');
          return safeCanvasMediaUrl(asset.url);
        },
      });
      downloadSharedCanvasFile(text, state.title);
    } catch (error) { showGlobalToast(error.message || '下载画布失败，请重试', 'error'); }
    finally { setDownloading(false); }
  };
  const copy = async () => {
    if (copying) return;
    setCopying(true);
    try {
      await copyCanvasShareLink(buildCanvasShareLink(window.location.origin, token));
      showGlobalToast('链接已复制', 'success');
    } catch (error) { showGlobalToast(error.message || '复制失败', 'error'); }
    finally { setCopying(false); }
  };
  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      setState({ loading: true });
      try {
        if (!token) throw new Error('分享链接格式不正确');
        const payload = await apiGetSharedCanvas(token, { signal: controller.signal });
        const graph = await prepareCanvasShareMedia(readCanvasShareDocument(payload),
          (assetId, signal) => apiGetSharedCanvasAsset(token, assetId, { signal }), { signal: controller.signal });
        if (!controller.signal.aborted) setState({ loading: false, title: typeof payload.title === 'string' ? payload.title : '', graph, payload, token });
      } catch (error) {
        if (!controller.signal.aborted) setState({ loading: false, error: error.status === 404 || error.code === 'SHARE_NOT_FOUND'
          ? '分享链接已失效，或画布已停止分享' : error.message || '加载失败，请稍后重试' });
      }
    }
    load();
    return () => controller.abort();
  }, [token, attempt]);
  return <SharedCanvasView {...state} downloading={downloading} canDownload={Boolean(state.payload) && state.token === token} onDownload={download} copying={clone.signedIn ? clone.busy : copying}
    shareActionLabel={clone.signedIn ? '克隆到我的画布' : '复制链接'}
    shareActionDisabled={clone.signedIn && (state.loading || Boolean(state.error) || state.token !== token)}
    onCopy={clone.signedIn ? clone.clone : copy} onRetry={() => setAttempt((value) => value + 1)} />;
}
