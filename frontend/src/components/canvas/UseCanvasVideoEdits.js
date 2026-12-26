import { useCallback, useEffect, useRef, useState } from 'react';
import { executeCanvasVideoEdit, submitCanvasVideoSceneEdit } from '../../api/CanvasVideoEdit';
import { projectRemoteOutputs } from './CanvasOutputRecovery';
import { showGlobalToast } from '../../stores/toastStore';
import { appendCanvasMediaEdit, beginCanvasMediaEdit, finishCanvasMediaEdit } from './CanvasImageEdits';
import { getCanvasOperationLocks } from './CanvasOperationGuards.js';
import { prepareCanvasMediaAsset } from './CanvasMediaSize';
import { getCanvasPermanentAssetId, isCanvasOutputProtected } from './CanvasAssets.js';
import { dispatchCanvasAssetsChanged } from '../../utils/canvasAssetsEvents';

export function useCanvasVideoEdits({ nodes, setNodes, canvasId, cancelPendingClicks, bridgeRef, onExecutionAccepted }) {
  const [editor, setEditor] = useState(null);
  const currentCanvas = useRef(null);
  const latestNodes = useRef(nodes);
  useEffect(() => { latestNodes.current = nodes; }, [nodes]);
  useEffect(() => {
    currentCanvas.current = canvasId;
    return () => { currentCanvas.current = null; };
  }, [canvasId]);
  const open = useCallback((nodeId, mode) => {
    const source = nodes.find((node) => node.id === nodeId);
    const asset = source?.data?.asset;
    if (source?.type !== 'video' || !asset?.url || asset.asset_type !== 'video'
      || !getCanvasPermanentAssetId(asset) || isCanvasOutputProtected(source)
      || getCanvasOperationLocks(nodes).upstreamProtected.has(nodeId)) return;
    cancelPendingClicks();
    const originalUrl = asset.originalUrl || asset.original_url || asset.download_url || asset.downloadUrl || asset.url;
    const submit = async (_sourceAsset, options, onStarted) => {
      const live = latestNodes.current.find((node) => node.id === nodeId);
      if (currentCanvas.current !== canvasId || !live || isCanvasOutputProtected(live)
        || getCanvasPermanentAssetId(live.data.asset) !== getCanvasPermanentAssetId(asset)
        || live.data.nodeResults?.currentResultId !== source.data.nodeResults?.currentResultId) {
        throw new Error('源节点已删除、结果已变化或受到任务保护，请重新打开编辑');
      }
      const operation = crypto.randomUUID();
      let started = false;
      setNodes((current) => {
        const next = beginCanvasMediaEdit(current, source, operation);
        started = next !== current;
        return next;
      }, { origin: 'system', record: false });
      if (!started) throw new Error('源节点受到任务保护，请重新打开编辑');
      let acceptedScene;
      try {
      const bridge = bridgeRef.current;
      const checkSource = () => {
        const node = bridge.getNodes().find(item => item.id === nodeId);
        if (currentCanvas.current !== canvasId || node?.data.canvasEditOperation !== operation ||
          getCanvasPermanentAssetId(node.data.asset) !== getCanvasPermanentAssetId(asset)) throw new Error('源节点已变化，请刷新画布');
      };
      if (options.mode === 'subtitle_remove' || options.mode === 'upscale') {
        acceptedScene = await submitCanvasVideoSceneEdit(bridge, source, options, operation, checkSource);
        if (currentCanvas.current === canvasId) onStarted?.();
        return acceptedScene;
      }
      const { result, targetNodeId, state } = await executeCanvasVideoEdit(bridge, source, options, operation, checkSource);
      const type = options.mode === 'frame_extract' ? 'image' : 'video';
      const url = type === 'image' ? result.original_url || result.image_url : result.video_url;
      const prepared = await prepareCanvasMediaAsset({ ...result, asset_type: type, url, originalUrl: url, name: result.name || (type === 'image' ? '视频选帧' : '编辑视频') });
      if (currentCanvas.current === canvasId) {
        let committed = false;
        const accepted = setNodes((current) => {
          const next = appendCanvasMediaEdit(current, source, prepared, targetNodeId, type, operation, true);
          committed = next !== current;
          return committed ? next.map(node => {
            if (node.id !== targetNodeId) return node;
            const remote = projectRemoteOutputs(node, state);
            return { ...remote, data: { ...remote.data, asset: prepared, resultAssetViews: { [result.asset_id]: prepared } } };
          }) : current;
        }, { origin: 'user-add' });
        if (!committed || accepted === false) {
          showGlobalToast('编辑结果未写回：源节点已删除、结果已变化或受到任务保护', 'error');
          return;
        }
        dispatchCanvasAssetsChanged(canvasId);
        onStarted?.();
        showGlobalToast(type === 'image' ? '选帧图片已保存' : '编辑视频已保存', 'success');
      }
      return result;
      } finally {
        if (currentCanvas.current === canvasId) {
          // 先释放编辑锁，后台追踪才能在同一轮更新中接管源节点。
          setNodes((current) => finishCanvasMediaEdit(current, nodeId, operation), { origin: 'system', record: false });
          if (acceptedScene) onExecutionAccepted?.(acceptedScene);
        }
      }
    };
    setEditor({
      canvasId,
      mode,
      submit,
      sourceAsset: {
        ...asset,
        canvas_id: canvasId,
        canvasEditScope: `${canvasId}:${nodeId}`,
        originalUrl,
        videoUrl: originalUrl,
      },
      videoUrl: originalUrl,
      originalVideoUrl: originalUrl,
      posterUrl: asset.posterUrl,
    });
  }, [nodes, setNodes, canvasId, cancelPendingClicks, bridgeRef, onExecutionAccepted]);
  return { editor: editor?.canvasId === canvasId ? editor : null, open, close: () => setEditor(null) };
}
