import { isCanvasNetworkError } from './CanvasEditLease.js';

// 请求幂等与版本串行由 CanvasSaveSession 负责。
export function createCanvasAutosave({ schedule = setTimeout, cancel = clearTimeout, onError, onState = () => {} }) {
  let current;
  let saved;
  let persist;
  let writable = false;
  let timer;
  let running = null;
  let disposed = false;
  let state = 'idle';
  let statusTimer;
  let requests = 0;
  let blocked;
  let conflict = false;
  const publish = (next) => {
    if (disposed) return;
    cancel(statusTimer);
    statusTimer = undefined;
    state = next;
    onState(next);
  };
  queueMicrotask(() => { if (!disposed) onState(state); });
  const dirty = () => current !== undefined && (current !== saved || running !== null);
  const clear = () => { cancel(timer); timer = undefined; };
  const flush = async () => {
    clear();
    if (disposed) return false;
    if (running) return running;
    if (current === saved) return true;
    if (!writable) return false;
    running = Promise.resolve().then(() => disposed ? false : persist());
    try { return await running; }
    catch (error) {
      blocked = { key: current, network: isCanvasNetworkError(error) };
      conflict = error.status === 409;
      clear();
      throw error;
    }
    finally { running = null; }
  };
  const update = (key, canSave, save) => {
    if (disposed) return;
    persist = save;
    writable = canSave;
    if (current === undefined) saved = key;
    const changed = current !== key;
    current = key;
    if (changed || !canSave) clear();
    if (changed) blocked = undefined;
    if (changed) publish(requests ? 'saving' : current === saved ? 'idle' : 'pending');
    if (current !== saved && !conflict && current !== blocked?.key && canSave && timer === undefined) {
      timer = schedule(() => {
        timer = undefined;
        if (running) {
          running.finally(() => {
            if (!disposed) update(current, writable, persist);
          }).catch(() => {});
          return;
        }
        flush().catch((error) => { if (!disposed) onError(error); });
      }, 1000);
    }
  };
  return {
    dirty, flush, update,
    resumeAfterRefresh() {
      if (!blocked?.network || current === saved || disposed) return;
      blocked = undefined;
      publish('pending');
      update(current, writable, persist);
    },
    start() { if (!disposed) { requests++; publish('saving'); } },
    fail(error) {
      if (disposed) return;
      if (error?.status === 409) conflict = true;
      requests = Math.max(0, requests - 1);
      publish('error');
    },
    // 只在同步前没有本地改动时采纳服务端回填，不能把并发编辑标成已保存。
    adopt(previous, next) {
      if (disposed || requests || running || previous !== saved) return;
      saved = next;
      if (current === saved) { clear(); publish('idle'); }
    },
    acknowledge(key) {
      if (disposed) return;
      conflict = false;
      blocked = undefined;
      saved = key;
      const completed = requests > 0;
      requests = Math.max(0, requests - 1);
      if (requests) publish('saving');
      else if (current !== undefined && current !== saved) publish('pending');
      else if (completed) {
        publish('success');
        statusTimer = schedule(() => { if (state === 'success') publish('idle'); }, 1000);
      }
    },
    dispose() { disposed = true; clear(); cancel(statusTimer); },
  };
}

export function hasIncompleteCanvasAsset(nodes) {
  return nodes.some(node => {
    const asset = node.data?.asset;
    return asset && ((!asset.asset_id && !asset.liveMaterialAssetId) || asset.uploadStatus === 'uploading' || asset.uploadStatus === 'error');
  });
}

// 仅后端已受理的任务能在重新进入画布时恢复。
export function awaitingCanvasSubmission(node) {
  const data = node.data || {};
  const text = data.textSubmission;
  if (node.type === 'text' && ['preparing', 'queued', 'running'].includes(text?.status)) {
    return !text.taskId || text.status === 'preparing';
  }
  if (!data.generating && !data.generationPending && !data.submissionLocked) return false;
  return Boolean(data.submissionLocked || !data.generationTaskIds?.some(Boolean));
}

