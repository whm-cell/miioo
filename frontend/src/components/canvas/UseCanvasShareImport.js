import { useEffect, useRef, useState } from 'react';
import { apiGetSessionIdentity } from '../../api/auth';
import { apiImportSharedCanvas, completeCanvasOperation } from '../../api/canvas';
import { getAuthSessionGeneration, setAuthSession } from '../../api/request';
import { showGlobalToast } from '../../stores/toastStore';

export function useCanvasShareImport(token) {
  const [busy, setBusy] = useState(false);
  const [session, setSession] = useState(null);
  const ownerRef = useRef(null);
  const pending = useRef(new Map());
  const locked = useRef(false);
  useEffect(() => {
    const controller = new AbortController();
    ownerRef.current = controller;
    const read = () => void apiGetSessionIdentity({ signal: controller.signal }).then((identity) => {
      if (!controller.signal.aborted) setSession(identity);
    }).catch((error) => {
      if (!controller.signal.aborted && error.status === 401) setSession(null);
    });
    read();
    window.addEventListener('focus', read);
    window.addEventListener('auth:shared-cookie-changed', read);
    return () => {
      controller.abort();
      window.removeEventListener('focus', read);
      window.removeEventListener('auth:shared-cookie-changed', read);
    };
  }, [token]);

  const clone = async () => {
    const owner = ownerRef.current;
    if (!session || !owner || owner.signal.aborted || locked.current) return;
    locked.current = true;
    setBusy(true);
    try {
      const identity = await apiGetSessionIdentity({ signal: owner.signal });
      if (owner.signal.aborted) return;
      if (!identity || identity.userId !== session.userId || identity.sessionId !== session.sessionId) {
        setSession(identity);
        showGlobalToast('登录状态已变化，请再次确认操作', 'warning');
        return;
      }
      setAuthSession(identity);
      const generation = getAuthSessionGeneration();
      const key = `${identity.userId}:${token}`;
      const copied = await completeCanvasOperation(pending.current, key,
        (requestId) => apiImportSharedCanvas(token, { requestId, signal: owner.signal }), { signal: owner.signal });
      if (owner.signal.aborted || generation !== getAuthSessionGeneration()) return;
      window.location.assign(`/workspace/canvas/${encodeURIComponent(copied.canvasId)}`);
    } catch (error) {
      if (owner.signal.aborted) return;
      if (error.status === 401) setSession(null);
      showGlobalToast(error.code === 'SHARE_NOT_FOUND' ? '分享链接已失效' : error.message, 'error');
    } finally {
      locked.current = false;
      if (!owner.signal.aborted) setBusy(false);
    }
  };

  return { signedIn: Boolean(session), busy, clone };
}
