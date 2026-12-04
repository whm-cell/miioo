/**
 * 创作草稿临时存储。
 *
 * IndexedDB 支持结构化克隆，可临时保存本地上传的 File/Blob、资产引用和参数，
 * 避免把大文件或 Blob URL 写入 sessionStorage/localStorage。
 * 2026-11-27 配音草稿统一恢复高级编辑能力，旧模式字段不再控制效果恢复。
 */

import { DEFAULT_DUBBING_EFFECTS } from './CreationDubbingEffectsDefaults.js';
import { assertAuthSessionGeneration, getAuthSessionGeneration, getAuthSessionUserId } from '../../api/request.js';

export function resolveDubbingDraftState(draft) {
  const advancedEnabled = true;
  return {
    advancedEnabled,
    effects: {
      toneValues: {
        ...DEFAULT_DUBBING_EFFECTS.toneValues,
        ...draft?.dubbingEffects?.toneValues,
      },
      selectedEffects: Array.isArray(draft?.dubbingEffects?.selectedEffects)
        ? [...draft.dubbingEffects.selectedEffects]
        : [],
    },
  };
}

const DATABASE_NAME = 'miioo-creation-drafts';
const STORE_NAME = 'drafts';
const DATABASE_VERSION = 1;
const SUPPORTED_TYPES = new Set(['image', 'video', 'dubbing', 'music']);
const MEMORY_STORE_KEY = '__miiooCreationDrafts__';
const PROMPT_STORAGE_PREFIX = 'miioo:creation_draft_prompt:';
const OWNER_REVISION_PREFIX = 'miioo:creation_draft_revision:';
export const CREATION_DRAFTS_CLEARED_EVENT = 'creation:drafts-cleared';
const memoryDrafts = globalThis[MEMORY_STORE_KEY] ??= new Map();
const memoryRevisions = new Map();
let storageMutationQueue = Promise.resolve();

function ownerKey(ownerId) {
  return ownerId === null ? 'guest' : `user:${encodeURIComponent(ownerId)}`;
}

function ownerRevision(ownerId) {
  const key = OWNER_REVISION_PREFIX + ownerKey(ownerId);
  if (memoryRevisions.has(key)) return memoryRevisions.get(key);
  try {
    return localStorage.getItem(key) ?? 'initial';
  } catch {
    return 'initial';
  }
}

function advanceOwnerRevision(ownerId) {
  const key = OWNER_REVISION_PREFIX + ownerKey(ownerId);
  const revision = crypto.randomUUID();
  try {
    localStorage.setItem(key, revision);
    memoryRevisions.delete(key);
  } catch {
    memoryRevisions.set(key, revision);
  }
}

export function captureCreationDraftScope() {
  const ownerId = getAuthSessionUserId();
  return { ownerId, revision: ownerRevision(ownerId), generation: getAuthSessionGeneration() };
}

export function isCreationDraftScopeCurrent(scope) {
  try {
    assertAuthSessionGeneration(scope.generation);
  } catch (error) {
    if (error.name === 'AbortError') return false;
    throw error;
  }
  return scope.ownerId === getAuthSessionUserId() && scope.revision === ownerRevision(scope.ownerId);
}

function draftKey(scope, type) {
  // Older unscoped data has no proven owner. The new keys never read or replace those entries.
  return `v2:${ownerKey(scope.ownerId)}:${scope.revision}:${type}`;
}

function savePromptFallback(key, prompt) {
  try {
    sessionStorage.setItem(PROMPT_STORAGE_PREFIX + key, String(prompt ?? ''));
  } catch {
    // sessionStorage 仅作提示词兜底，写入失败不影响完整草稿缓存。
  }
}

function readPromptFallback(key) {
  try {
    return sessionStorage.getItem(PROMPT_STORAGE_PREFIX + key) ?? '';
  } catch {
    return '';
  }
}

function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE_NAME)) {
        request.result.createObjectStore(STORE_NAME);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function transactDrafts(mode, operation, current = () => true) {
  if (typeof indexedDB === 'undefined' || !current()) return null;
  const database = await openDatabase();
  try {
    if (!current()) return null;
    return await new Promise((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, mode);
      const request = operation(transaction.objectStore(STORE_NAME));
      transaction.oncomplete = () => resolve(request?.result ?? null);
      transaction.onabort = () => reject(transaction.error);
      transaction.onerror = () => reject(transaction.error);
    });
  } finally {
    database.close();
  }
}

function enqueueStorageMutation(operation) {
  const result = storageMutationQueue.then(operation, operation);
  storageMutationQueue = result.catch(() => {});
  return result;
}

export async function saveCreationDraft(type, draft, scope) {
  const current = () => isCreationDraftScopeCurrent(scope);
  if (!SUPPORTED_TYPES.has(type) || !current()) return;
  const key = draftKey(scope, type);
  const nextDraft = { ...draft, updatedAt: Date.now() };
  memoryDrafts.set(key, nextDraft);
  savePromptFallback(key, nextDraft.prompt);
  try {
    await enqueueStorageMutation(() => transactDrafts('readwrite', store => store.put(nextDraft, key), current));
  } catch {
    // 浏览器不支持或存储空间不足时，不阻断当前创作流程。
  }
}

export function readCreationDraftFromMemory(type, scope) {
  if (!SUPPORTED_TYPES.has(type) || !isCreationDraftScopeCurrent(scope)) return null;
  return memoryDrafts.get(draftKey(scope, type)) ?? null;
}

export async function readCreationDraft(type, scope) {
  const current = () => isCreationDraftScopeCurrent(scope);
  if (!SUPPORTED_TYPES.has(type) || !current()) return null;
  const key = draftKey(scope, type);
  const memoryDraft = memoryDrafts.get(key);
  if (memoryDraft) return memoryDraft;

  let storedDraft;
  try {
    await storageMutationQueue;
    storedDraft = await transactDrafts('readonly', store => store.get(key), current);
  } catch {
    // IndexedDB 不可用仍可读取同归属的提示词兜底。
  }
  if (!current()) return null;
  const latestDraft = memoryDrafts.get(key);
  if (latestDraft) return latestDraft;
  if (storedDraft) {
    memoryDrafts.set(key, storedDraft);
    savePromptFallback(key, storedDraft.prompt);
    return storedDraft;
  }
  const prompt = readPromptFallback(key);
  return prompt ? { prompt } : null;
}

export async function clearCreationDrafts(scope) {
  // 清理权限绑定先前确认的归属和版本，不从当前 Cookie 推导删除目标。
  if (scope.revision !== ownerRevision(scope.ownerId)) return;
  advanceOwnerRevision(scope.ownerId);
  const keys = Array.from(SUPPORTED_TYPES, type => draftKey(scope, type));
  for (const key of keys) {
    memoryDrafts.delete(key);
    try {
      sessionStorage.removeItem(PROMPT_STORAGE_PREFIX + key);
    } catch {
      // sessionStorage 不可用时继续清理其它存储层。
    }
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(CREATION_DRAFTS_CLEARED_EVENT, { detail: { ownerId: scope.ownerId } }));
  }

  try {
    await enqueueStorageMutation(() => transactDrafts('readwrite', store => {
      for (const key of keys) store.delete(key);
    }));
  } catch {
    // 新版本已与旧草稿隔离，IndexedDB 删除失败仍不会重新读取旧数据。
  }
}
