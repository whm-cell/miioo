import { useEffect, useRef, useState } from 'react';
import { Button } from '../ui';
import { getAuthRequestSignal, getAuthSessionUserId } from '../../api/request';
import { getErrorMessage } from '../../api/error';
import { useCompositionEditorStore } from '../../stores/compositionEditorStore';
import { finishDramaJianyingExport } from '../../utils/DramaJianyingExport';
import { downloadBlob } from '../../utils/downloadBlob';
import { startDownloadFeedback } from '../../utils/downloadFeedback';

export default function CompositionJianyingButton({ ready }) {
  const [busy, setBusy] = useState(false);
  const active = useRef(null);
  const compositionId = useCompositionEditorStore(state => state.compositionId);
  const disabled = useCompositionEditorStore(state => state.saving || !state.segments.some(segment => segment.assetId));
  useEffect(() => () => active.current?.abort(), [compositionId]);

  async function exportDraft() {
    const { projectId, episodeId } = useCompositionEditorStore.getState();
    const ownerId = getAuthSessionUserId();
    if (!ready || disabled || !ownerId || !compositionId || active.current) return;
    const controller = new AbortController();
    const signal = getAuthRequestSignal(controller.signal);
    active.current = controller;
    setBusy(true);
    const feedback = startDownloadFeedback('正在导出剪映工程包');
    try {
      const current = useCompositionEditorStore.getState;
      while (!signal.aborted && current().compositionId === compositionId && current().dirty) await current().save();
      signal.throwIfAborted();
      if (current().compositionId !== compositionId) throw new DOMException('当前草稿已切换', 'AbortError');
      await finishDramaJianyingExport({ projectId, episodeId, compositionId, ownerId, baseRevision: current().compositionRevision,
        signal, onProgress: feedback.setProgress, download: downloadBlob });
      await feedback.complete();
    } catch (error) {
      if (signal.aborted || error.name === 'AbortError') await feedback.complete();
      else await feedback.fail(getErrorMessage(error, '导出剪映工程包失败，请重试'));
    } finally {
      active.current = null;
      setBusy(false);
    }
  }

  return <Button size="large" variant="secondary" disabled={!ready || disabled || busy} loading={busy} onClick={exportDraft}>导出剪映格式</Button>;
}
