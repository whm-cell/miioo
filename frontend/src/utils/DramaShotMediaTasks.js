import { apiGenerateDramaShotMedia } from '../api/dramaStoryboard.js';
import { apiGetScriptTask } from '../api/subject.js';
import { dramaId, followDramaWork } from '../api/dramaRequest.js';
import { addPendingTask, assertPendingTaskStorageReady, getPendingTasks, removePendingTask } from './taskPersistence.js';

const labels = { audio: '分镜配音', image: '分镜图像', video: '分镜视频' };

export function getDramaShotMediaTasks(projectId, episodeId, ownerId) {
  return getPendingTasks(projectId, episodeId).filter(task => task.ownerId === ownerId && task.mediaInput);
}

export async function finishDramaShotMediaTask({ projectId, episodeId, ownerId, shotId, type, command, signal, apply }) {
  let record = getDramaShotMediaTasks(projectId, episodeId, ownerId).find(task => task.shotId === shotId && task.type === type);
  if (!record) {
    if (!command) return null;
    assertPendingTaskStorageReady(projectId, ownerId);
    if (getPendingTasks(projectId, episodeId).some(task => task.ownerId === ownerId
      && (task.directorInput || (task.shotId === shotId && !task.mediaInput)))) {
      throw new Error('当前镜头仍有任务等待确认，请先查询原任务');
    }
    const requestId = crypto.randomUUID();
    record = { episodeId, ownerId, type, shotId, taskId: requestId, mediaInput: { ...command, requestId } };
    addPendingTask(projectId, record);
  }
  const { mediaInput } = record;
  const check = (task, id = task.id) => {
    if (task.id !== id || task.requestId !== mediaInput.requestId || task.projectId !== projectId || task.itemId !== shotId
      || task.action !== `shot_${type}`) throw new Error(`${labels[type]}回执与原请求不符`);
    return task;
  };
  const read = async (id, options) => check(await apiGetScriptTask(projectId, id, options), id);
  try {
    let accepted;
    if (record.mediaTaskId) accepted = await read(record.mediaTaskId, { signal });
    else {
      accepted = check(await apiGenerateDramaShotMedia(shotId, type, { ...mediaInput, signal }));
      record = { ...record, mediaTaskId: dramaId(accepted.id) };
      addPendingTask(projectId, record);
    }
    let result;
    let failure;
    try { result = await followDramaWork(accepted, read, { label: labels[type], signal }); }
    catch (error) {
      if (!error.result) throw error;
      failure = error;
      result = error.result;
    }
    await apply(result);
    signal.throwIfAborted();
    if (result.state !== 'unknown') removePendingTask(projectId, record.taskId, ownerId);
    if (failure) throw failure;
    return result;
  } catch (error) {
    if (!signal.aborted && !record.mediaTaskId && error.status >= 400 && error.status < 500 && ![408, 429].includes(error.status)) {
      removePendingTask(projectId, record.taskId, ownerId);
    }
    throw error;
  }
}
