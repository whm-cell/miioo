import { useCallback, useEffect, useRef, useState } from 'react';
import {
  apiCancelWorkbenchAudio, apiGetWorkbenchJob, apiRecoverWorkbenchJob, apiSubmitWorkbenchAudio,
  apiSubmitWorkbenchImage, apiGetWorkbenchAudioRecord, canCancelWorkbenchAudio, readWorkbenchJob, submitVersionedVideo,
  workbenchErrorMessage,
} from '../../api/creation.js';
import { getAuthRequestSignal } from '../../api/request.js';
import { readWorkbenchPending, workbenchPendingPrefix, writeWorkbenchPending } from '../../utils/CreationPendingStore.js';
import { IMAGE_EDIT_SCENES, resolvePublicErrorMessage } from '../../utils/ProviderModelMessages.js';

const POLL_MS = 3000;
const MAX_POLL_MS = 30_000;
const keyOf = job => `${job.type}:${job.id}`;
const apiForType = { image: apiSubmitWorkbenchImage, audio: apiSubmitWorkbenchAudio };

export function useCreationGeneration({ userId, onPublished, onEdited, onReport, listImageEdits, settleImageEdit }) {
  const [jobs, setJobs] = useState([]);
  const [submitting, setSubmitting] = useState(null);
  const lifetime = useRef(null);
  const pending = useRef(new Map());
  const watchers = useRef(new Map());
  const publishRef = useRef(onPublished);
  const editedRef = useRef(onEdited);
  const journalReader = useRef(listImageEdits);
  const journalWriter = useRef(settleImageEdit);
  const waiters = useRef(new Map());
  const reportRef = useRef(onReport);
  const postLock = useRef(false);
  const controlLocks = useRef(new Set());
  useEffect(() => {
    publishRef.current = onPublished;
    editedRef.current = onEdited;
    reportRef.current = onReport;
    journalReader.current = listImageEdits;
    journalWriter.current = settleImageEdit;
  }, [onPublished, onEdited, onReport, listImageEdits, settleImageEdit]);

  const publishJob = useCallback(view => {
    const key = keyOf(view);
    pending.current.set(key, view);
    setJobs([...pending.current.values()]);
    try { writeWorkbenchPending(userId, view); }
    catch { reportRef.current('warning', '浏览器无法保存任务编号，这个页面仍会继续查询'); }
    return view;
  }, [userId]);

  const update = useCallback((type, raw, previous, signal) => {
    signal.throwIfAborted();
    const view = { ...readWorkbenchJob(type, raw, previous?.hasAsyncIdentity), edit: previous?.edit };
    // 视频 409 后保留原编号，直到查询确认该终态已不可恢复。
    if (previous?.recoveryDenied && previous.status === view.status && previous.errorCode === view.errorCode
      && (type !== 'video' || view.recoverable)) {
      view.recoverable = false;
      view.recoveryDenied = true;
    }
    return publishJob(view);
  }, [publishJob]);

  const watch = useCallback((entry, parentSignal) => {
    const key = keyOf(entry);
    if (watchers.current.has(key)) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([parentSignal, controller.signal]);
    watchers.current.set(key, controller);
    let timer;
    let retryDelay = 0;
    let last = entry;
    const finish = () => {
      clearTimeout(timer);
      if (watchers.current.get(key) === controller) watchers.current.delete(key);
    };
    const tick = async () => {
      let readingJob = true;
      try {
        last = update(last.type, await apiGetWorkbenchJob(last.type, last.id, { signal }), last, signal);
        readingJob = false;
        if (last.active && !last.recoverable) {
          retryDelay = 0;
          timer = setTimeout(tick, POLL_MS);
          return;
        }
        if (last.edit) {
          const waiting = waiters.current.get(key);
          const hasOutput = last.outputs.some(output => output.assetId);
          const definitiveFailure = !last.recoverable && ['failed', 'rejected', 'cancelled'].includes(last.status);
          const definitiveSuccess = !last.recoverable && hasOutput;
          if (last.edit.journal && (definitiveSuccess || definitiveFailure)) {
            await journalWriter.current?.({
              owner: userId, scope: last.edit.journal.scope, requestId: last.edit.journal.requestId,
              sourceId: last.edit.sourceId, mode: last.edit.mode, jobId: last.id,
            });
            signal.throwIfAborted();
          }
          if (hasOutput) {
            const result = await editedRef.current(last, signal);
            signal.throwIfAborted();
            if (!last.recoverable) {
              try { writeWorkbenchPending(userId, { ...last, edit: undefined }); }
              catch { reportRef.current('warning', '浏览器无法更新本地任务状态'); }
            }
            waiting?.resolve(result);
          } else {
            const message = resolvePublicErrorMessage({
              code: last.errorCode, message: last.errorMessage,
              sceneKey: last.type === 'image' ? IMAGE_EDIT_SCENES[last.edit.mode] : undefined,
              fallback: '编辑未返回可用资产，请核对原任务',
            });
            waiting?.reject(Object.assign(new Error(message), {
              ...(last.type === 'image' && { code: last.errorCode }),
              terminal: !last.recoverable && ['failed', 'rejected', 'cancelled', 'not_found'].includes(last.status),
            }));
          }
          waiters.current.delete(key);
        }
        finish();
        if (last.outputs.some(output => output.assetId) && last.type !== 'clone' && last.type !== 'media') {
          if (last.type === 'audio' && last.recordId) {
            let record;
            try { record = await apiGetWorkbenchAudioRecord(last.recordId, { signal }); }
            catch (error) {
              if (signal.aborted) return;
              reportRef.current('warning', error.message);
            }
            if (!signal.aborted) publishRef.current(last, record);
          } else publishRef.current(last);
        }
      } catch (error) {
        if (signal.aborted) { finish(); return; }
        const { status } = error;
        if ((status == null && error.isNetworkError) || status === 408 || status === 429 || (status >= 500 && status < 600)) {
          retryDelay = Math.min(MAX_POLL_MS, (retryDelay || POLL_MS) * 2);
          timer = setTimeout(tick, retryDelay);
          return;
        }
        finish();
        waiters.current.get(key)?.reject(error);
        waiters.current.delete(key);
        if (readingJob && error.status === 404) update(last.type, last.type === 'video' ? { id: last.id, state: 'not_found' } : { jobId: last.id, status: 'not_found' }, last, signal);
        else reportRef.current('error', workbenchErrorMessage(error));
      }
    };
    signal.addEventListener('abort', finish, { once: true });
    void tick();
  }, [update, userId]);

  useEffect(() => {
    if (!userId) return;
    const controller = new AbortController();
    const signal = getAuthRequestSignal(controller.signal);
    lifetime.current = signal;
    const pendingWaiters = waiters.current;
    const restore = () => {
      try {
        for (const entry of readWorkbenchPending(userId)) {
          if (!pending.current.has(keyOf(entry))) watch(entry, signal);
        }
      } catch {
        reportRef.current('warning', '浏览器中的任务编号暂时无法读取');
      }
    };
    const onStorage = event => {
      if (event.key?.startsWith(workbenchPendingPrefix(userId))) restore();
    };
    restore();
    void journalReader.current?.(userId).then(records => {
      if (signal.aborted) return;
      for (const record of records) {
        watch({
          ...readWorkbenchJob('image', record.accepted),
          edit: { kind: 'image', sourceId: record.sourceId, mode: record.mode, journal: { scope: record.scope, requestId: record.requestId } },
        }, signal);
      }
    }).catch(error => {
      if (!signal.aborted) reportRef.current('warning', error.message);
    });
    window.addEventListener('storage', onStorage);
    window.addEventListener('mio:workbench-job-accepted', restore);
    return () => {
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('mio:workbench-job-accepted', restore);
      controller.abort();
      for (const waiter of pendingWaiters.values()) waiter.reject(signal.reason);
      pendingWaiters.clear();
      lifetime.current = null;
    };
  }, [userId, watch]);

  const submit = useCallback(async (type, prepare, reload) => {
    const signal = lifetime.current;
    if (postLock.current || !signal || signal.aborted) return false;
    postLock.current = true;
    setSubmitting(type);
    let startedPost = false;
    try {
      const input = { ...await prepare(signal), requestId: crypto.randomUUID() };
      signal.throwIfAborted();
      startedPost = true;
      const raw = type === 'video'
        ? await submitVersionedVideo(input, { signal, reload })
        : await apiForType[type](input, { signal });
      const job = update(type, raw, null, signal);
      watch(job, signal);
      return true;
    } catch (error) {
      if (!signal.aborted && error.name !== 'AbortError') {
        const ambiguous = startedPost && (error.isNetworkError || error.status === 408 || error.status >= 500 && error.code == null);
        reportRef.current('error', ambiguous ? '提交结果待确认，请先核对任务或历史，勿重复发送' : workbenchErrorMessage(error));
      }
      return false;
    } finally {
      postLock.current = false;
      if (!signal.aborted) setSubmitting(null);
    }
  }, [update, watch]);

  const rememberEdit = useCallback((type, raw, edit) => {
    const signal = lifetime.current;
    if (!signal) throw new DOMException('页面已离开', 'AbortError');
    return update(type, raw, { edit }, signal);
  }, [update]);

  const followEdit = useCallback((type, raw, edit) => {
    const job = rememberEdit(type, raw, edit);
    const key = keyOf(job);
    return new Promise((resolve, reject) => {
      waiters.current.set(key, { resolve, reject });
      watch(job, lifetime.current);
    });
  }, [rememberEdit, watch]);

  const control = async (entry, action) => {
    const signal = lifetime.current;
    if (!signal || signal.aborted) return;
    const key = keyOf(entry);
    const latest = pending.current.get(key) ?? entry;
    if (action === 'get') { watch(latest, signal); return; }
    if (controlLocks.current.has(key)) return;
    if (action === 'recover' && !latest.recoverable) return;
    if (action === 'cancel' && !canCancelWorkbenchAudio(latest)) return;
    controlLocks.current.add(key);
    watchers.current.get(key)?.abort();
    try {
      const job = update(entry.type, await (action === 'recover'
        ? apiRecoverWorkbenchJob(entry.type, entry.id, { signal })
        : apiCancelWorkbenchAudio(entry.id, { signal })), latest, signal);
      watch(job, signal);
      return job;
    } catch (error) {
      if (!signal.aborted) {
        if (action === 'recover' && ['image', 'video'].includes(entry.type) && error.status === 409 && error.code === 'RESULT_CONFLICT') {
          publishJob({ ...latest, recoveryDenied: true, recoverable: false });
          reportRef.current('warning', '原任务当前无法恢复，可继续查询原状态');
          return;
        }
        reportRef.current('error', workbenchErrorMessage(error));
        if (latest.active && !latest.recoverable) watch(latest, signal);
      }
    } finally { controlLocks.current.delete(key); }
  };

  return { jobs, submitting, submit, control, rememberEdit, followEdit };
}
