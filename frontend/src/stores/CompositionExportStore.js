import { create } from 'zustand';
import { apiGetCompositionRender, apiRenderComposition, invalidateCompositionDependents } from '../api/compositions';
import { dramaId, followDramaWork } from '../api/dramaRequest';
import { getErrorMessage } from '../api/error';
import { addPendingTask, assertPendingTaskStorageReady, getPendingTasks, removePendingTask } from '../utils/taskPersistence';

export function exportProgress(task) {
  const value = task?.progress ?? task?.progress_percent;
  return value == null || value === '' || !Number.isFinite(Number(value))
    ? null : Math.max(0, Math.min(100, Number(value)));
}

export const readPendingCompositionRender = ({ projectId, episodeId, compositionId, ownerId }) =>
  getPendingTasks(projectId, episodeId).find(task => task.type === 'composition-render'
    && task.ownerId === ownerId && task.compositionId === compositionId);

export const useCompositionExportStore = create((set, get) => ({
  tasks: [],
  dismiss: (taskId) => set((state) => ({ tasks: state.tasks.filter((task) => task.taskId !== taskId || task.status === 'exporting') })),
  watch: async (draft, signal, onUpdate) => {
    const { ownerId, projectId, episodeId, compositionId, baseRevision } = draft;
    let pending = readPendingCompositionRender(draft);
    if (!pending) {
      assertPendingTaskStorageReady(projectId, ownerId);
      pending = { ownerId, episodeId, compositionId, baseRevision, taskId: crypto.randomUUID(), type: 'composition-render' };
      addPendingTask(projectId, pending);
    }
    const taskId = pending.taskId;
    if (get().tasks.some(task => task.taskId === taskId && task.status === 'exporting')) return;
    const initial = { ...draft, taskId, status: 'exporting', progress: null };
    set(state => ({ tasks: [...state.tasks.filter(task => task.taskId !== taskId), initial] }));
    const update = (patch) => {
      set(state => ({ tasks: state.tasks.map(task => task.taskId === taskId ? { ...task, ...patch } : task) }));
      if (!signal?.aborted) onUpdate?.(get().tasks.find(task => task.taskId === taskId));
    };
    const validate = (row, expectedId = row.id) => {
      if (row.id !== expectedId || row.projectId !== projectId || row.episodeId !== episodeId
        || row.compositionId !== compositionId || row.requestId !== taskId || row.baseRevision !== pending.baseRevision) {
        throw new Error('成片导出回执与原请求不符');
      }
      update({ progress: exportProgress(row) });
      return row;
    };
    const read = async (id, options) => validate(await apiGetCompositionRender(compositionId, id, options), id);
    update({});
    try {
      signal?.throwIfAborted();
      let accepted;
      if (pending.renderId) accepted = await read(pending.renderId, { signal });
      else {
        accepted = validate(await apiRenderComposition(compositionId, { requestId: taskId, baseRevision: pending.baseRevision, signal }));
        pending = { ...pending, renderId: dramaId(accepted.id) };
        addPendingTask(projectId, pending);
      }
      const result = await followDramaWork(accepted, read, { label: '成片导出', signal });
      const assetId = dramaId(result.assetId);
      invalidateCompositionDependents(projectId);
      removePendingTask(projectId, taskId, ownerId);
      update({ status: 'completed', progress: 100, assetId });
    } catch (error) {
      const terminal = error.taskTerminal || (error.status >= 400 && error.status < 500
        && ![401, 403, 408, 429].includes(error.status) && (!pending.renderId || error.code === 'COMPOSITION_RENDER_NOT_FOUND'));
      if (terminal && !signal?.aborted) removePendingTask(projectId, taskId, ownerId);
      update({ status: terminal ? 'failed' : 'unknown', error: getErrorMessage(error, '导出状态读取失败，请查询原任务') });
    }
  },
}));
