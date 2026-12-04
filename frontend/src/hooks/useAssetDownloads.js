import { useCallback, useEffect, useRef, useState } from 'react';
import { prepareAssetDownload } from '../api/download';
import { createAssetDownloadStage, recoverAssetDownloadStages, releaseAssetDownload, saveAssetDownload } from '../utils/AssetDownloadOutput';

export default function useAssetDownloads(ownerId) {
  const [state, setState] = useState(null);
  const active = useRef(null);

  const discard = useCallback(() => {
    const task = active.current;
    active.current = null;
    task?.controller.abort();
    releaseAssetDownload(task?.output);
  }, []);

  const dismiss = useCallback(() => {
    discard();
    setState(null);
  }, [discard]);

  useEffect(() => {
    void recoverAssetDownloadStages();
    window.addEventListener('auth:session-changed', dismiss);
    return () => {
      window.removeEventListener('auth:session-changed', dismiss);
      discard();
    };
  }, [discard, dismiss]);

  const start = useCallback(async (input) => {
    if (!ownerId || active.current?.running || active.current?.saving) return;
    discard();
    const task = { input, running: true, controller: new AbortController() };
    active.current = task;
    const view = { ownerId, title: input.source ? '下载原文件' : '下载 ZIP' };
    setState({ ...view, status: 'working' });
    let lastUpdate = 0;
    try {
      const output = await prepareAssetDownload(input, {
        createStage: createAssetDownloadStage,
        signal: task.controller.signal,
        onProgress: (progress) => {
          const now = performance.now();
          if (active.current !== task || (lastUpdate && now - lastUpdate < 80
            && progress.processedEntries !== progress.totalEntries)) return;
          lastUpdate = now;
          setState({ ...view, status: 'working', progress });
        },
      });
      if (active.current !== task) {
        releaseAssetDownload(output);
        return;
      }
      task.output = output;
      setState({ ...view, status: 'ready', name: output.name });
    } catch (error) {
      if (active.current === task) setState({ ...view, status: 'error', error: error.message });
    } finally {
      task.running = false;
    }
  }, [discard, ownerId]);

  const save = async () => {
    const task = active.current;
    if (!task?.output || task.saving) return;
    task.saving = true;
    setState(previous => ({ ...previous, saving: true, error: undefined }));
    try {
      const status = await saveAssetDownload(task.output, { signal: task.controller.signal, browserOnly: task.browserOnly });
      if (active.current !== task) return;
      if (status === 'saved') {
        releaseAssetDownload(task.output);
        task.output = null;
      }
      setState(previous => ({ ...previous, status, saving: false }));
    } catch (error) {
      if (active.current !== task) return;
      if (error.name === 'SecurityError') task.browserOnly = true;
      const message = error.name === 'AbortError' ? undefined : (task.browserOnly
        ? '无法打开系统保存窗口，可改用浏览器下载'
        : '保存文件失败，请重试');
      setState(previous => ({ ...previous, browserOnly: task.browserOnly, error: message, saving: false }));
    } finally {
      task.saving = false;
    }
  };

  return {
    state: ownerId === state?.ownerId ? state : null,
    start,
    dismiss,
    save,
    retry: () => { if (active.current) void start(active.current.input); },
  };
}
