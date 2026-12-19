import { requestJson, getAuthSessionGeneration, assertAuthSessionGeneration } from './request.js';
import { runProjectWrite, readSubjectWrite } from './projectWriteJournal.js';
import { apiListModels } from './config.js';
import { readSubjectGenerationTask } from './SubjectGeneration.js';

const SUBJECT_BATCH_LIMIT = 54;

export function planSubjectBatches(subjects, onlyUndrafted) {
  const selected = subjects.filter(subject => {
    const drafted = subject.primaryCandidateId || subject.primary_image_url || subject.imageUrl;
    return subject.id && !(onlyUndrafted && drafted);
  });
  const ids = [...new Set(selected.map(subject => subject.id))];
  const batches = [];
  for (let start = 0; start < ids.length; start += SUBJECT_BATCH_LIMIT) {
    batches.push(ids.slice(start, start + SUBJECT_BATCH_LIMIT));
  }
  return batches;
}

export async function submitSubjectBatch(projectId, input, onAccepted, { recovery, confirmedRequestId, beforePost } = {}) {
  const intent = { projectId, confirmedRequestId };
  const subjectIds = input.subject_ids;
  if (!Array.isArray(subjectIds) || !subjectIds.length || subjectIds.length > SUBJECT_BATCH_LIMIT || new Set(subjectIds).size !== subjectIds.length) throw new Error('一次最多选择54个不同主体，请调整选择');
  return runProjectWrite('subject-batch:' + projectId, input, async (record, save) => {
    if (!record.body) {
      const models = await apiListModels({ category: 'image', availableOnly: true, fresh: true });
      const matches = models.filter(model => model.modelRef === input.model || model.model_id === input.model || model.id === input.model);
      if (matches.length !== 1 || !matches[0].modelRef) throw new Error('所选模型不可用或身份不明确，请重新选择');
      const project = await requestJson('/api/v1/drama-projects/' + encodeURIComponent(projectId));
      if (project?.id !== projectId || !Number.isSafeInteger(project?.revision) || project.revision < 1) throw new Error('项目版本读取失败');
      beforePost?.(matches[0]);
      record.recovery = recovery;
      record.body = { requestId: record.requestId, baseRevision: project.revision, modelRef: matches[0].modelRef,
        subjectIds, onlyWithoutPrimary: Boolean(input.only_undrafted),
        ...(input.generation_mode ? { generationMode: input.generation_mode } : {}),
        parameters: { ...(input.resolution ? { size: input.resolution } : {}), ...(input.ratio ? { aspect_ratio: input.ratio } : {}) } };
      save();
    } else if (!record.taskId) {
      beforePost?.();
    }
    const task = record.taskId
      ? await readSubjectGenerationTask(projectId, record.taskId, { batch: true })
      : await requestJson('/api/v1/drama-projects/' + encodeURIComponent(projectId) + '/subject-generations', { method: 'POST', body: record.body });
    if (typeof task?.id !== 'string' || !task.id.trim() || task.projectId !== projectId || !['pending','running','succeeded','failed','conflicted','unknown'].includes(task.state)) throw new Error('批量任务结果尚未确认，请保持原输入重试');
    record.taskId = task.id; record.operation = task.id; save();
    intent.keep = await onAccepted?.(task.id, record.requestId) === false;
    return { ...task, task_id: task.id, status: task.state };
  }, intent);
}
/** 使用持久任务逐项观察，不要求后端提供旧SSE协议。 */
export async function observeSubjectBatch(projectId, input, { onTaskCreated, onSubjectImage, onSubjectError, onComplete, signal, ...options } = {}) {
  const generation = getAuthSessionGeneration();
  const check = () => { signal?.throwIfAborted(); assertAuthSessionGeneration(generation); };
  check();
  const accepted = await submitSubjectBatch(projectId, input, onTaskCreated, options);
  const seen = new Set(); let failures = 0;
  for (let poll = 0; poll < 200; poll++) {
    check();
    let task;
    try { task = await readSubjectGenerationTask(projectId, accepted.id, { batch: true }); failures = 0; }
    catch (error) {
      check();
      if (error.taskTerminal || error.code === 'TASK_UNKNOWN' || ++failures >= 3) throw error;
      await new Promise(resolve => setTimeout(resolve, 2500)); continue;
    }
    check();
    for (const item of task.results || []) {
      const id = item.subject_id;
      if (!input.subject_ids.includes(id) || seen.has(id)) continue;
      if (item.image_url) { seen.add(id); await onSubjectImage?.(id, item.image_url, item); }
      else if (item.error) { seen.add(id); await onSubjectError?.(id, item.error); }
    }
    if (task.state === 'unknown') throw Object.assign(new Error('批量生成结果尚未确认，已保留原任务，请稍后查询'), { code: 'TASK_UNKNOWN' });
    if (input.only_undrafted && (task.status === 'completed' || task.state === 'failed')) {
      const skipped = await readSkippedBatchSubjects(projectId, input.subject_ids, seen, task);
      check();
      for (const id of skipped) {
        seen.add(id);
        await onSubjectError?.(id, '已有主图，跳过生成');
      }
    }
    if (['failed', 'conflicted'].includes(task.state)) {
      const message = task.results.find(item => item.error && seen.has(item.subject_id))?.error || task.error;
      throw Object.assign(new Error(message || '批量任务未全部完成，已保留成功结果和原任务'), { code: 'BATCH_FAILED', state: task.state });
    }
    if (task.status === 'completed') {
      if (!input.subject_ids.every(id => seen.has(id))) throw new Error('批量任务已结束但逐项结果不完整，原任务已保留');
      check(); await onComplete?.(); return task;
    }
    await new Promise(resolve => setTimeout(resolve, 2500));
  }
  throw new Error('批量任务等待超时，原任务已保留，请稍后恢复');
}

// 仅核对受理时被服务端过滤的主体。已有输出但候选尚未读到时仍需保留原任务。
export async function readSkippedBatchSubjects(projectId, ids, seen, task) {
  const missing = ids.filter(id => !seen.has(id) && !task.output?.some(row => row.subjectId === id));
  if (!missing.length) return [];
  const current = await requestJson('/api/v1/drama-projects/' + encodeURIComponent(projectId) + '/subjects');
  if (!Array.isArray(current?.items)) throw new Error('批量过滤结果无法确认，请保留原任务');
  const drafted = new Set(current.items.filter(subject => subject.primaryCandidateId).map(subject => subject.id));
  return missing.filter(id => drafted.has(id));
}

// 日志和待办可能同时存在；这里只读，交接完成前保留日志。
export function recoverSubjectBatchSubmission(projectId) {
  const saved = readSubjectWrite('subject-batch:' + projectId, projectId);
  if (!saved) return null;
  const { input, body, recovery } = saved;
  const tab = recovery?.tab ?? input.subjectTab;
  if (!['char', 'scene', 'prop'].includes(tab) || !Array.isArray(body.subjectIds) || !body.subjectIds.length
    || body.subjectIds.some(id => typeof id !== 'string' || !id.trim())
    || body.subjectIds.length > SUBJECT_BATCH_LIMIT || new Set(body.subjectIds).size !== body.subjectIds.length
    || JSON.stringify(body.subjectIds) !== JSON.stringify(input.subject_ids)
    || body.onlyWithoutPrimary !== Boolean(input.only_undrafted)) {
    throw new Error('批量原请求归属无法核验，请核对原任务');
  }
  if (!saved.taskId && !saved.frozen) {
    throw Object.assign(new Error('原批量请求无法核验，请先核对原任务'), { subjectIds: body.subjectIds });
  }
  return { ...saved, type: 'batch-subject', tab, subjectIds: body.subjectIds,
    expectedSubjectIds: body.subjectIds, onlyUndrafted: body.onlyWithoutPrimary,
    primaryVersions: recovery?.primaryVersions, progress: recovery?.progress ?? input.progress };
}
