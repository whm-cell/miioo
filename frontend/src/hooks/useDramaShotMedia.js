import { useCallback, useEffect, useRef, useState } from 'react';
import { getAuthRequestSignal } from '../api/request.js';
import { finishDramaShotMediaTask, getDramaShotMediaTasks, isDramaShotCandidateEdit } from '../utils/DramaShotMediaTasks.js';
import { showGlobalToast } from '../stores/toastStore.js';

export default function useDramaShotMedia({ projectId, episodeId, ownerId, apply }) {
  const [states, setStates] = useState({});
  const current = useRef(null);
  const applyRef = useRef(apply);
  useEffect(() => { applyRef.current = apply; }, [apply]);

  const run = useCallback(async (shotId, type, prepare, {
    announce = true, propagateError = false, describe, recoverOriginal, readAcceptedOnly, onAccepted,
  } = {}) => {
    const scope = current.current;
    const key = `${type}:${shotId}`;
    if (!scope || scope.signal.aborted || scope.active.has(shotId)) return null;
    const { signal } = scope;
    scope.active.add(shotId);
    setStates(previous => ({ ...previous, [key]: 'running' }));
    const readPending = () => getDramaShotMediaTasks(projectId, episodeId, ownerId)
      .find(task => task.shotId === shotId && task.type === type);
    try {
      const pending = readPending();
      const details = await describe?.(signal);
      const command = pending || recoverOriginal || readAcceptedOnly ? undefined : await prepare?.(signal, details);
      signal.throwIfAborted();
      const completed = await finishDramaShotMediaTask({
        projectId, episodeId, ownerId, shotId, type, command, selection: details?.selection, recoverOriginal, readAcceptedOnly, signal,
        apply: task => applyRef.current(task, signal), onAccepted,
      });
      if (!signal.aborted && completed && announce) {
        showGlobalToast(type === 'frame' ? '选帧图片已添加到镜头候选' : type === 'video-trim' ? '裁剪视频已添加到镜头候选' : '分镜媒体已生成', 'success');
      }
      return completed;
    } catch (error) {
      if (propagateError) {
        if (!signal.aborted && isDramaShotCandidateEdit(type) && readPending()) error.recoverOriginalMediaTask = true;
        throw error;
      }
      if (!signal.aborted) showGlobalToast(error.message, 'error', { compact: true });
      return null;
    } finally {
      scope.active.delete(shotId);
      if (!signal.aborted) {
        let pending = false;
        try { pending = Boolean(readPending()); }
        catch { /* The failed task storage already reported its error. */ }
        setStates(previous => ({ ...previous, [key]: pending ? 'pending' : undefined }));
      }
    }
  }, [episodeId, ownerId, projectId]);

  useEffect(() => {
    if (!projectId || !episodeId || !ownerId) return;
    const controller = new AbortController();
    const signal = getAuthRequestSignal(controller.signal);
    current.current = { signal, active: new Set() };
    queueMicrotask(() => {
      if (signal.aborted) return;
      setStates({});
      try {
        const pending = getDramaShotMediaTasks(projectId, episodeId, ownerId);
        pending.forEach(task => {
          void run(task.shotId, task.type, undefined, { readAcceptedOnly: isDramaShotCandidateEdit(task.type) });
        });
      } catch (error) {
        showGlobalToast(error.message, 'error');
      }
    });
    return () => controller.abort();
  }, [episodeId, ownerId, projectId, run]);

  return { run, states };
}
