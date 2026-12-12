/** 逐任务持久化；旧记录只读兼容，独立任务互不封锁。 */
export function createCreationPendingStore(getStorage) {
  const prefix = 'miioo_creation_task:';
  const memory = new Map();
  const active = new Set();
  const key = task => prefix + JSON.stringify([String(task.ownerId), task.genId]);
  const valid = task => task && typeof task.genId === 'string'
    && ['image', 'video', 'dubbing', 'music'].includes(task.genType)
    && Number.isSafeInteger(task.count) && task.count > 0;
  const read = () => {
    const records = new Map();
    try {
      const storage = getStorage();
      try {
        const legacy = JSON.parse(storage.getItem('miioo_pending_tasks') || '[]');
        if (Array.isArray(legacy)) for (const task of legacy) {
          if (valid(task)) records.set(key(task), task);
        }
      } catch { /* 损坏旧数据保留，不阻断独立任务。 */ }
      for (let i = 0; i < storage.length; i++) {
        const id = storage.key(i);
        if (!id?.startsWith(prefix)) continue;
        try {
          const task = JSON.parse(storage.getItem(id));
          if (task?.finished) records.delete(id);
          else if (valid(task)) records.set(id, task);
        } catch { /* 单条损坏不影响其他任务。 */ }
      }
    } catch { /* 存储不可用时保持当前页内存任务。 */ }
    for (const [id, task] of memory) {
      if (task.finished) records.delete(id);
      else records.set(id, task);
    }
    return records;
  };
  const save = task => {
    const id = key(task);
    memory.set(id, task);
    try {
      const raw = JSON.stringify(task);
      getStorage().setItem(id, raw);
      if (getStorage().getItem(id) === raw) memory.delete(id);
    } catch { /* 内存保留任务；不得封锁独立新生成。 */ }
  };
  return {
    list(ownerId) {
      return [...read().values()].filter(task => ownerId != null && String(task.ownerId) === String(ownerId));
    },
    assertReady(ownerId) {
      if (ownerId == null || ownerId === '') throw new Error('请先登录后再生成');
    },
    save,
    // 终态标记覆盖旧整表中的记录，不改写其他标签页的任务。
    remove(ownerId, genId) { save({ ownerId, genId, finished: true }); },
    setActive(ownerId, genId, value) {
      const id = key({ ownerId, genId });
      if (value) active.add(id); else active.delete(id);
    },
    isActive(ownerId, genId) { return active.has(key({ ownerId, genId })); },
  };
}

export const creationPendingStore = createCreationPendingStore(() => localStorage);

const WORKBENCH_PREFIX = 'mio:workbench-job:';
const WORKBENCH_JOB_TYPES = new Set(['image', 'video', 'audio', 'clone', 'media']);
const WORKBENCH_JOB_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function workbenchPendingPrefix(userId) {
  return `${WORKBENCH_PREFIX}${encodeURIComponent(userId)}:`;
}

export function writeWorkbenchPending(userId, entry, storage = globalThis.localStorage) {
  if (!userId || !WORKBENCH_JOB_TYPES.has(entry.type) || !WORKBENCH_JOB_UUID.test(entry.id)) return;
  const key = `${workbenchPendingPrefix(userId)}${entry.type}:${entry.id}`;
  const pendingVideoRead = entry.type === 'video' && entry.recoveryDenied;
  if (!entry.active && !entry.recoverable && !pendingVideoRead && entry.status !== 'unknown'
    && !(entry.edit && ['completed', 'partial', 'succeeded'].includes(entry.status))) {
    storage.removeItem(key);
    return;
  }
  const record = {
    id: entry.id, type: entry.type, status: entry.status,
    active: entry.active, recoverable: entry.recoverable,
    hasAsyncIdentity: entry.hasAsyncIdentity === true,
    ...(entry.recoveryDenied ? { recoveryDenied: true, errorCode: entry.errorCode } : {}),
    ...(entry.type === 'clone' && entry.voiceRef ? { voiceRef: entry.voiceRef } : {}),
    ...(entry.edit ? { edit: {
      kind: entry.edit.kind, mode: entry.edit.mode, sourceId: entry.edit.sourceId,
      ...(entry.edit.journal ? { journal: { scope: entry.edit.journal.scope, requestId: entry.edit.journal.requestId } } : {}),
    } } : {}),
  };
  const prior = JSON.parse(storage.getItem(key) ?? 'null');
  record.hasAsyncIdentity ||= prior?.hasAsyncIdentity === true;
  storage.setItem(key, JSON.stringify(record));
}

export function readWorkbenchPending(userId, storage = globalThis.localStorage) {
  const jobs = [];
  if (!userId || !storage) return jobs;
  const prefix = workbenchPendingPrefix(userId);
  for (let index = 0; index < storage.length; index++) {
    const key = storage.key(index);
    if (!key?.startsWith(prefix)) continue;
    try {
      const entry = JSON.parse(storage.getItem(key));
      if (entry && WORKBENCH_JOB_TYPES.has(entry.type) && WORKBENCH_JOB_UUID.test(entry.id)) jobs.push(entry);
    } catch {
      // A malformed record contributes no server identity.
    }
  }
  return jobs;
}
