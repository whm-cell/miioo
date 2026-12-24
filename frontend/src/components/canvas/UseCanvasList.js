import { useEffect, useRef, useState } from 'react';
import { validateName } from '../../utils/nameRules';
import { apiArchiveCanvasDocument, apiPurgeCanvasDocument, apiDuplicateCanvasDocument, apiCreateCanvasDocument, apiGetCanvasDocument, apiListCanvasDocuments, apiUpdateCanvasDocument } from '../../api/canvas';
import { showGlobalToast } from '../../stores/toastStore';

// 仅管理同项目画布目录及其动作；节点、历史和视口仍由画布页面管理。
export function useCanvasList({ canvas, editor, persistCanvas, prepareLeave, onSelectCanvas, onRenamed, onBackProjects }) {
  const [items, setItems] = useState([]);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [archived, setArchived] = useState([]);
  const [refresh, setRefresh] = useState(0);
  const lock = useRef(null);
  const requestId = useRef(null);
  const savedRemoval = useRef(null);
  const copyRequests = useRef(new Map());
  const id = canvas?.id;
  const projectId = canvas?.project_id;

  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    const load = status => apiListCanvasDocuments({ projectId, status, pageSize: Number.MAX_SAFE_INTEGER });
    Promise.all([load('active'), load('archived')]).then(([active, history]) => {
      if (!cancelled) {
        // The archive can commit between these two reads. Archived IDs cannot become active again.
        const hidden = new Set(history.items.map(item => item.id));
        setItems(active.items.filter(item => !hidden.has(item.id)));
        setArchived(history.items);
        setReady(true);
      }
    }).catch((error) => { if (!cancelled) showGlobalToast('error', error.message || '读取画布列表失败'); });
    return () => { cancelled = true; };
  }, [id, projectId, refresh]);

  // 只读页没有编辑令牌，离开后目录回执也不能跳转或覆盖新页面的提示。
  useEffect(() => () => { lock.current = null; }, []);
  const run = async (action) => {
    if (lock.current) return false;
    lock.current = action;
    const current = () => lock.current === action && (!editor || editor.current());
    setBusy(true);
    try { await action(current); return current(); }
    catch (error) {
      if (current()) showGlobalToast('error', error.message || '画布操作失败');
      return false;
    } finally { lock.current = null; setBusy(false); }
  };
  const save = async () => {
    if (persistCanvas && !await persistCanvas()) throw new Error('当前画布尚不能保存，请等待上传或生成完成后重试');
  };
  const select = (targetId) => run(async (current) => {
    if (targetId === id) return;
    if (!canvas.archivedAt && prepareLeave && !await prepareLeave()) return;
    if (current()) onSelectCanvas(targetId);
  });
  const create = () => run(async (current) => {
    if (!ready) throw new Error('画布列表尚未加载完成，请稍后重试');
    if (prepareLeave && !await prepareLeave()) return;
    if (!current()) return;
    const max = items.reduce((value, item) => Math.max(value, Number(/^画布(\d+)$/.exec(item.title)?.[1] || 0)), 0);
    requestId.current ||= crypto.randomUUID();
    const params = { title: `画布${max + 1}`, projectId, clientRequestId: requestId.current };
    const created = await apiCreateCanvasDocument(params);
    if (!current()) return;
    requestId.current = null;
    onSelectCanvas(created.id);
    showGlobalToast('success', `${created.title || params.title}已创建`);
  });
  const rename = (targetId, title) => run(async (current) => {
    title = title.trim();
    const error = validateName(title);
    if (error) throw new Error(error);
    if (targetId === id) await save();
    const document = await apiGetCanvasDocument(targetId);
    if (!current()) return;
    const result = await apiUpdateCanvasDocument(targetId, {
      baseRevision: document.revision, title, editor: targetId === id ? editor : undefined,
    });
    if (!current()) return;
    setItems((previous) => previous.map((item) => item.id === targetId ? { ...item, title, revision: result.revision } : item));
    if (targetId === id) onRenamed(title, result.revision);
    showGlobalToast('success', '画布名称已修改');
  });
  const duplicate = (targetId) => run(async (current) => {
    await save();
    if (!current()) return;
    const source = items.find((item) => item.id === targetId);
    if (!source) throw new Error('画布不存在，请刷新后重试');
    if (!copyRequests.current.has(targetId)) copyRequests.current.set(targetId, crypto.randomUUID());
    const created = await apiDuplicateCanvasDocument(targetId, {
      title: `${(source.title || '未命名画布').slice(0, 97)} 副本`, clientRequestId: copyRequests.current.get(targetId),
    });
    if (!current()) return;
    copyRequests.current.delete(targetId);
    setItems((previous) => [...previous, created]);
    onSelectCanvas(created.id);
    showGlobalToast('success', '画布已复制');
  });
  const remove = (targetId, { purge = false, requestId } = {}) => run(async (current) => {
    if (!ready) throw new Error('画布列表尚未加载完成，请稍后重试');
    if (items.length <= 1 && items.some(item => item.id === targetId)) throw new Error('项目至少需要保留一个画布');
    // A lost receipt must replay the same removal without PATCHing a now-absent canvas.
    if (!purge && targetId === id && savedRemoval.current !== requestId) {
      await save();
      if (!current()) return;
      savedRemoval.current = requestId;
    }
    await (purge ? apiPurgeCanvasDocument : apiArchiveCanvasDocument)(targetId, {
      requestId, editor: targetId === id ? editor : undefined,
    });
    if (!current()) return;
    savedRemoval.current = null;
    setArchived(previous => previous.filter(item => item.id !== targetId));
    setRefresh(value => value + 1);
    const remaining = items.filter((item) => item.id !== targetId);
    setItems(remaining);
    if (targetId === id) {
      if (remaining.length) onSelectCanvas(remaining[0].id);
      else onBackProjects();
    }
    showGlobalToast('success', purge ? '画布已永久删除' : '画布已归档');
  });
  return { archived, items: items.map((item) => ({ ...item, name: item.title })), busy, select, create, rename, duplicate, remove };
}
