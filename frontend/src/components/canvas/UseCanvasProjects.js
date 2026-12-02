import { useCallback, useEffect, useRef, useState } from 'react';
import { apiArchiveCanvasProject, apiCopyCanvasProject, apiCreateCanvasProject,
  apiGetCanvasProject, apiGetCanvasProjectEntry, apiListCanvasProjects, apiUpdateCanvasProject } from '../../api/CanvasProjects';
import { completeCanvasOperation } from '../../api/canvas';
import { getAuthSessionGeneration, getToken } from '../../api/request';
import { showGlobalToast } from '../../stores/toastStore';

const projectView = (project) => ({ ...project, date: project.createdAt });
export function useCanvasProjects({ active, context, isLoggedIn, onLogin, onOpen }) {
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const scope = useRef(null);
  const lock = useRef(false);
  const version = useRef(0);
  const pendingCopy = useRef(new Map());
  const pendingCreate = useRef(null);
  const reload = useCallback(async () => {
    const owner = scope.current;
    const request = ++version.current;
    const isCurrent = () => owner && owner === scope.current && request === version.current
      && owner.session === getAuthSessionGeneration();
    if (!isCurrent() || !getToken()) return;
    setLoading(true);
    setError('');
    try {
      const projects = await apiListCanvasProjects({ isCurrent, signal: owner.controller.signal });
      if (isCurrent()) setItems(projects.map(projectView));
    } catch (cause) {
      if (isCurrent()) setError(cause.message || '获取画布项目失败');
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const owner = { session: getAuthSessionGeneration(), controller: new AbortController() };
    scope.current = owner;
    Promise.resolve().then(() => {
      if (scope.current !== owner) return;
      if (active && isLoggedIn) reload();
      else { setItems([]); setError(''); setLoading(false); }
    });
    return () => { scope.current = null; owner.controller.abort(); };
  }, [active, context, isLoggedIn, reload]);

  const run = async (action) => {
    if (!isLoggedIn || !getToken()) { onLogin(); return; }
    if (lock.current) return;
    const owner = scope.current;
    const isCurrent = () => owner && owner === scope.current && owner.session === getAuthSessionGeneration();
    lock.current = true;
    try {
      const canvasId = await action(isCurrent, owner.controller.signal);
      if (canvasId && isCurrent()) onOpen(canvasId);
    } catch (cause) {
      if (isCurrent()) showGlobalToast('error', cause.message || '画布项目操作失败');
    } finally { lock.current = false; }
  };
  const create = () => run(async (_, signal) => {
    const generation = getAuthSessionGeneration();
    if (pendingCreate.current?.generation !== generation) pendingCreate.current = { generation, requestId: crypto.randomUUID() };
    try {
      const result = await apiCreateCanvasProject({ requestId: pendingCreate.current.requestId, signal });
      pendingCreate.current = null;
      return result.firstCanvasId;
    } catch (cause) {
      if (cause.status >= 400 && cause.status < 500 && cause.status !== 408) pendingCreate.current = null;
      throw cause;
    }
  });
  const open = (project) => run((isCurrent, signal) => apiGetCanvasProjectEntry(project.id, { isCurrent, signal }));
  const rename = async (projectId, name) => {
    const owner = scope.current;
    const isCurrent = () => owner && owner === scope.current && owner.session === getAuthSessionGeneration();
    if (!isLoggedIn || !getToken() || !isCurrent()) throw new Error('请重新登录后修改项目名称');
    const updated = await apiUpdateCanvasProject(projectId, { name, signal: owner.controller.signal });
    if (!isCurrent()) return;
    if (String(updated?.id) !== String(projectId) || typeof updated?.name !== 'string') throw new Error('保存结果未确认，请刷新核对');
    version.current++;
    setLoading(false);
    setItems(previous => previous.map(project => project.id === projectId ? { ...project, name: updated.name } : project));
  };
  const copy = (project) => run(async (isCurrent, signal) => {
    const key = `${getAuthSessionGeneration()}:${project.id}`;
    const result = await completeCanvasOperation(pendingCopy.current, key,
      (requestId) => apiCopyCanvasProject(project.id, { requestId, signal }), { signal });
    if (!isCurrent()) return null;
    showGlobalToast('项目已复制', 'success');
    try {
      const created = await apiGetCanvasProject(result.projectId, { signal });
      if (!isCurrent()) return null;
      version.current++;
      setLoading(false);
      setItems((previous) => [projectView(created), ...previous.filter((item) => item.id !== created.id)]);
    } catch {
      if (isCurrent()) showGlobalToast('复制已完成，项目列表更新失败，请刷新列表', 'warning');
    }
    return null;
  });
  const remove = (projectId) => run(async (isCurrent, signal) => {
    await apiArchiveCanvasProject(projectId, { signal });
    if (!isCurrent()) return null;
    version.current++;
    setLoading(false);
    setItems((previous) => previous.filter((project) => project.id !== projectId));
    return null;
  });
  return { items, loading, error, reload, create, open, rename, copy, remove };
}
