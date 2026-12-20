/** 受理与查询共用身份核验。历史有号记录可由项目任务接口补齐原分集和请求号。 */
import { getDramaTaskError } from '../utils/DramaTaskError.js';
import { requestJson, getAuthSessionUserId } from './request.js';
import { runProjectWrite, readProjectWrite } from './projectWriteJournal.js';
import { apiListModels } from './config.js';
import { readStoryboardVersion } from './DramaStoryboards.js';

const enc = encodeURIComponent;
const hasId = value => typeof value === 'string' && value.trim().length > 0;
const scope = op => [op.mode ? 'storyboard-rework-' + op.mode : 'storyboard-generation', op.projectId, op.episodeId, op.submissionId].join(':');

export function projectStoryboardTask(task, expected) {
  if (!hasId(task?.id) || !hasId(task.itemId) || !hasId(task.requestId)
    || task.projectId !== expected.projectId || task.action !== (expected.mode ? 'storyboard_rework' : 'storyboard_generate')
    || (expected.mode && expected.baseSetRevision != null && task.baseRevision !== expected.baseSetRevision)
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

// 两个执行冲突可在受理、重放或查询时直接返回，不能据此判断模型未调用。
function reworkConflict(op, error) {
  if (!op.mode || error.status !== 409) return null;
  const reason = {
    STORYBOARD_REWORK_SUBJECT_REFERENCE_LOST: '主体引用丢失',
    STORYBOARD_REWORK_FIELD_SCOPE_VIOLATION: '修改超出确认范围',
  }[error.code];
  if (op.mode === 'execute' && reason) return new Error(reason + '，模型可能已调用，请核对后重新分析');
  if (['STORYBOARD_REWORK_ANALYSIS_CONFLICT', 'REVISION_CONFLICT'].includes(error.code)) {
    return new Error('分镜版本或分析已变化，请刷新核对后重新分析');
  }
  return null;
}

export async function readStoryboardGenerationTask(op) {
  if (!hasId(op.projectId) || !hasId(op.taskId) || op.ownerId !== getAuthSessionUserId()) throw new Error('无法核验原任务归属');
  try {
    const raw = await requestJson('/api/v1/drama-projects/' + enc(op.projectId) + '/tasks/' + enc(op.taskId));
    return projectStoryboardTask(raw, op);
  } catch (error) {
    const conflict = reworkConflict(op, error);
    if (conflict) throw Object.assign(conflict, { generationSettled: true });
    throw error;
  }
}

async function resolveModel(model) {
  const models = await apiListModels({ category: 'chat', availableOnly: true, fresh: true });
  const matches = model ? models.filter(item => item.modelRef === model) : models.filter(item => item.is_default);
  if (matches.length !== 1 || !matches[0].modelRef) throw new Error('请先在API配置中设置可用的默认文本模型');
  return matches[0].modelRef;
}

// 指纹包含原归属和全部冻结参数。任务编号交给原存储并读回前，写日志始终保留。
function fingerprint({ ownerId, projectId, episodeId, submissionId, setId }, fields) {
  return { ownerId, projectId, episodeId, submissionId, setId, fields };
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
      raw = await requestJson('/api/v1/drama-episodes/' + enc(op.episodeId) + '/storyboard/' + (op.mode ? 'rework' : 'generations'),
        { method: 'POST', body: record.body });
    } catch (error) {
      const conflict = reworkConflict(op, error);
      if (conflict) return { refusal: conflict };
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
  if (fields.mode !== op.mode || !hasId(fields.modelRef) || record.fingerprint !== JSON.stringify(fingerprint(op, fields))) {
    throw new Error('原请求内容已变化，请核对后台任务');
  }
  if (op.taskId || record.taskId) {
    if (op.taskId && record.taskId && op.taskId !== record.taskId) throw new Error('分镜任务编号不一致，请核对原任务');
    const accepted = { ...op, taskId: op.taskId || record.taskId };
    let task, conflict;
    try { task = await readStoryboardGenerationTask(accepted); }
    catch (error) {
      if (!error.generationSettled) throw error;
      // 日志中已核验的编号即使首次查询返回执行冲突，也须交接后一起清理。
      conflict = error;
    }
    await runProjectWrite(scope(op), fingerprint(op, fields), current => {
      if (current.requestId !== requestId) throw new Error('原请求已变化');
      return persist(accepted);
    });
    if (conflict) throw conflict;
    return task;
  }
  if (confirmed !== requestId) {
    throw Object.assign(new Error('未取得任务编号，可确认续办原请求，可能首次产生费用'), { canContinue: true });
  }
  return send(op, fields, persist, isCurrent);
}

const changedVersion = () => new Error('分镜版本或所选镜头已变化，请刷新核对后重新分析');

function checkedTargets(current, setId, revision, ids) {
  const selected = new Set(ids);
  if (!selected.size || selected.size !== ids.length || !setId || current.set?.id !== setId
    || current.set.revision !== revision) throw changedVersion();
  const targets = current.shots.flatMap((shot, index) => selected.has(shot.id)
    ? [{ shotId: shot.id, number: index + 1, description: shot.description }] : []);
  if (targets.length !== selected.size) throw changedVersion();
  return targets;
}

export async function submitStoryboardRework(projectId, {
  episodeId, ownerId, instruction, targetShotIds, saved, analysis, persist, isCurrent,
}) {
  if (!hasId(instruction) || instruction.length > 8000) throw new Error('请填写 1 至 8000 字的改写要求');
  const modelRef = await resolveModel();
  if (!isCurrent()) throw new Error('已离开原分集');
  const current = await readStoryboardVersion(projectId, episodeId);
  const { visible, revision } = saved;
  const approved = analysis?.operation;
  if (analysis) {
    const allowed = new Set(analysis.targets.map(target => target.shotId));
    if (!approved.taskId || analysis.clarification || approved.instruction !== instruction
      || approved.modelRef !== modelRef || approved.episodeId !== episodeId
      || approved.projectId !== projectId || approved.ownerId !== ownerId
      || targetShotIds.some(id => !allowed.has(id))) {
      throw new Error('要求、模型或范围已变化，请重新分析');
    }
  } else if (visible.some((row, index) => row.episodeId !== episodeId || row.setId !== current.set?.id
    || row.backendId !== current.shots[index]?.id || row.revision !== current.shots[index]?.revision)) {
    throw changedVersion();
  }
  const setId = approved?.setId ?? visible[0]?.setId;
  const baseSetRevision = approved?.baseSetRevision ?? revision;
  checkedTargets(current, setId, baseSetRevision, targetShotIds);
  const fields = { mode: approved ? 'execute' : 'analyze', modelRef, baseSetRevision, instruction, targetShotIds,
    ...(approved ? { analysisTaskId: approved.taskId } : {}) };
  const op = { projectId, ownerId, episodeId, submissionId: crypto.randomUUID(), setId,
    loadedCount: approved?.loadedCount ?? visible.length, ...fields };
  return send(op, fields, persist, isCurrent);
}

// 已交接编号后才解析成功输出。顺序取自当前版本，绝不把持久化的 shotNumber 当作显示位置。
export async function readStoryboardAnalysis(op, task, restoredPage) {
  if (!hasId(op.instruction) || !hasId(op.modelRef) || !hasId(op.setId) || !Array.isArray(op.targetShotIds)
    || !op.targetShotIds.length || !Number.isSafeInteger(op.baseSetRevision)
    || !Number.isSafeInteger(op.loadedCount) || op.loadedCount < op.targetShotIds.length) {
    throw Object.assign(new Error('缺少原分析上下文，请重新分析'), { generationSettled: true });
  }
  const output = task.output;
  if (output?.mode !== 'analyze' || task.settledRevision !== op.baseSetRevision
    || !Array.isArray(output.targets) || typeof output.needsClarification !== 'boolean'
    || (output.needsClarification ? !hasId(output.clarification) : !output.targets.length)) {
    throw new Error('分镜分析结果不完整，请核对原任务');
  }
  const fields = new Map(output.targets.map(target => [target.shotId, target.fields]));
  const current = restoredPage ? { set: restoredPage.set, shots: restoredPage.rows } : await readStoryboardVersion(op.projectId, op.episodeId);
  let selected;
  try { selected = checkedTargets(current, op.setId, op.baseSetRevision, op.targetShotIds); }
  catch (error) { throw Object.assign(error, { generationSettled: true }); }
  const targets = selected.filter(row => fields.has(row.shotId)).map(row => ({ ...row, fields: fields.get(row.shotId) }));
  if (targets.length !== output.targets.length || targets.some(row => !Array.isArray(row.fields) || !row.fields.length)) {
    throw new Error('分析范围与所选镜头不符，请核对原任务');
  }
  return { operation: op, targets, clarification: output.needsClarification ? output.clarification : null };
}

export function storyboardChangedIds(op, task) {
  const changes = task.output?.changes;
  const confirmed = new Set(op.targetShotIds);
  if (task.output?.mode !== 'execute' || !Array.isArray(changes) || !changes.length
    || !Number.isSafeInteger(op.loadedCount) || !Number.isSafeInteger(task.settledRevision)
    || task.resultSetId !== op.setId || changes.some(change => !confirmed.delete(change.shotId))) {
    throw new Error('实际修改与确认范围不符，请核对原任务');
  }
  return changes.map(change => change.shotId);
}
