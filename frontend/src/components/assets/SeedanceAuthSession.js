import {
  apiCreateLiveMaterialAuthSession, apiGetLiveMaterialAuthSessionStatus, isMaterialAuthConfigRejection,
} from '../../api/liveMaterials.js';

const starts = new Map();
const markers = new Map();
const markerKey = owner => `mio:material-auth:${owner}`;

function readMarker(owner) {
  try {
    const stored = sessionStorage.getItem(markerKey(owner));
    if (stored) return JSON.parse(stored);
  } catch {
    // Session storage can be disabled.
  }
  return markers.get(owner);
}

function saveMarker(owner, marker) {
  markers.set(owner, marker);
  try {
    sessionStorage.setItem(markerKey(owner), JSON.stringify(marker));
  } catch {
    // Reopening within the current page can still recover the original session.
  }
}

function clearMarker(owner) {
  markers.delete(owner);
  try { sessionStorage.removeItem(markerKey(owner)); } catch { /* storage is optional */ }
}

export function forgetMaterialAuthSession(owner, sessionId) {
  if (readMarker(owner)?.sessionId === sessionId) clearMarker(owner);
}

export async function openMaterialAuthSession(owner, { signal, replaceSessionId } = {}) {
  if (!owner) throw new Error('请登录后再进行真人认证。');
  signal?.throwIfAborted();
  const previous = readMarker(owner);
  if (previous?.sessionId) {
    const session = await apiGetLiveMaterialAuthSessionStatus(previous.sessionId, { signal });
    // A scan may have completed while the user was confirming a replacement.
    if (session.sessionId !== replaceSessionId || !session.originChanged) return { session, resumed: true };
    signal?.throwIfAborted();
  }
  if (replaceSessionId && readMarker(owner)?.sessionId !== replaceSessionId) {
    throw new Error('认证会话已更新，请重新打开。');
  }
  if (!starts.has(owner)) {
    const marker = previous && !replaceSessionId ? previous : { requestId: crypto.randomUUID() };
    saveMarker(owner, marker);
    // The POST can commit before the view closes. Preserve its receipt for the next open.
    const create = apiCreateLiveMaterialAuthSession({ requestId: marker.requestId })
      .then(session => {
        saveMarker(owner, { requestId: marker.requestId, sessionId: session.sessionId });
        return session;
      })
      .catch(error => {
        // Only a definite refusal rules out an upstream create. Keep lost receipts recoverable.
        if (isMaterialAuthConfigRejection(error)) {
          if (replaceSessionId) saveMarker(owner, previous);
          else clearMarker(owner);
        }
        throw error;
      })
      .finally(() => starts.delete(owner));
    starts.set(owner, create);
  }
  const session = await starts.get(owner);
  signal?.throwIfAborted();
  return { session, resumed: Boolean(previous && !replaceSessionId) };
}
