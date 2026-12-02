import { useCallback, useEffect, useRef, useState } from 'react';
import { apiArchiveCanvasDocument, apiDuplicateCanvasDocument, apiCreateCanvasDocument, apiGetCanvasDocument,
  apiListCanvasDocuments, apiUpdateCanvasDocument, completeCanvasOperation } from '../../api/canvas';
import { apiGetCanvasProject } from '../../api/CanvasProjects';
import { showGlobalToast } from '../../stores/toastStore';

export function useCanvasList({ canvas, persistCanvas, renameCurrent, onSelectCanvas, onBackProjects }) {
  const [state, setState] = useState(null);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const owner = useRef(null);
  const copies = useRef(new Map());
  const creation = useRef(null);
  const id = canvas?.id;
  const projectId = canvas?.projectId;

  const load = useCallback(async (signal) => {
    const project = await apiGetCanvasProject(projectId, { signal });
    const items = [];
    let cursor;
    do {
      const page = await apiListCanvasDocuments({ projectId, limit: 100, cursor, signal });
      items.push(...page.items);
      cursor = page.nextCursor;
    } while (cursor);
    signal.throwIfAborted();
    const next = { items, archived: Boolean(project.archivedAt) };
    setState(next);
    return next;
  }, [projectId]);

  useEffect(() => {
    if (!id || !projectId) return;
    const controller = new AbortController();
    owner.current = controller;
    queueMicrotask(() => {
      if (!controller.signal.aborted) void load(controller.signal).catch((error) => {
        if (!controller.signal.aborted) showGlobalToast(error.message ?? '读取画布列表失败', 'error');
      });
    });
    return () => controller.abort();
  }, [id, projectId, load]);

  const run = async (action) => {
    if (lock.current || !owner.current || owner.current.signal.aborted) return false;
    const { signal } = owner.current;
    lock.current = true;
    setBusy(true);
    try {
      await action(signal);
      return true;
    } catch (error) {
      if (signal.aborted) return false;
      if (['CANVAS_ORDER_MEMBERSHIP_CONFLICT', 'CANVAS_ORDER_VERSION_CONFLICT', 'LAST_ACTIVE_CANVAS'].includes(error.code)) {
        try { await load(signal); } catch (reloadError) {
          if (!signal.aborted) showGlobalToast(reloadError.message, 'error');
        }
      }
      if (!signal.aborted) showGlobalToast(error.code === 'LAST_ACTIVE_CANVAS' ? '项目至少需要保留一张活动画布'
        : error.code === 'REVISION_CONFLICT' ? '画布已在其他窗口修改，请刷新后再重命名'
          : error.message ?? '画布操作失败', 'error');
      return false;
    } finally {
      lock.current = false;
      if (!signal.aborted) setBusy(false);
    }
  };
  const save = async () => {
    if (!await persistCanvas(true)) throw new Error('当前画布尚未完成保存');
  };
  const select = (targetId) => run(async (signal) => {
    if (targetId === id) return;
    await save();
    signal.throwIfAborted();
    onSelectCanvas(targetId);
  });
  const create = () => run(async (signal) => {
    if (!state || state.archived) throw new Error('当前项目没有可编辑的画布列表');
    await save();
    const max = state.items.reduce((value, item) => Math.max(value, Number(/^画布(\d+)$/.exec(item.title)?.[1] ?? 0)), 0);
    creation.current ??= { title: `画布${max + 1}`, requestId: crypto.randomUUID() };
    let created;
    try {
      created = await apiCreateCanvasDocument({ projectId, ...creation.current, signal });
    } catch (error) {
      if (error.status >= 400 && error.status < 500 && error.status !== 408) creation.current = null;
      throw error;
    }
    creation.current = null;
    onSelectCanvas(created.canvasId);
    showGlobalToast(`${created.title}已创建`, 'success');
  });
  const rename = (targetId, title) => run(async (signal) => {
    title = title.trim();
    if (!title || [...title].length > 128) throw new Error('画布名称需为1至128个字符');
    let result;
    if (targetId === id) {
      result = await renameCurrent(title);
    } else {
      const current = await apiGetCanvasDocument(targetId, { signal });
      result = await apiUpdateCanvasDocument(targetId, { baseRevision: current.revision, title, signal });
    }
    signal.throwIfAborted();
    setState((previous) => previous && ({ ...previous, items: previous.items.map((item) => item.id === targetId
      ? { ...item, title, revision: result.revision } : item) }));
    showGlobalToast('画布名称已修改', 'success');
  });
  const listed = state?.items.some((item) => item.id === id) ? state.items : [...(state?.items ?? []), ...(canvas ? [canvas] : [])];
  const duplicate = (targetId) => run(async (signal) => {
    await save();
    const result = await completeCanvasOperation(copies.current, targetId,
      (requestId) => apiDuplicateCanvasDocument(targetId, { requestId, signal }), { signal });
    signal.throwIfAborted();
    onSelectCanvas(result.canvasId);
    showGlobalToast('画布已复制', 'success');
  });
  const remove = (targetId) => run(async (signal) => {
    if (targetId === id) await save();
    await apiArchiveCanvasDocument(targetId, { signal });
    const remaining = await load(signal);
    if (targetId === id) {
      const nextId = remaining.items[0]?.id;
      if (nextId) onSelectCanvas(nextId);
      else onBackProjects();
    }
    showGlobalToast('画布已删除', 'success');
  });
  return { items: listed.map((item) => ({ ...item, name: item.title })), busy, select, create, rename, duplicate, remove };
}
