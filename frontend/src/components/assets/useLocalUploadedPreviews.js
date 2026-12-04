import { useCallback, useEffect, useRef, useState } from 'react';
import { getAuthSessionGeneration } from '../../api/request.js';
import useAssetSessionGeneration from './useAssetSessionGeneration.js';

const DEFAULT_MAX_ENTRIES = 200;
const EMPTY_ENTRIES = new Map();
const EXTENSION_MIME = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  mp4: 'video/mp4',
  mp3: 'audio/mpeg',
};
const MERGED_PREVIEW_KEYS = [
  'assetId',
  'available',
  'contentType',
  'size',
  'originalUrl',
  'thumbnailUrl',
  'posterUrl',
  'previewVideoUrl',
  'localVideoUrl',
  'hlsUrl',
  'width',
  'height',
  'durationSeconds',
  'transcript',
];

function inferContentType(file, contentType) {
  if (contentType) return contentType;
  if (file?.type) return file.type;
  const name = typeof file?.name === 'string' ? file.name.trim() : '';
  const dot = name.lastIndexOf('.');
  const extension = dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
  return EXTENSION_MIME[extension];
}

function inferMediaType(mediaType, contentType) {
  if (mediaType) return mediaType;
  if (contentType?.startsWith('image/')) return 'image';
  if (contentType?.startsWith('video/')) return 'video';
  if (contentType?.startsWith('audio/')) return 'audio';
  return undefined;
}

function toPreviewBlob(file, contentType) {
  if (!file.type && contentType && typeof file.slice === 'function') {
    return file.slice(0, file.size, contentType);
  }
  return file;
}

function sameMergedPreview(previous, next) {
  if (previous === next) return true;
  if (!previous || !next) return false;
  return MERGED_PREVIEW_KEYS.every(key => Object.is(previous[key], next[key]));
}

export function createLocalUploadedPreviewStore({
  onChange = () => {},
  maxEntries = DEFAULT_MAX_ENTRIES,
  createObjectURL = blob => URL.createObjectURL(blob),
  revokeObjectURL = url => URL.revokeObjectURL(url),
  getSessionGeneration = getAuthSessionGeneration,
} = {}) {
  const owner = getSessionGeneration();
  let disposed = false;
  const entries = new Map();
  let snapshot = new Map();

  const revoke = entry => {
    if (entry?.objectUrl) revokeObjectURL(entry.objectUrl);
  };

  const publish = () => {
    snapshot = new Map(entries);
    onChange(snapshot);
  };

  const clearAll = (notify = true) => {
    if (!entries.size) return;
    const stale = [...entries.values()];
    entries.clear();
    for (const entry of stale) revoke(entry);
    if (notify) publish();
    else snapshot = new Map();
  };

  const isCurrent = () => !disposed && owner === getSessionGeneration();

  const onSessionChange = () => {
    if (owner !== getSessionGeneration()) clearAll(!disposed);
  };

  if (typeof window !== 'undefined') {
    window.addEventListener('auth:session-changed', onSessionChange);
  }

  return {
    getSnapshot() {
      if (owner !== getSessionGeneration()) clearAll(!disposed);
      return snapshot;
    },
    register(assetId, file, { mediaType, contentType, size } = {}) {
      if (!assetId || !file || !isCurrent()) {
        if (owner !== getSessionGeneration()) clearAll(!disposed);
        return null;
      }
      const mime = inferContentType(file, contentType);
      const resolvedMediaType = inferMediaType(mediaType, mime);
      const objectUrl = createObjectURL(toPreviewBlob(file, mime));
      const previous = entries.get(assetId);
      if (previous) {
        entries.delete(assetId);
        revoke(previous);
      }
      const entry = {
        assetId,
        objectUrl,
        mediaType: resolvedMediaType,
        contentType: mime,
        size: size ?? file.size,
      };
      entries.set(assetId, entry);
      while (entries.size > maxEntries) {
        const oldestKey = entries.keys().next().value;
        const oldest = entries.get(oldestKey);
        entries.delete(oldestKey);
        revoke(oldest);
      }
      publish();
      return entry;
    },
    evict(assetId) {
      if (!isCurrent()) {
        if (owner !== getSessionGeneration()) clearAll(!disposed);
        return false;
      }
      const entry = entries.get(assetId);
      if (!entry) return false;
      entries.delete(assetId);
      revoke(entry);
      publish();
      return true;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      if (typeof window !== 'undefined') {
        window.removeEventListener('auth:session-changed', onSessionChange);
      }
      clearAll(false);
    },
  };
}

export function filterRemotePreviewAssetIds(items, localEntries) {
  const ids = [];
  for (const node of items) {
    if (node.kind !== 'item' || !node.assetId) continue;
    if (node.mediaType !== 'video' && localEntries?.has(node.assetId)) continue;
    ids.push(node.assetId);
  }
  return ids;
}

export function mergeLocalUploadedPreview(localEntry, remotePreview) {
  if (!localEntry) return remotePreview;
  if (remotePreview?.available === false) return remotePreview;
  const { mediaType } = localEntry;
  return {
    assetId: localEntry.assetId,
    available: true,
    contentType: remotePreview?.contentType ?? localEntry.contentType,
    size: remotePreview?.size ?? localEntry.size,
    originalUrl: localEntry.objectUrl,
    thumbnailUrl: mediaType === 'image' ? localEntry.objectUrl : remotePreview?.thumbnailUrl,
    posterUrl: remotePreview?.posterUrl,
    previewVideoUrl: mediaType === 'video' ? localEntry.objectUrl : remotePreview?.previewVideoUrl,
    localVideoUrl: mediaType === 'video' ? localEntry.objectUrl : undefined,
    hlsUrl: remotePreview?.hlsUrl,
    width: remotePreview?.width,
    height: remotePreview?.height,
    durationSeconds: remotePreview?.durationSeconds,
    transcript: remotePreview?.transcript,
  };
}

export function reconcileMergedPreviews(previous, remotePreviews, localEntries) {
  if (!localEntries?.size) return remotePreviews;
  const merged = new Map(remotePreviews);
  for (const [assetId, localEntry] of localEntries) {
    const next = mergeLocalUploadedPreview(localEntry, merged.get(assetId));
    const prior = previous?.get(assetId);
    merged.set(assetId, sameMergedPreview(prior, next) ? prior : next);
  }
  return merged;
}

export function useMergedUploadedPreviews(remotePreviews, localEntries) {
  const [stored, setStored] = useState(() => ({
    remotePreviews,
    localEntries,
    previews: reconcileMergedPreviews(null, remotePreviews, localEntries),
  }));
  let current = stored;
  if (stored.remotePreviews !== remotePreviews || stored.localEntries !== localEntries) {
    current = {
      remotePreviews,
      localEntries,
      previews: reconcileMergedPreviews(stored.previews, remotePreviews, localEntries),
    };
    setStored(current);
  }
  return current.previews;
}

export default function useLocalUploadedPreviews({ maxEntries = DEFAULT_MAX_ENTRIES } = {}) {
  const sessionGeneration = useAssetSessionGeneration();
  const [state, setState] = useState(() => ({
    generation: sessionGeneration,
    maxEntries,
    store: null,
    entries: EMPTY_ENTRIES,
  }));
  const storeRef = useRef(null);

  useEffect(() => {
    const store = createLocalUploadedPreviewStore({
      maxEntries,
      onChange: nextEntries => setState({
        generation: sessionGeneration,
        maxEntries,
        store,
        entries: nextEntries,
      }),
    });
    storeRef.current = store;
    return () => {
      store.dispose();
      if (storeRef.current === store) storeRef.current = null;
      setState(current => current.store === store ? { ...current, store: null, entries: EMPTY_ENTRIES } : current);
    };
  }, [sessionGeneration, maxEntries]);

  const register = useCallback((assetId, file, meta) => storeRef.current?.register(assetId, file, meta) ?? null, []);
  const evict = useCallback(assetId => storeRef.current?.evict(assetId) ?? false, []);

  const isActive = state.generation === sessionGeneration && state.maxEntries === maxEntries && state.store !== null;
  return {
    entries: isActive ? state.entries : EMPTY_ENTRIES,
    register,
    evict,
  };
}
