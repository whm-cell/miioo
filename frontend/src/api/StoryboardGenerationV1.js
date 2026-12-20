/** 受理与查询共用身份核验。历史有号记录可由项目任务接口补齐原分集和请求号。 */
import { getDramaTaskError } from '../utils/DramaTaskError.js';
import { requestJson, getAuthSessionUserId } from './request.js';
import { runProjectWrite, readProjectWrite } from './projectWriteJournal.js';
import { apiListModels } from './config.js';
import { readStoryboardVersion } from './DramaStoryboards.js';

const enc = encodeURIComponent;
const hasId = value => typeof value === 'string' && value.trim().length > 0;
const scope = op => ['storyboard-generation', op.projectId, op.episodeId, op.submissionId].join(':');

export function projectStoryboardTask(task, expected) {
  if (!hasId(task?.id) || !hasId(task.itemId) || !hasId(task.requestId)
    || task.projectId !== expected.projectId || task.action !== 'storyboard_generate'
    || (expected.modelRef && task.modelRef !== expected.modelRef)
    || (expected.taskId && task.id !== expected.taskId)
    || (expected.episodeId && task.itemId !== expected.episodeId)
    || (expected.requestId && task.requestId !== expected.requestId)
    || !['pending', 'running', 'succeeded', 'failed', 'conflicted', 'unknown'].includes(task.state)) {
    throw new Error('分镜任务身份或状态异常，请核对原任务');
  }
  const error = getDramaTaskError(task, '分镜生成失败，请检查剧本或更换模型');
  return { ...task, status: task.state === 'succeeded' ? 'completed' : task.state === 'conflicted' ? 'failed' : task.state,
    resultSetId: task.output?.storyboardSet?.id,
    errorMessage: task.state === 'failed' ? task.errorMessage ?? null : null, error, error_message: error };
}

export async function readStoryboardGenerationTask(op) {
  if (!hasId(op.projectId) || !hasId(op.taskId) || op.ownerId !== getAuthSessionUserId()) throw new Error('无法核验原任务归属');
  const raw = await requestJson('/api/v1/drama-projects/' + enc(op.projectId) + '/tasks/' + enc(op.taskId));
  return projectStoryboardTask(raw, op);
}

async function resolveModel(model) {
  const models = await apiListModels({ category: 'chat', availableOnly: true, fresh: true });
  const matches = model ? models.filter(item => item.modelRef === model) : models.filter(item => item.is_default);
  if (matches.length !== 1 || !matches[0].modelRef) throw new Error('请先在API配置中设置可用的默认文本模型');
  return matches[0].modelRef;
}

// 指纹包含原归属和全部冻结参数。任务编号交给原存储并读回前，写日志始终保留。
function fingerprint({ ownerId, projectId, episodeId, submissionId }, fields) {
  return { ownerId, projectId, episodeId, submissionId, fields };
}

async function send(op, fields, persist, isCurrent) {
  const replay = Boolean(op.requestId);
  const result = await runProjectWrite(scope(op), fingerprint(op, fields), async (record, save) => {
    if (!isCurrent() || op.ownerId !== getAuthSessionUserId()) throw new Error('已离开原分集');
    if (replay && (record.requestId !== op.requestId || !record.body || record.taskId)) {
      throw new Error('原提交已变化，请刷新后核对原任务');
    }
    const pending = { ...op, requestId: record.requestId, modelRef: fields.modelRef };
    if (!replay) {
      record.body = { requestId: record.requestId, ...fields };
      save();
      try {
        await persist(pending);
        if (!isCurrent()) throw new Error('已离开原分集');
      }
      catch (error) { return { refusal: error }; }
    }
    let raw;
    try {
      raw = await requestJson('/api/v1/drama-episodes/' + enc(op.episodeId) + '/storyboard/generations',
        { method: 'POST', body: record.body });
    } catch (error) {
      if (!replay && error.status >= 400 && error.status < 500 && ![408, 429].includes(error.status)
        && error.code !== 'REQUEST_CONFLICT') return { refusal: error };
      // 重放被拒不能证明首次未受理。不要让普通写入的 4xx 清理规则删除原请求。
      throw new Error(error.message, { cause: error });
    }
    const task = projectStoryboardTask(raw, pending);
    record.taskId = task.id;
    save();
    await persist({ ...pending, taskId: task.id });
    return { task };
  });
  if (result.refusal) throw Object.assign(result.refusal, { generationSettled: true });
  return result.task;
}

export async function submitStoryboardGeneration(projectId, { episode_id, ownerId, model, instruction, persist, isCurrent }) {
  if (!episode_id) throw new Error('没有可抽取分镜的正式分集，请先发布剧本解构');
  const modelRef = await resolveModel(model);
  if (!isCurrent()) throw new Error('已离开原分集');
  const current = await readStoryboardVersion(projectId, episode_id);
  const fields = { modelRef, ...(current.set ? { baseSetRevision: current.set.revision } : {}),
    ...(instruction?.trim() ? { instruction: instruction.trim() } : {}) };
  return send({ ownerId, projectId, episodeId: episode_id, submissionId: crypto.randomUUID() }, fields, persist, isCurrent);
}

export async function recoverStoryboardGeneration(op, persist, isCurrent, confirmed) {
  if (op.ownerId !== getAuthSessionUserId()) throw new Error('原任务账号已变化');
  const record = op.submissionId && op.episodeId && op.requestId && readProjectWrite(scope(op));
  if (op.taskId && !record) return readStoryboardGenerationTask(op);
  if (!record?.body || record.requestId !== op.requestId || record.body.requestId !== op.requestId) {
    throw new Error('没有可恢复的原始请求，请先核对后台任务，勿重复生成');
  }
  const { requestId, ...fields } = record.body;
  if (!hasId(fields.modelRef) || record.fingerprint !== JSON.stringify(fingerprint(op, fields))) {
    throw new Error('原请求内容已变化，请核对后台任务');
  }
  if (op.taskId || record.taskId) {
    if (op.taskId && record.taskId && op.taskId !== record.taskId) throw new Error('分镜任务编号不一致，请核对原任务');
    const accepted = { ...op, taskId: op.taskId || record.taskId };
    const task = await readStoryboardGenerationTask(accepted);
    await runProjectWrite(scope(op), fingerprint(op, fields), current => {
      if (current.requestId !== requestId) throw new Error('原请求已变化');
      return persist(accepted);
    });
    return task;
  }
  if (confirmed !== requestId) {
    throw Object.assign(new Error('未取得任务编号，可确认续办原请求，可能首次产生费用'), { canContinue: true });
  }
  return send(op, fields, persist, isCurrent);
}
