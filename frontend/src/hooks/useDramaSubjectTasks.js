import { useCallback, useEffect, useRef, useState } from 'react';
import {
  apiBatchGenerate, apiEditSubjectCandidate, apiExtractSubjectFields, apiGenerateSubjectImage,
  apiGetScriptTask, subjectCandidateEditMessage,
} from '../api/subject.js';
import { dramaFailureFields, followDramaWork } from '../api/dramaRequest.js';
import { getAuthSessionGeneration } from '../api/request.js';
import { resolvePublicErrorMessage } from '../utils/ProviderModelMessages.js';
import { addPendingTask, assertPendingTaskStorageReady, getPendingTasks, removePendingTask } from '../utils/taskPersistence.js';
import { showGlobalToast } from '../stores/toastStore';

const isSubjectTask = record => record.type === 'subject-single' || record.type === 'batch-subject';
const affectedSubjects = record => record.subjectIds ?? [record.subjectId];
const unresolvedStatuses = new Set(['unknown', 'pending', 'processing']);
const rejectedBeforeAcceptance = error => error.status >= 400 && error.status < 500 && ![408, 429].includes(error.status);

function subjectTaskMessage({ code, message, isFallbackMessage }) {
  return resolvePublicErrorMessage({ code, message: isFallbackMessage ? undefined : message, fallback: '主体任务失败，请检查输入后重试' });
}

function subjectOutcomes(record, result) {
  const rows = Array.isArray(result.output) ? new Map(result.output.map(item => [item.subjectId, item])) : null;
  const canBeFiltered = rows && record.command?.input.onlyWithoutPrimary;
  const firstFailure = rows ? result.output.find(item => item.status === 'failed') ?? null : null;
  return affectedSubjects(record).map(subjectId => {
    const output = rows?.get(subjectId) ?? (canBeFiltered ? { status: 'skipped' } : {
      status: result.state, errorCode: result.errorCode,
    });
    const needsCheck = unresolvedStatuses.has(output.status);
    const outcome = { ...output, subjectId, needsCheck, errorMessage: null };
    const { code, message } = dramaFailureFields(result.state === 'failed' ? result : null, output, firstFailure);
    if (record.command?.action === 'edit' && output.status !== 'succeeded') {
      outcome.errorMessage = subjectCandidateEditMessage({ state: needsCheck ? 'unknown' : output.status, code, message },
        record.command.input?.operation);
    } else if (output.status === 'failed') {
      outcome.errorMessage = subjectTaskMessage({ code, message });
    }
    return outcome;
  });
}

function reportUnresolvedEdit(setOutcomes, record, code) {
  const [status] = subjectOutcomes(record, { state: 'unknown', errorCode: code });
  setOutcomes(previous => ({ ...previous, [status.subjectId]: status }));
}

export function dispatchSubjectTask(projectId, command, requestId, signal) {
  const { action, subjectId, input } = command;
  const params = { ...input, requestId, signal };
  if (action === 'generation') return apiGenerateSubjectImage(projectId, subjectId, params);
  if (action === 'batch') return apiBatchGenerate(projectId, params);
  if (action === 'fields') return apiExtractSubjectFields(subjectId, params);
  if (action === 'edit') return apiEditSubjectCandidate(projectId, subjectId, params);
  throw new Error('主体任务类型无效');
}

export function useDramaSubjectTasks({ projectId, ownerId, refresh }) {
  const [active, setActive] = useState({});
  const [outcomes, setOutcomes] = useState({});
  const scopeRef = useRef(null);
  const refreshRef = useRef(refresh);
  useEffect(() => { refreshRef.current = refresh; }, [refresh]);

  const observe = useCallback(async (record, initial, scope, readEditedCandidate) => {
    const { signal } = scope.controller;
    const current = () => scopeRef.current === scope && !signal.aborted && scope.session === getAuthSessionGeneration();
    const editing = record.command?.action === 'edit';
    let reported = false;
    try {
      const first = initial ?? await apiGetScriptTask(projectId, record.taskId, { signal });
      let result;
      try {
        result = await followDramaWork(first, (id, options) => apiGetScriptTask(projectId, id, options), {
          label: '主体任务', signal,
        });
      } catch (error) {
        if (!error.result) throw error;
        result = error.result;
      }
      if (!current()) return;
      const statuses = subjectOutcomes(record, result);
      const [editStatus] = statuses;
      let edited;
      if (editing && editStatus.status === 'succeeded') {
        if (!editStatus.candidateIds?.length) throw new Error('编辑成功回执缺少候选编号，请查询原任务');
        edited = await readEditedCandidate?.(editStatus);
        if (!current()) return;
      }
      const unresolved = statuses.filter(item => item.needsCheck).map(item => item.subjectId);
      if (!unresolved.length) removePendingTask(projectId, record.taskId, ownerId);
      else if (record.subjectIds) addPendingTask(projectId, { ...record, subjectIds: unresolved });
      setOutcomes(previous => ({ ...previous, ...Object.fromEntries(statuses.map(item => [item.subjectId, item])) }));
      reported = true;
      if (!readEditedCandidate) await refreshRef.current?.(result);
      if (!current()) return;
      if (readEditedCandidate && !edited) throw Object.assign(new Error(editStatus.errorMessage ?? '编辑图片结果仍待读取，请查询原任务'), {
        code: editStatus.errorCode, state: editStatus.status, result,
      });
      if (statuses.length === 1 && editStatus.errorMessage) showGlobalToast(editStatus.errorMessage, 'warning', { compact: true });
      else if (statuses.some(item => !['succeeded', 'skipped'].includes(item.status))) showGlobalToast('部分主体未完成，请查看各主体状态', 'warning');
      else showGlobalToast('主体任务已完成', 'success');
      return edited;
    } catch (error) {
      if (editing && !reported && current()) reportUnresolvedEdit(setOutcomes, record, error.code);
      if (readEditedCandidate) throw error;
      if (current()) showGlobalToast(editing ? subjectCandidateEditMessage(error, record.command.input?.operation) : subjectTaskMessage(error), 'error', { compact: true });
    } finally {
      scope.work.delete(record.taskId);
      if (scopeRef.current === scope && !signal.aborted) {
        setActive(previous => Object.fromEntries(Object.entries(previous).filter(([id]) => id !== record.taskId)));
      }
    }
  }, [ownerId, projectId]);

  const resume = useCallback(async (record, scope) => {
    const { signal } = scope.controller;
    if (signal.aborted || scope.session !== getAuthSessionGeneration() || scope.work.has(record.taskId)) return;
    if (record.submissionUnknown) {
      if (record.command?.action === 'edit') {
        reportUnresolvedEdit(setOutcomes, record);
        throw new Error('原主体编辑任务受理结果待确认，请勿重复提交');
      }
      if (!record.command) throw new Error('原主体任务受理结果待确认，请勿重复提交');
      scope.work.add(record.taskId);
      setActive(previous => ({ ...previous, [record.taskId]: record }));
      try {
        const accepted = await dispatchSubjectTask(projectId, record.command, record.taskId, signal);
        if (accepted.requestId !== record.taskId || accepted.projectId !== projectId) throw new Error('主体任务回执与原请求不符');
        const current = { ...record, taskId: accepted.id, submissionUnknown: false };
        addPendingTask(projectId, current);
        removePendingTask(projectId, record.taskId, ownerId);
        if (!signal.aborted && scopeRef.current === scope && !scope.work.has(current.taskId)) {
          scope.work.add(current.taskId);
          setActive(previous => ({ ...previous, [current.taskId]: current }));
          await observe(current, accepted, scope);
        }
      } catch (error) {
        if (rejectedBeforeAcceptance(error)) removePendingTask(projectId, record.taskId, ownerId);
        throw error;
      } finally {
        scope.work.delete(record.taskId);
        if (!signal.aborted) setActive(previous => Object.fromEntries(Object.entries(previous).filter(([id]) => id !== record.taskId)));
      }
      return;
    }
    scope.work.add(record.taskId);
    setActive(previous => ({ ...previous, [record.taskId]: record }));
    await observe(record, null, scope);
  }, [observe, ownerId, projectId]);

  useEffect(() => {
    if (!ownerId || !projectId) return;
    const scope = { controller: new AbortController(), session: getAuthSessionGeneration(), work: new Set() };
    scopeRef.current = scope;
    queueMicrotask(() => {
      if (scope.controller.signal.aborted) return;
      try {
        const tasks = getPendingTasks(projectId, '').filter(record => record.ownerId === ownerId && isSubjectTask(record));
        setActive({});
        setOutcomes({});
        tasks.filter(record => record.drama).forEach(record => {
          void resume(record, scope).catch(error => {
            if (!scope.controller.signal.aborted) showGlobalToast(subjectTaskMessage(error), 'error', { compact: true });
          });
        });
      } catch (error) {
        showGlobalToast(error.message, 'error');
      }
    });
    return () => scope.controller.abort();
  }, [ownerId, projectId, resume]);

  const recheck = async subjectId => {
    const scope = scopeRef.current;
    if (!scope || scope.controller.signal.aborted) return;
    try {
      const record = getPendingTasks(projectId, '').find(item => item.ownerId === ownerId && item.drama
        && isSubjectTask(item) && affectedSubjects(item).includes(subjectId));
      if (record) await resume(record, scope);
    } catch (error) {
      if (!scope.controller.signal.aborted) showGlobalToast(subjectTaskMessage(error), 'error', { compact: true });
    }
  };

  const submit = async (selection, command, readEdit) => {
    const readEditedCandidate = command.action === 'edit' ? readEdit : undefined;
    const scope = scopeRef.current;
    if (!scope || scope.controller.signal.aborted || scope.session !== getAuthSessionGeneration()) {
      if (readEditedCandidate) throw new DOMException('主体编辑会话已失效', 'AbortError');
      return false;
    }
    const { signal } = scope.controller;
    const requestId = crypto.randomUUID();
    const draft = { ...selection, command, drama: true, taskId: requestId, submissionUnknown: true, episodeId: '', ownerId };
    let accepted;
    let dispatched = false;
    try {
      assertPendingTaskStorageReady(projectId, ownerId);
      const existing = getPendingTasks(projectId, '').find(record => record.ownerId === ownerId && isSubjectTask(record)
        && affectedSubjects(record).some(id => affectedSubjects(draft).includes(id)));
      if (existing) {
        if (existing.drama) void resume(existing, scope).catch(error => {
          if (!signal.aborted) showGlobalToast(subjectTaskMessage(error), 'error', { compact: true });
        });
        throw new Error('已有主体任务，正在核对原编号');
      }
      addPendingTask(projectId, draft);
      scope.work.add(requestId);
      setActive(previous => ({ ...previous, [requestId]: draft }));
      setOutcomes(previous => Object.fromEntries(Object.entries(previous).filter(([id]) => !affectedSubjects(draft).includes(id))));
      dispatched = true;
      accepted = await dispatchSubjectTask(projectId, command, requestId, signal);
      if (accepted.requestId !== requestId || accepted.projectId !== projectId) throw new Error('主体任务回执与原请求不符');
      const record = { ...draft, taskId: accepted.id, submissionUnknown: false };
      addPendingTask(projectId, record);
      removePendingTask(projectId, requestId, ownerId);
      if (!signal.aborted && scopeRef.current === scope) {
        scope.work.add(record.taskId);
        setActive(previous => ({ ...previous, [record.taskId]: record }));
        if (readEditedCandidate) return await observe(record, accepted, scope, readEditedCandidate);
        void observe(record, accepted, scope);
      }
      if (readEditedCandidate) throw new DOMException('主体编辑会话已失效', 'AbortError');
      return true;
    } catch (error) {
      if (!accepted && rejectedBeforeAcceptance(error)) {
        try { removePendingTask(projectId, requestId, ownerId); }
        catch (storageError) { showGlobalToast(storageError.message, 'error'); }
      }
      if (readEditedCandidate) {
        if (dispatched && !accepted && !rejectedBeforeAcceptance(error) && !signal.aborted) {
          reportUnresolvedEdit(setOutcomes, draft, error.code);
        }
        throw error;
      }
      if (!signal.aborted) showGlobalToast(subjectTaskMessage(error), 'error', { compact: true });
      return false;
    } finally {
      scope.work.delete(requestId);
      if (!signal.aborted) setActive(previous => Object.fromEntries(Object.entries(previous).filter(([id]) => id !== requestId)));
    }
  };

  return { submit, active, outcomes, recheck };
}
