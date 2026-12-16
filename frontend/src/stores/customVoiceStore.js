/** 拆分录音提交和服务端音色列表。刷新后保留受理任务编号。 */
import { create } from 'zustand';
import { apiCloneRecordedVoice } from '../api/voices.js';
import { readWorkbenchJob, workbenchErrorMessage } from '../api/creation.js';
import { recordingToWave } from '../utils/RecordingWave.js';
import { showGlobalToast } from './toastStore.js';
import { getAuthRequestSignal, getAuthSessionUserId } from '../api/request.js';
import { writeWorkbenchPending } from '../utils/CreationPendingStore.js';

const controllers = new Set();

export const useCustomVoiceStore = create(set => ({
  jobs: [],
  submit: input => {
    const userId = getAuthSessionUserId();
    if (!userId) return;
    const controller = new AbortController();
    const signal = getAuthRequestSignal(controller.signal);
    controllers.add(controller);
    const requestId = crypto.randomUUID();
    const update = patch => {
      if (!signal.aborted) set(state => ({ jobs: state.jobs.map(job => job.id === requestId ? { ...job, ...patch } : job) }));
    };
    set(state => ({ jobs: [{ id: requestId, name: input.name, tags: input.tags, notes: input.notes, submitting: true }, ...state.jobs] }));
    void (async () => {
      try {
        const file = await recordingToWave(input.audio, input.capabilities);
        signal.throwIfAborted();
        const accepted = await apiCloneRecordedVoice({ ...input, file, requestId, signal });
        signal.throwIfAborted();
        const job = readWorkbenchJob('clone', accepted);
        if (!job.id || !job.voiceRef) throw new Error('未返回音色或任务编号，请刷新音色列表核对');
        update({ submitting: false, voiceRef: job.voiceRef, jobId: job.id });
        try {
          writeWorkbenchPending(userId, job);
          window.dispatchEvent(new Event('mio:workbench-job-accepted'));
        } catch { showGlobalToast('浏览器无法保存音色克隆任务编号，可在我的音色中核对', 'warning'); }
      } catch (error) {
        if (signal.aborted) return;
        const uncertain = error.isNetworkError || error.status === 408 || error.status >= 500 && !error.code;
        const message = uncertain ? '克隆提交结果待确认，请刷新我的音色核对' : workbenchErrorMessage(error);
        update({ submitting: false, uncertain, error: message });
        showGlobalToast(message, 'error');
      } finally { controllers.delete(controller); }
    })();
  },
  remove: id => set(state => ({ jobs: state.jobs.filter(job => job.id !== id && job.voiceRef !== id) })),
}));

if (typeof window !== 'undefined') window.addEventListener('auth:session-changed', () => {
  controllers.forEach(controller => controller.abort());
  controllers.clear();
  useCustomVoiceStore.setState({ jobs: [] });
});
