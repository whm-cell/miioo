import {
  apiCreateLiveMaterialAuthSession, apiGetLiveMaterialAuthSessionStatus,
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

export function forgetMaterialAuthSession(owner, sessionId) {
  if (readMarker(owner)?.sessionId !== sessionId) return;
  markers.delete(owner);
  try { sessionStorage.removeItem(markerKey(owner)); } catch { /* storage is optional */ }
}

export async function openMaterialAuthSession(owner, { signal } = {}) {
  if (!owner) throw new Error('请登录后再进行真人认证。');
  signal?.throwIfAborted();
  const previous = readMarker(owner);
  if (previous?.sessionId) {
    const session = await apiGetLiveMaterialAuthSessionStatus(previous.sessionId, { signal });
    return { session, resumed: true };
  }
  if (!starts.has(owner)) {
    const marker = previous ?? { requestId: crypto.randomUUID() };
    saveMarker(owner, marker);
    // The POST can commit before the view closes. Preserve its receipt for the next open.
    const create = apiCreateLiveMaterialAuthSession({ requestId: marker.requestId })
      .then(session => {
        saveMarker(owner, { requestId: marker.requestId, sessionId: session.sessionId });
        return session;
      })
      .finally(() => starts.delete(owner));
    starts.set(owner, create);
  }
  const session = await starts.get(owner);
  signal?.throwIfAborted();
  return { session, resumed: Boolean(previous) };
}
