import { useCallback, useEffect, useRef, useState } from 'react';
import { apiGetProjects } from '../../api/project';
import { apiListCanvasProjects } from '../../api/CanvasProjects';
import { waitPendingProjectWrites } from '../../api/projectWriteTracker';
import { getAuthSessionGeneration } from '../../api/request';
import { invalidate } from '../../utils/cache';
import { K } from '../../utils/cacheKeys';

/** A claim needs the completed read before navigating away from home. Keep visible cards during that read. */
export default function useHomeRecentProjects({ active, ownerId }) {
  const [state, setState] = useState({ ownerId: null, items: [], loading: false, error: '' });
  const latest = useRef(null);
  const session = getAuthSessionGeneration();
  const read = useCallback(async (background) => {
    if (!active || ownerId == null || session !== getAuthSessionGeneration()) return;
    const request = {};
    latest.current = request;
    const current = () => request === latest.current && session === getAuthSessionGeneration();
    if (!background) {
      // Let a superseded mount cancel before dispatching both lists.
      await Promise.resolve();
      if (!current()) return;
      setState({ ownerId, session, items: [], loading: true, error: '' });
    }
    try {
      await waitPendingProjectWrites(session);
      if (!current()) return;
      invalidate(K.projectsPrefix());
      // Both adapters exhaust their own cursors.
      const dramas = await apiGetProjects();
      if (!current()) return;
      const canvases = await apiListCanvasProjects({ isCurrent: current });
      if (!current()) return;
      setState({ ownerId, session, items: [...dramas, ...canvases], loading: false, error: '' });
      return dramas;
    } catch (cause) {
      if (!current()) return;
      if (background) throw cause;
      setState({ ownerId, session, items: [], loading: false, error: cause.message || '读取最近项目失败' });
    }
  }, [active, ownerId, session]);
  useEffect(() => {
    void read(false);
    return () => { latest.current = null; };
  }, [read]);
  const owned = ownerId != null && state.ownerId === ownerId && state.session === session;
  return {
    items: owned ? state.items : [],
    loading: ownerId != null && (!owned || state.loading),
    error: owned ? state.error : '',
    reload: () => read(false),
    refreshAfterClaim: () => read(true),
  };
}
