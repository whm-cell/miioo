import { dramaId } from '../api/dramaRequest.js';
import {
  apiConfirmScriptWorkspace, apiGetScriptTask, apiRecoverScriptEpisodeTasks, apiRefreshScriptBlueprint,
  apiRegenerateScriptEpisode, apiResplitScriptStructure,
} from '../api/subject.js';

const scriptActions = new Set(['script_confirm', 'script_resplit', 'episode_regenerate', 'script_blueprint_refresh']);

export async function readActiveScriptTask(projectId, summaries, signal, read = apiGetScriptTask) {
  if (!summaries.length) return null;
  const tasks = await Promise.all(summaries.map(task => read(projectId, task.id, { signal })));
  return tasks.find(task => scriptActions.has(task.action)) ?? null;
}

export function openScriptTaskJournal(ownerId, projectId, storage = localStorage) {
  const key = `miioo:drama-script-task:${ownerId}:${projectId}`;
  return {
    read() {
      const value = storage.getItem(key);
      if (value === null) return null;
      const draft = JSON.parse(value);
      if (draft.ownerId !== ownerId || draft.projectId !== projectId || !scriptActions.has(draft.action)
        || !draft.input || typeof draft.input.modelRef !== 'string') {
        throw new Error('剧本任务恢复记录无效');
      }
      dramaId(draft.input.requestId);
      if (draft.taskId) dramaId(draft.taskId);
      if (draft.recovery) dramaId(draft.recovery.requestId);
      return draft;
    },
    save(draft) {
      if (!ownerId) throw new Error('请先确认当前登录账号');
      const value = JSON.stringify({ ...draft, ownerId, projectId });
      storage.setItem(key, value);
      if (storage.getItem(key) !== value) throw new Error('无法保存剧本任务的原请求');
    },
    clear() {
      storage.removeItem(key);
    },
  };
}

export async function readOrSubmitScriptTask(projectId, journal, draft, signal, endpoints = {
  read: apiGetScriptTask, confirm: apiConfirmScriptWorkspace, resplit: apiResplitScriptStructure, regenerate: apiRegenerateScriptEpisode,
  blueprint: apiRefreshScriptBlueprint, recover: apiRecoverScriptEpisodeTasks,
}) {
  if (draft.recovery && !draft.recovery.accepted) {
    journal.save(draft);
    const { requestId, baseRevision } = draft.recovery;
    let accepted;
    try {
      accepted = await endpoints.recover(projectId, draft.taskId, { requestId, baseRevision, signal });
    } catch (error) {
      if (error.status >= 400 && error.status < 500 && error.status !== 408 && error.status !== 429) {
        journal.save({ ...draft, recovery: undefined });
      }
      throw error;
    }
    if (accepted.id !== draft.taskId || accepted.projectId !== projectId || accepted.action !== draft.action) {
      throw new Error('恢复回执与原剧本任务不符');
    }
    journal.save({ ...draft, recovery: { ...draft.recovery, accepted: true } });
    return accepted;
  }
  if (draft.taskId) return endpoints.read(projectId, draft.taskId, { signal });
  journal.save(draft);
  const input = { ...draft.input, signal };
  let accepted;
  try {
    if (draft.action === 'script_confirm') accepted = await endpoints.confirm(projectId, input);
    else if (draft.action === 'script_resplit') accepted = await endpoints.resplit(projectId, input);
    else if (draft.action === 'episode_regenerate') accepted = await endpoints.regenerate(projectId, draft.itemId, input);
    else if (draft.action === 'script_blueprint_refresh') accepted = await endpoints.blueprint(projectId, input);
    else throw new Error('不支持的剧本任务');
  } catch (error) {
    if (error.status >= 400 && error.status < 500 && error.status !== 408) journal.clear();
    throw error;
  }
  if (accepted.requestId !== input.requestId || accepted.projectId !== projectId || accepted.action !== draft.action) {
    throw new Error('剧本回执与原提交不符');
  }
  journal.save({ ...draft, taskId: dramaId(accepted.id) });
  return accepted;
}
