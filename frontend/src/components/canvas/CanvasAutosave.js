import { isCanvasNetworkError } from './CanvasEditLease.js';

// 请求幂等与版本串行由 CanvasSaveSession 负责。
export function createCanvasAutosave({ schedule = setTimeout, cancel = clearTimeout, onError, onState = () => {} }) {
  let current;
  let saved;
  let pendingMedia = false;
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
  // 撤销后重做可能恢复相同文档，但上次 PATCH 后的媒体登记已被撤销打断。
  const needsSave = () => current !== undefined && (current !== saved || pendingMedia);
  const dirty = () => needsSave() || running !== null;
  const clear = () => { cancel(timer); timer = undefined; };
  const flush = async () => {
    clear();
    if (disposed) return false;
    if (running) return running;
    if (!needsSave()) return true;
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
  const scheduleSave = () => {
    if (disposed || !needsSave() || !writable || conflict || current === blocked?.key || timer !== undefined) return;
    timer = schedule(() => {
      timer = undefined;
      if (running) {
        running.finally(scheduleSave).catch(() => {});
        return;
      }
      flush().catch((error) => { if (!disposed) onError(error); });
    }, 1000);
  };
  const update = (key, canSave, save, hasPendingMedia = false) => {
    if (disposed) return;
    persist = save;
    writable = canSave;
    if (current === undefined) saved = key;
    const changed = current !== key || pendingMedia !== hasPendingMedia;
    current = key;
    pendingMedia = hasPendingMedia;
    if (changed || !canSave) clear();
    if (changed) blocked = undefined;
    if (changed) publish(requests ? 'saving' : needsSave() ? 'pending' : 'idle');
    scheduleSave();
  };
  return {
    dirty, flush, update,
    resumeAfterRefresh() {
      if (!blocked?.network || !needsSave() || disposed) return;
      blocked = undefined;
      publish('pending');
      scheduleSave();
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
      if (!needsSave()) { clear(); publish('idle'); }
    },
    acknowledge(key) {
      if (disposed) return;
      conflict = false;
      blocked = undefined;
      saved = key;
      const completed = requests > 0;
      requests = Math.max(0, requests - 1);
      if (requests) publish('saving');
      else if (needsSave()) {
        publish('pending');
        scheduleSave();
      } else if (completed) {
        clear();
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

