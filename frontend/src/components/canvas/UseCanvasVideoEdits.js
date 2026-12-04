import { useState } from 'react';
import { getAuthSessionGeneration } from '../../api/request';
import { getCanvasPermanentAssetId, isCanvasOutputProtected } from './CanvasAssets';
import { buildCanvasVideoEdit } from './CanvasExecutionParams';
import { getCanvasOperationLocks } from './CanvasOperationGuards';

export function useCanvasVideoEdits({ nodes, canvasId, cancelPendingClicks, start }) {
  const [editor, setEditor] = useState(null);
  const open = (nodeId, mode) => {
    if (!['选帧', '剪辑'].includes(mode)) return;
    const source = nodes.find((node) => node.id === nodeId);
    const asset = source?.data.asset;
    const expectedResultId = source?.data.canvasNodeState?.currentResultId;
    if (source?.type !== 'video' || !asset?.url || !getCanvasPermanentAssetId(asset) || !expectedResultId
      || isCanvasOutputProtected(source) || getCanvasOperationLocks(nodes).upstreamProtected.has(nodeId)) return;
    cancelPendingClicks();
    const originalUrl = asset.originalUrl ?? asset.url;
    const submit = async (_sourceAsset, options, onStarted) => {
      const targetNodeId = `media-${crypto.randomUUID()}`;
      const payload = buildCanvasVideoEdit(options, targetNodeId);
      await start(nodeId, payload, { expectedResultId, onAccepted: onStarted });
      return { accepted: true };
    };
    setEditor({ canvasId, session: getAuthSessionGeneration(), mode, submit, sourceAsset: asset,
      videoUrl: originalUrl, originalVideoUrl: originalUrl, posterUrl: asset.posterUrl });
  };
  return { editor: editor?.canvasId === canvasId && editor.session === getAuthSessionGeneration() ? editor : null,
    open, close: () => setEditor(null) };
}
