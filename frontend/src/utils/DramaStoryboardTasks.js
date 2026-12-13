import { apiGetModels, resolveEffectiveDefaultModel } from '../api/config.js';
import { dramaId, followDramaWork } from '../api/dramaRequest.js';
import { apiGenerateDramaStoryboard, apiGetDramaStoryboard, apiReworkDramaStoryboard } from '../api/dramaStoryboard.js';
import { apiGenerateDramaEpisodeScript, apiGetScriptTask } from '../api/subject.js';
import { addPendingTask, assertPendingTaskStorageReady, getPendingTasks, removePendingTask } from './taskPersistence.js';
import { createStoryboardGenerationPersistence } from './StoryboardGenerationPersistence.js';
import { dramaDefaultChatModelError } from './DramaDefaultChatModel.js';

const legacyGeneration = createStoryboardGenerationPersistence(() => localStorage);
const episodeTaskEndpoints = {
  storyboard_generate: apiGenerateDramaStoryboard,
  storyboard_rework: apiReworkDramaStoryboard,
  episode_script_generate: apiGenerateDramaEpisodeScript,
};
const finalReworkConflicts = new Set([
  'STORYBOARD_REWORK_SUBJECT_REFERENCE_LOST',
  'STORYBOARD_REWORK_ANALYSIS_CONFLICT',
  'STORYBOARD_REWORK_FIELD_SCOPE_VIOLATION',
]);

export function pendingDramaStoryboardTask(projectId, episodeId, ownerId) {
  return getPendingTasks(projectId, episodeId).find(task => task.ownerId === ownerId && task.directorInput);
}

export async function finishDramaStoryboardTask({ projectId, episodeId, ownerId, command, signal, apply }) {
  let record = pendingDramaStoryboardTask(projectId, episodeId, ownerId);
  if (!record) {
    if (!command) return null;
    assertPendingTaskStorageReady(projectId, ownerId);
    const previous = legacyGeneration.read(projectId, ownerId);
    if (previous && previous.status !== 'failed') {
      throw new Error(previous.error || '仍有旧版智能分镜任务等待确认，请先查询原任务');
    }
    if (getPendingTasks(projectId, episodeId).some(task => task.ownerId === ownerId && task.type !== 'jianying')) {
      throw new Error('当前分集仍有任务等待确认，请先查询原任务');
    }
    let modelRef;
    if (command.action === 'storyboard_rework' && command.mode === 'execute') {
      modelRef = command.modelRef;
      if (!modelRef) throw new Error('原分镜返工方案缺少对话模型，请重新分析');
    } else {
      const { items, defaults } = await apiGetModels({ category: 'chat', signal });
      signal.throwIfAborted();
      const { model, defaultEntry } = resolveEffectiveDefaultModel(items, defaults, 'chat');
      const error = dramaDefaultChatModelError(model, defaultEntry);
      if (error) throw new Error(error);
      modelRef = model.modelRef;
    }
    signal.throwIfAborted();
    if (getPendingTasks(projectId, episodeId).some(task => task.ownerId === ownerId && task.type !== 'jianying')) {
      throw new Error('当前分集仍有任务等待确认，请先查询原任务');
    }
    const requestId = crypto.randomUUID();
    record = { ownerId, episodeId, taskId: requestId, type: 'storyboard',
      directorInput: { ...command, modelRef, requestId } };
    addPendingTask(projectId, record);
  }

  const { action, ...input } = record.directorInput;
  const read = async (id, options) => {
    const task = await apiGetScriptTask(projectId, id, options);
    const valid = task.id === id && task.projectId === projectId && task.itemId === episodeId
      && task.action === action && task.requestId === input.requestId;
    if (!valid) throw new Error('分镜任务回执与原请求不符');
    return task;
  };
  try {
    let accepted;
    if (record.directorTaskId) accepted = await read(record.directorTaskId, { signal });
    else {
      const submit = episodeTaskEndpoints[action];
      accepted = await submit(episodeId, { ...input, signal });
      if (accepted.requestId !== input.requestId || accepted.projectId !== projectId
        || accepted.itemId !== episodeId || accepted.action !== action) throw new Error('分镜任务回执与原提交不符');
      record = { ...record, directorTaskId: dramaId(accepted.id) };
      addPendingTask(projectId, record);
    }
    const label = action === 'episode_script_generate' ? '本集剧本任务' : '分镜任务';
    const completed = await followDramaWork(accepted, read, { label, signal });
    await apply(completed, input);
    signal.throwIfAborted();
    removePendingTask(projectId, record.taskId, ownerId);
    return completed;
  } catch (error) {
    const finalReworkConflict = error.status === 409 && finalReworkConflicts.has(error.code);
    if (!signal.aborted && (error.taskTerminal || finalReworkConflict || (!record.directorTaskId
      && error.status >= 400 && error.status < 500 && error.status !== 408 && error.status !== 429))) {
      removePendingTask(projectId, record.taskId, ownerId);
    }
    throw error;
  }
}

export function requireDirectorVersion(snapshot, task) {
  const created = task.output?.storyboardSet;
  // Restoring a historical version preserves its version number and advances the current set revision.
  if (created && (!snapshot.set || snapshot.set.revision < created.revision)) {
    throw new Error('分镜任务已完成，仍在读取已保存版本');
  }
}

export function storyboardTaskErrorMessage(error) {
  if (error.isNetworkError) return '网络异常，请检查连接后查询任务结果';
  if (error.code === 'STORYBOARD_WORKBOOK_ROW_CONFLICT') return '当前分镜与原表行不一致，请核对镜号和镜头内容';
  if (error.code === 'STORYBOARD_WORKBOOK_REQUIRED') return '当前分镜未关联原表，请刷新后检查';
  if (error.message === error.code) return '分镜处理失败，请刷新后重试';
  return error.state && error.code ? error.message.replace(`（${error.code}）`, '') : error.message;
}

export async function finishApplicableEpisodeStoryboards({ projectId, episodes, ownerId, signal, report, apply }) {
  for (const episode of episodes) {
    signal.throwIfAborted();
    const episodeId = episode.id;
    try {
      const prior = pendingDramaStoryboardTask(projectId, episodeId, ownerId)?.directorInput;
      const canResume = prior?.action === 'storyboard_generate'
        && (prior.source === 'workbook' || (!prior.source && !prior.baseSetRevision));
      if (prior && !canResume) {
        report(episodeId, '已有其他分镜任务');
        continue;
      }
      let command;
      if (!prior) {
        if (!episode.text.trim()) { report(episodeId, '缺少正文，已跳过'); continue; }
        const { set, shots } = await apiGetDramaStoryboard(episodeId, { signal });
        if (!set) command = { action: 'storyboard_generate' };
        else if (set.sourceId && shots.some(shot => !shot.imagePrompt?.trim() || !shot.videoPrompt?.trim())) {
          command = { action: 'storyboard_generate', source: 'workbook', baseSetRevision: set.revision };
        } else {
          report(episodeId, '已有分镜，已跳过');
          continue;
        }
      }
      report(episodeId, prior ? '正在查询原任务' : '正在生成');
      await finishDramaStoryboardTask({
        projectId, episodeId, ownerId, signal, command,
        apply: async task => {
          const snapshot = await apiGetDramaStoryboard(episodeId, { signal });
          requireDirectorVersion(snapshot, task);
          await apply?.(episodeId);
        },
      });
      report(episodeId, '已生成');
    } catch (error) {
      signal.throwIfAborted();
      const unresolved = pendingDramaStoryboardTask(projectId, episodeId, ownerId);
      report(episodeId, unresolved ? '结果待确认' : '处理失败', storyboardTaskErrorMessage(error));
    }
  }
}
