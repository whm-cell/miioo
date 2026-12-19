import { imageRatios, imageModelOptions } from '../utils/ImageGenerationParams.js';
import { getDramaTaskError } from '../utils/DramaTaskError.js';
import { requestJson } from './request.js';
import { runProjectWrite, readSubjectWrite } from './projectWriteJournal.js';
import { apiListModels } from './config.js';
import { readSubjectRecord, updateSubjectRecord, readSubjectCandidates } from './DramaSubjects.js';

// 表单展示、偏好回填与新请求的最终目录校验使用同一组合规则。
export function subjectImageSelection(models, input, parametersOnly = false) {
  const currentModel = models.find(item => item.value === input.model)
    || models.find(item => item.is_default) || models[0];
  const model = currentModel?.value || '';
  const availableResolutions = currentModel?.resolutions || [];
  const resolution = availableResolutions.includes(input.resolution) ? input.resolution : availableResolutions[0] || '';
  const availableRatios = imageRatios(currentModel, resolution);
  const ratio = availableRatios.includes(input.ratio) ? input.ratio
    : availableRatios.includes('16:9') ? '16:9' : availableRatios[0] || '';
  // 仅当前可选的档位参与组合判断，目录可能保留已下架档位的旧映射。
  const invalid = (!resolution || !ratio) && (parametersOnly
    || availableResolutions.some(size => imageRatios(currentModel, size).length > 0));
  const parameterError = model && invalid ? '请选择支持分辨率和画面比例组合的模型或分辨率' : '';
  return { model, ratio, resolution, currentModel, availableResolutions, availableRatios, parameterError };
}

export function assertSubjectImageParams(freshModel, input) {
  const { model, resolution, ratio, parameterError } = subjectImageSelection(imageModelOptions([freshModel]), input);
  if (!model || parameterError || resolution !== (input.resolution || '') || ratio !== (input.ratio || '')) {
    throw new Error('模型参数已变化，请刷新后重新选择分辨率和画面比例');
  }
}

/** 单次生成只提交已确认参数，未知提交保持原请求身份。 */
export async function generateSubject(projectId, subjectId, { recovery, confirmedRequestId, beforePost, onAccepted, ...input }) {
  const intent = { projectId, confirmedRequestId };
  return runProjectWrite('subject-generation:' + subjectId, input, async (record, save) => {
    if (!record.body) {
      const models = await apiListModels({ category: 'image', availableOnly: true, fresh: true });
      const matches = models.filter(model => model.modelRef === input.model || model.id === input.model || model.model_id === input.model);
      if (matches.length !== 1 || !matches[0].modelRef) throw new Error('所选图片模型不可用或身份不明确，请重新选择');
      let subject = await readSubjectRecord(projectId, subjectId);
      if (subject.id !== subjectId) throw new Error('主体身份异常');
      if (input.prompt != null && subject.displayPrompt !== input.prompt) {
        subject = await updateSubjectRecord(projectId, subjectId, { displayPrompt: input.prompt, baseRevision: subject.revision });
      }
      const parameters = {};
      if (input.size || input.resolution) parameters.size = input.size || input.resolution;
      if (input.ratio) parameters.aspect_ratio = input.ratio;
      beforePost?.(matches[0]);
      record.recovery = recovery;
      record.body = { requestId: record.requestId, baseRevision: subject.revision, modelRef: matches[0].modelRef,
        ...(input.generation_mode ? { generationMode: input.generation_mode } : {}), parameters };
      save();
    } else if (!record.taskId) {
      beforePost?.();
    }
    const task = record.taskId
      ? await readSubjectGenerationTask(projectId, record.taskId)
      : await requestJson('/api/v1/drama-subjects/' + encodeURIComponent(subjectId) + '/generations', { method: 'POST', body: record.body });
    if (typeof task?.id !== 'string' || !task.id.trim() || task.projectId !== projectId
      || !['pending', 'running', 'succeeded', 'failed', 'conflicted', 'unknown'].includes(task.state)) {
      throw new Error('生成受理结果尚未确认，请核对原请求');
    }
    record.taskId = record.operation = task.id;
    save();
    intent.keep = await onAccepted?.(task.id, record.requestId) === false;
    return { ...task, _taskId: task.id, task_id: task.id, status: task.state };
  }, intent);
}
export async function readSubjectGenerationTask(projectId, taskId, { batch = false } = {}) {
  const task = await requestJson('/api/v1/drama-projects/' + encodeURIComponent(projectId) + '/tasks/' + encodeURIComponent(taskId));
  if (task?.id !== taskId || task.projectId !== projectId) throw new Error('主体任务归属或身份异常');
  if (!['pending', 'running', 'succeeded', 'failed', 'conflicted', 'unknown'].includes(task.state)) throw new Error('主体任务状态异常');
  const results = [];
  for (const result of Array.isArray(task.output) ? task.output : []) {
    if (Array.isArray(result.candidateIds) && result.candidateIds.length) {
      const candidates = await readSubjectCandidates(projectId, result.subjectId);
      for (const id of result.candidateIds) {
        const candidate = candidates.items.find(item => item.id === id);
        if (candidate?.taskId === taskId && (candidate.subjectId == null || candidate.subjectId === result.subjectId)) results.push({ ...candidate, subject_id: result.subjectId });
      }
    } else {
      const error = getDramaTaskError(task, '主体生成未成功', result);
      if (error) results.push({ subject_id: result.subjectId, error });
    }
  }
  if (!batch && task.state === 'unknown') throw Object.assign(new Error('生成结果尚未确认，已保留原任务，请稍后查询'), { code: 'TASK_UNKNOWN' });
  const error = getDramaTaskError(task, '主体生成未成功');
  if (!batch && error) throw Object.assign(new Error(results.find(item => item.error)?.error || error), {
    code: task.errorCode || 'TASK_FAILED', taskTerminal: true,
  });
  return { ...task, status: task.state === 'succeeded' ? 'completed' : task.state,
    errorMessage: task.state === 'failed' ? task.errorMessage ?? null : null, results, error };
}

// 恢复仅返回原任务或待确认意图。查询与正常提交共用页面上的一条轮询。
export function recoverSubjectSubmission(projectId, subjectId) {
  const saved = readSubjectWrite('subject-generation:' + subjectId, projectId);
  if (!saved) return null;
  if ((!saved.taskId && !saved.frozen) || saved.recovery?.subjectId !== subjectId || !['char', 'scene', 'prop'].includes(saved.recovery.tab)) {
    throw new Error('单主体原请求归属无法核验，请核对原任务');
  }
  const { tab, placeholderId, primaryVersion } = saved.recovery;
  return { ...saved, type: 'subject-single', subjectId, tab, placeholderId, primaryVersion };
}
