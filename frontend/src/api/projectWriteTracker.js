import { getAuthSessionGeneration } from './request.js';

// 只观察已有的手动写入，不串行请求，也不改变调用方收到的结果。
const pending = new Map();

export function trackProjectWrite(promise) {
  const session = getAuthSessionGeneration();
  const writes = pending.get(session) ?? new Set();
  pending.set(session, writes);
  writes.add(promise);
  const remove = () => {
    writes.delete(promise);
    if (!writes.size) pending.delete(session);
  };
  promise.then(remove, remove);
  return promise;
}

export async function waitPendingProjectWrites(session) {
  while (pending.has(session)) await Promise.allSettled(pending.get(session));
}
