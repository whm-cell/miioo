import { apiCreateDramaJianyingExport, apiGetDramaJianyingExport } from '../api/dramaCompositions.js';
import { dramaId, followDramaWork } from '../api/dramaRequest.js';
import { apiDownloadDramaAsset } from '../api/project.js';
import { addPendingTask, assertPendingTaskStorageReady, getPendingTasks, removePendingTask } from './taskPersistence.js';

export async function finishDramaJianyingExport({ projectId, episodeId, ownerId, compositionId, baseRevision, signal, onProgress, download }) {
  let record = getPendingTasks(projectId, episodeId).find(task =>
    task.type === 'jianying' && task.ownerId === ownerId && task.compositionId === compositionId);
  if (!record) {
    assertPendingTaskStorageReady(projectId, ownerId);
    record = { episodeId, ownerId, compositionId, baseRevision, taskId: crypto.randomUUID(), type: 'jianying' };
    addPendingTask(projectId, record);
  }
  const check = (result, expectedId = result.id) => {
    if (result.id !== expectedId || result.projectId !== projectId || result.episodeId !== episodeId
      || result.requestId !== record.taskId || (result.compositionId ?? undefined) !== compositionId
      || result.source !== (compositionId ? 'composition' : 'storyboard') || result.format !== 'jypack') {
      throw new Error('剪映导出回执与原请求不符');
    }
    return result;
  };
  const read = async (exportId, options) => check(await apiGetDramaJianyingExport(episodeId, exportId, options), exportId);
  try {
    let accepted;
    if (record.exportId) accepted = await read(record.exportId, { signal });
    else {
      accepted = check(await apiCreateDramaJianyingExport(episodeId, {
        requestId: record.taskId, compositionId, baseRevision: record.baseRevision, signal,
      }));
      record = { ...record, exportId: dramaId(accepted.id) };
      addPendingTask(projectId, record);
    }
    const completed = await followDramaWork(accepted, read, { label: '剪映导出', signal });
    if (!completed.assetId || !completed.filename) throw new Error('剪映工程包仍在准备中');
    const blob = await apiDownloadDramaAsset(projectId, completed.assetId, { signal, onProgress });
    signal?.throwIfAborted();
    await download(blob, completed.filename);
    removePendingTask(projectId, record.taskId, ownerId);
    return completed;
  } catch (error) {
    if (!signal?.aborted && (error.taskTerminal || (!record.exportId && error.status >= 400
      && error.status < 500 && ![401, 403, 408, 429].includes(error.status)))) removePendingTask(projectId, record.taskId, ownerId);
    throw error;
  }
}
