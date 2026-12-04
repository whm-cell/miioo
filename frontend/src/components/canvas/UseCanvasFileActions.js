import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { apiGetCanvasNodeResults, apiGetCanvasShareStatus, apiGetOwnedCanvasExportAsset, apiUpdateCanvasShare } from '../../api/canvas';
import { resolveAssets } from '../../api/AssetLibrary';
import { uploadCanvasAsset } from '../../api/canvasAssets';
import { getAuthRequestSignal, getAuthSessionGeneration } from '../../api/request';
import { showGlobalToast } from '../../stores/toastStore';
import { CANVAS_FILE_LIMIT, mergeCanvasFile, parseCanvasFile, prepareCanvasFileImport, serializeCanvasFile } from './CanvasFile';
import { getCanvasFailureReason } from './CanvasFailureFeedback';
import { copyCanvasShareLink, enableAndCopyCanvasShare } from './CanvasShareLink';
import { downloadSharedCanvasFile } from './SharedCanvasFile';

export function useCanvasFileActions({ nodes, setNodes, name, flowInstance, canvasId, persistCanvas, getNodes, readOnly }) {
  const inputRef = useRef(null);
  const busy = useRef(false);
  const scope = useRef(null);
  const latestExport = useRef(null);
  const latestRetry = useRef(null);
  const [focusIds, setFocusIds] = useState(null);
  useEffect(() => {
    const controller = new AbortController();
    const owner = { signal: getAuthRequestSignal(controller.signal), generation: getAuthSessionGeneration() };
    scope.current = owner;
    return () => { controller.abort(); scope.current = null; };
  }, [canvasId]);
  useEffect(() => {
    if (!focusIds || !flowInstance) return;
    const frame = requestAnimationFrame(() => {
      flowInstance.fitView({ nodes: focusIds.map((id) => ({ id })), padding: 0.2, maxZoom: 1, duration: 300 });
      setFocusIds(null);
    });
    return () => cancelAnimationFrame(frame);
  }, [focusIds, flowInstance, nodes]);

  const run = async (action) => {
    const owner = scope.current;
    if (busy.current || !owner || owner.signal.aborted) return;
    busy.current = true;
    const active = () => scope.current === owner && !owner.signal.aborted && getAuthSessionGeneration() === owner.generation;
    try { return await action(active, owner.signal); }
    catch (error) { if (active()) showGlobalToast(error.message ?? '画布操作失败', 'error'); }
    finally { busy.current = false; }
  };
  const reportSaveError = useCallback((error) => {
    const owner = scope.current;
    if (!owner || owner.signal.aborted) return;
    const isRevision = error.code === 'REVISION_CONFLICT';
    const isSize = error.status === 413;
    const message = isRevision ? '画布已在其他窗口修改。请下载当前草稿，再刷新读取最新版本。'
      : isSize ? '画布保存超过 2 MiB。可下载草稿，减少内容再保存。'
        : `画布保存失败：${getCanvasFailureReason(error)}`;
    showGlobalToast(message, 'error', { action: { label: isRevision || isSize ? '下载画布' : '重试保存',
      onClick: () => {
        if (scope.current !== owner) return;
        return isRevision || isSize ? latestExport.current?.() : latestRetry.current?.();
      } },
    });
  }, []);

  const actions = {
    reportSaveError,
    inputRef,
    open: () => { if (!readOnly && !busy.current) inputRef.current?.click(); },
    importFile: (event) => {
      const file = event.target.files?.[0];
      event.target.value = '';
      if (!file || readOnly) return;
      return run(async (active, signal) => {
        if (file.size > CANVAS_FILE_LIMIT) throw new Error('画布文件不能超过100MB');
        const parsed = parseCanvasFile(await file.text());
        if (!active()) return;
        if (!parsed.document.records.length) throw new Error('画布文件中没有可导入的节点');
        const imported = await prepareCanvasFileImport(parsed, uploadCanvasAsset, { signal });
        if (!active()) return;
        let ids;
        setNodes((current) => {
          const merged = mergeCanvasFile(current, imported);
          ids = merged.slice(current.length).filter((node) => !node.parentId).map((node) => node.id);
          return merged;
        });
        try {
          if (!await persistCanvas()) throw new Error('画布尚未加载完成');
        } catch (error) { if (active()) reportSaveError(error); return; }
        if (!active()) return;
        setFocusIds(ids);
        showGlobalToast('画布文件已合并导入', 'success');
      });
    },
    share: (action) => {
      if (action === 'copy-link') return run(async (active, signal) => {
        if (readOnly || !await persistCanvas(true)) throw new Error('当前画布尚不能分享');
        if (!active()) return;
        const copied = await enableAndCopyCanvasShare({
          canvasId, origin: window.location.origin,
          enable: async (id) => {
            const current = await apiGetCanvasShareStatus(id, { signal });
            return current.enabled ? current : apiUpdateCanvasShare(id, { enabled: true, signal });
          },
          copy: copyCanvasShareLink, active,
        });
        if (copied) showGlobalToast('链接已复制，展示服务端已保存的版本', 'success');
      });
      if (action !== 'export-canvas') return;
      return run(async (active, signal) => {
        let omitted = 0;
        const text = await serializeCanvasFile(getNodes(), name, {
          viewport: flowInstance?.getViewport(), signal,
          readBatches: (nodeId, taskSignal) => apiGetCanvasNodeResults(canvasId, nodeId, { signal: taskSignal }),
          canExportAsset: async (assetId, requestSignal) => {
            try {
              await apiGetOwnedCanvasExportAsset(assetId, { signal: requestSignal });
              return true;
            } catch (error) {
              if (error.status === 404) return false;
              throw error;
            }
          },
          signAsset: async (assetId, requestSignal) => {
            const context = await resolveAssets({ canvasId, assetIds: [assetId], signal: requestSignal });
            if (context.assets[0]?.available) return context.assets[0].originalUrl;
            const activeAsset = await resolveAssets({ assetIds: [assetId], signal: requestSignal });
            return activeAsset.assets[0]?.originalUrl;
          },
          onOmitted: () => { omitted += 1; },
        });
        if (!active()) return;
        downloadSharedCanvasFile(text, name);
        if (omitted) showGlobalToast(`已导出画布，${omitted} 项无原件导出权限的素材保留原位置`, 'warning');
      });
    },
  };
  useLayoutEffect(() => {
    latestExport.current = () => actions.share('export-canvas');
    latestRetry.current = () => persistCanvas(true).catch(reportSaveError);
  });
  return actions;
}
