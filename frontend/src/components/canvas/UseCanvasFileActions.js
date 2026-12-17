import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { apiGetCanvasNodeResults, apiGetCanvasShareStatus, apiGetOwnedCanvasExportAsset, apiUpdateCanvasShare } from '../../api/canvas';
import { resolveAssets } from '../../api/AssetLibrary';
import { uploadCanvasAsset } from '../../api/canvasAssets';
import { getAuthRequestSignal, getAuthSessionGeneration } from '../../api/request';
import { showGlobalToast } from '../../stores/toastStore';
import { CANVAS_FILE_LIMIT, parseCanvasFile, serializeCanvasFile } from './CanvasFile';
import { completeCanvasFileNode, decodeCanvasFileMedia, previewCanvasFileNodes, uploadCanvasFileMedia, validateCanvasFileImport } from './CanvasFileImport';
import { setCanvasSelection } from './CanvasGroups';
import { getCanvasFailureReason } from './CanvasFailureFeedback';
import { copyCanvasShareLink, enableAndCopyCanvasShare } from './CanvasShareLink';
import { downloadSharedCanvasFile } from './SharedCanvasFile';

// 系统回写保护只接受相同节点集合，暂存的结构增删走无历史的加载入口。
const STAGING = { origin: 'load', record: false };
const UPDATE = { origin: 'system', record: false };

function releaseImport(session, setNodes, importBlockingRef) {
  session.controller.abort();
  if (session.stagedNodeIds.size) {
    setNodes((current) => current.filter((node) => !session.stagedNodeIds.has(node.id)), STAGING);
  }
  for (const asset of session.previews.values()) URL.revokeObjectURL(asset.url);
  session.previews.clear();
  importBlockingRef.current = false;
}

export function useCanvasFileActions({ nodes, setNodes, name, flowInstance, canvasId, importBlockingRef,
  persistCanvas, refreshMedia, getNodes, readOnly }) {
  const inputRef = useRef(null);
  const scope = useRef(null);
  const latestExport = useRef(null);
  const latestRetry = useRef(null);
  const [focusIds, setFocusIds] = useState(null);
  const [importTask, setImportTask] = useState(null);
  useEffect(() => {
    const controller = new AbortController();
    const owner = { signal: getAuthRequestSignal(controller.signal), generation: getAuthSessionGeneration() };
    scope.current = owner;
    owner.signal.addEventListener('abort', () => {
      const session = owner.importing;
      if (session) {
        releaseImport(session, setNodes, importBlockingRef);
        owner.importing = null;
        setImportTask(null);
      }
      setFocusIds(null);
    }, { once: true });
    return () => { controller.abort(); scope.current = null; };
  }, [canvasId, setNodes, importBlockingRef]);
  useEffect(() => {
    if (!focusIds || !flowInstance) return;
    const frame = requestAnimationFrame(() => {
      const duration = scope.current?.importing?.stagedNodeIds.size ? 0 : 300;
      flowInstance.fitView({ nodes: focusIds.map((id) => ({ id })), padding: 0.2, maxZoom: 1, duration });
      setFocusIds(null);
    });
    return () => cancelAnimationFrame(frame);
  }, [focusIds, flowInstance, nodes]);

  const run = async (action) => {
    const owner = scope.current;
    if (!owner || owner.signal.aborted || owner.busy || owner.importing) return;
    owner.busy = true;
    const active = () => scope.current === owner && !owner.signal.aborted && getAuthSessionGeneration() === owner.generation;
    try { return await action(active, owner.signal); }
    catch (error) { if (active()) showGlobalToast(error.message ?? '画布操作失败', 'error'); }
    finally { owner.busy = false; }
  };
  const reportSaveError = useCallback((error) => {
    const owner = scope.current;
    if (!owner || owner.signal.aborted) return;
    const isRevision = error.code === 'REVISION_CONFLICT';
    const isSize = error.status === 413;
    let message;
    if (isRevision) message = '画布已在其他窗口修改。请下载当前草稿，再刷新读取最新版本。';
    else if (isSize && error.saveScope === 'node-result') {
      message = `节点「${error.nodeLabel || error.nodeId}」的文本结果超过 256 KiB 上限。可下载草稿，缩短文本再保存。`;
    } else if (isSize) message = '画布保存超过 2 MiB。可下载草稿，减少内容再保存。';
    else message = `画布保存失败：${getCanvasFailureReason(error)}`;
    showGlobalToast(message, 'error', { action: { label: isRevision || isSize ? '下载画布' : '重试保存',
      onClick: () => {
        if (scope.current !== owner) return;
        return isRevision || isSize ? latestExport.current?.() : latestRetry.current?.();
      } },
    });
  }, []);

  const closeImport = (session) => {
    const owner = scope.current;
    if (owner?.importing !== session) return;
    owner.importing = null;
    releaseImport(session, setNodes, importBlockingRef);
    if (session.stagedNodeIds.size) {
      setFocusIds(null);
      if (session.viewport) flowInstance.setViewport(session.viewport);
    }
    setImportTask(null);
  };

  const commitImport = async (session) => {
    session.committing = true;
    const { plan, uploadedByKey, stagedNodeIds, total, controller } = session;
    const current = getNodes();
    const live = stagedNodeIds.size ? current.filter((node) => stagedNodeIds.has(node.id))
      : Array.from(plan.values(), (item) => item.node);
    if (!live.length) return closeImport(session);
    setImportTask({ kind: 'committing', total });
    const ready = live.map((node) => completeCanvasFileNode(node, plan.get(node.id), uploadedByKey));
    // 同步移除临时层，再把存活节点作为一次新增记入历史，保留上传期间的其他编辑。
    if (stagedNodeIds.size) {
      setNodes(current.filter((node) => !stagedNodeIds.has(node.id)), STAGING);
      stagedNodeIds.clear();
    }
    const accepted = setNodes((existing) => total ? [...existing, ...ready]
      : setCanvasSelection([...existing, ...ready], session.focusIds));
    if (accepted === false) throw new Error('当前画布操作受限，请稍后再导入');
    if (!total) setFocusIds(session.focusIds);
    const importIds = new Set(ready.map((node) => node.id));
    importBlockingRef.current = false;
    try {
      if (!await persistCanvas(false, { importIds })) throw new Error('画布尚未加载完成');
    } catch (error) {
      if (!controller.signal.aborted) reportSaveError(error);
      closeImport(session);
      return;
    }
    if (controller.signal.aborted) return;
    const mediaIds = ready.filter((node) => node.data.asset).map((node) => node.id);
    try {
      if (mediaIds.length) await refreshMedia(mediaIds, controller.signal);
    } catch (error) {
      if (!controller.signal.aborted) showGlobalToast(`画布已保存，媒体预览刷新失败：${getCanvasFailureReason(error)}`, 'warning');
      closeImport(session);
      return;
    }
    if (controller.signal.aborted) return;
    closeImport(session);
    showGlobalToast('画布文件已合并导入', 'success');
  };

  const uploadImport = async (session, keys) => {
    const { plan, total, controller, uploadedByKey, files } = session;
    const failedByKey = new Map();
    const isLive = (key) => getNodes().some((node) => plan.get(node.id)?.keys.has(key));
    const onProgress = () => setImportTask({ kind: 'uploading', completed: uploadedByKey.size, total });
    const markFailures = () => setNodes((current) => current.map((node) => {
      const item = plan.get(node.id);
      if (!item?.keys.size) return node;
      const key = [...item.keys].find((key) => failedByKey.has(key));
      const status = { uploadStatus: key ? 'error' : 'uploading',
        uploadError: key ? getCanvasFailureReason(failedByKey.get(key)) : null };
      const data = { ...node.data };
      if (data.asset) data.asset = { ...data.asset, ...status };
      else data.pendingCanvasUpload = { owner: 'canvas-file', asset: status };
      return { ...node, data };
    }), UPDATE);
    if (session.failedByKey.size) {
      session.failedByKey.clear();
      markFailures();
      onProgress();
    }
    // 队列已跳过的节点可能被撤销删除。仅在批次完成时补齐重新存活且尚未上传的键。
    let pending = keys;
    while (pending.length) {
      await uploadCanvasFileMedia(pending, uploadCanvasAsset, { files, signal: controller.signal,
        uploadedByKey, failedByKey, isLive, onProgress });
      controller.signal.throwIfAborted();
      pending = [...files.keys()].filter((key) => !uploadedByKey.has(key) && !failedByKey.has(key) && isLive(key));
    }
    for (const key of failedByKey.keys()) if (!isLive(key)) failedByKey.delete(key);
    if (!failedByKey.size) return commitImport(session);
    session.failedByKey = failedByKey;
    markFailures();
    setImportTask({ kind: 'failed', completed: uploadedByKey.size, total, failedCount: failedByKey.size,
      message: getCanvasFailureReason(failedByKey.values().next().value) });
  };

  const startImport = async (session, file) => {
    importBlockingRef.current = true;
    if (file.size > CANVAS_FILE_LIMIT) throw new Error('画布文件不能超过100MB');
    const text = await file.text();
    const { signal } = session.controller;
    signal.throwIfAborted();
    const parsed = parseCanvasFile(text);
    session.viewport = flowInstance?.getViewport();
    const { plan, referencedKeys } = validateCanvasFileImport(parsed, getNodes(), session.viewport);
    session.plan = plan;
    session.focusIds = Array.from(plan.values(), (item) => item.node).filter((node) => !node.parentId).map((node) => node.id);
    session.total = referencedKeys.length;
    if (!session.total) return commitImport(session);
    setImportTask({ kind: 'uploading', completed: 0, total: session.total });
    session.files = decodeCanvasFileMedia(parsed.media, referencedKeys);
    for (const [key, input] of session.files) {
      session.previews.set(key, { url: URL.createObjectURL(input), name: input.name, contentType: input.type,
        asset_type: input.type.split('/')[0], source: 'local-upload', uploadStatus: 'uploading' });
    }
    const staged = previewCanvasFileNodes(plan, session.previews);
    session.stagedNodeIds = new Set(plan.keys());
    setNodes((current) => setCanvasSelection([...current, ...staged], session.focusIds), STAGING);
    setFocusIds(session.focusIds);
    return uploadImport(session, referencedKeys);
  };

  const failImport = (session, error) => {
    if (session.controller.signal.aborted) return;
    closeImport(session);
    showGlobalToast(error.saveScope === 'document' ? error.message : getCanvasFailureReason(error), 'error');
  };

  const actions = {
    reportSaveError,
    inputRef,
    importTask,
    open: () => {
      if (!readOnly && !scope.current?.busy && !scope.current?.importing) inputRef.current?.click();
    },
    importFile: (event) => {
      const file = event.target.files?.[0];
      event.target.value = '';
      const owner = scope.current;
      if (!file || readOnly || !owner || owner.signal.aborted || owner.busy || owner.importing) return;
      const session = { controller: new AbortController(), stagedNodeIds: new Set(), previews: new Map(),
        uploadedByKey: new Map(), failedByKey: new Map() };
      owner.importing = session;
      return startImport(session, file).catch((error) => failImport(session, error));
    },
    retryImport: () => {
      const session = scope.current?.importing;
      if (!session?.failedByKey.size) return;
      return uploadImport(session, [...session.failedByKey.keys()]).catch((error) => failImport(session, error));
    },
    cancelImport: () => {
      const session = scope.current?.importing;
      if (session && !session.committing) closeImport(session);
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
