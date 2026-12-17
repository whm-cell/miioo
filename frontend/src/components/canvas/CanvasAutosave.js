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
  let blockedKey;
  let conflict = false;
  const publish = (next) => {
    if (disposed) return;
    cancel(statusTimer);
    statusTimer = undefined;
    state = next;
    onState(next);
  };
  queueMicrotask(() => { if (!disposed) onState(state); });
  const report = (completed = false) => {
    // 引用变化只意味着需要复核，选择、测量、旧请求回执都不能据此显示未保存。
    if (typeof current === 'function') return;
    if (current !== blockedKey) blockedKey = undefined;
    if (requests) publish('saving');
    else if (current !== undefined && current !== saved) publish('pending');
    else if (completed) {
      publish('success');
      statusTimer = schedule(() => { if (state === 'success') publish('idle'); }, 1000);
    } else if (state === 'pending' || state === 'error') publish('idle');
  };
  // 将待检查的快照替换为已算出的键。离开检查、flush 和保存回执共用一次比较。
  const readKey = (snapshot) => {
    if (typeof snapshot !== 'function') return snapshot;
    try { return snapshot(); }
    catch (error) {
      publish('error');
      onError(error);
      return null;
    }
  };
  const dirty = () => {
    if (disposed || current === undefined) return false;
    if (current === saved && current !== null) return running !== null;
    const deferred = typeof current === 'function';
    saved = readKey(saved);
    current = readKey(current);
    if (deferred && current !== blockedKey && !(current === null && state === 'error')) report();
    return current === null || current !== saved || running !== null;
  };
  const clear = () => { cancel(timer); timer = undefined; };
  const flush = async (automatic = false) => {
    if (disposed) return false;
    // 离开时等待在途保存，保留其后的编辑已排队的防抖。
    if (running) return running;
    clear();
    if (!dirty()) return true;
    if (!writable || current === null || (automatic && (conflict || current === blockedKey))) return false;
    const submitted = current;
    running = Promise.resolve().then(() => disposed || !writable ? false : persist());
    try { return await running; }
    catch (error) {
      blockedKey = submitted;
      conflict = error.status === 409;
      if (conflict || current === submitted) clear();
      throw error;
    }
    finally { running = null; }
  };
  const update = (key, canSave, save) => {
    if (disposed) return;
    persist = save;
    writable = canSave;
    if (saved === undefined) saved = key;
    const changed = current !== key;
    current = key;
    if (changed || !canSave) clear();
    if (changed) report();
    const needsCheck = typeof current === 'function' || (canSave && !conflict && current !== blockedKey);
    if (current !== saved && needsCheck && timer === undefined) {
      timer = schedule(() => {
        timer = undefined;
        if (running) {
          running.finally(() => {
            if (!disposed) update(current, writable, persist);
          }).catch(() => {});
          return;
        }
        flush(true).catch((error) => { if (!disposed) onError(error); });
      }, 1000);
    }
  };
  return {
    dirty, flush, update,
    disable() {
      clear();
      writable = false;
      current = saved = undefined;
    },
    start() { if (!disposed) { requests++; publish('saving'); } },
    fail() { if (!disposed) { requests = Math.max(0, requests - 1); publish('error'); } },
    acknowledge(key) {
      if (disposed) return;
      saved = key;
      conflict = false;
      blockedKey = undefined;
      const completed = requests > 0;
      requests = Math.max(0, requests - 1);
      if (completed && !requests) {
        current = readKey(current);
        if (current === saved) clear();
      }
      if (!(current === null && state === 'error')) report(completed);
    },
    dispose() { disposed = true; clear(); cancel(statusTimer); },
  };
}
