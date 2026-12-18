/** 会话内录音提交状态；弹窗关闭不终止提交，不持久化录音。 */
import { create } from 'zustand';
import { apiCloneRecordedVoice } from '../api/voices';
import { apiUploadMediaAsset } from '../api/MediaAssets';
import { recordingToWave } from '../utils/RecordingWave';
import { showGlobalToast } from './toastStore';
import { getAuthSessionGeneration } from '../api/request';
const controllers = new Set();

export const useCustomVoiceStore = create((set) => ({
  jobs: [],
  submit: async (input) => {
    const generation = getAuthSessionGeneration();
    const controller = new AbortController();
    controllers.add(controller);
    const current = () => generation === getAuthSessionGeneration() && !controller.signal.aborted;
    const id = crypto.randomUUID();
    const update = (patch) => { if (current()) set((state) => ({ jobs: state.jobs.map((job) => job.id === id ? { ...job, ...patch } : job) })); };
    set((state) => ({ jobs: [{ id, name: input.name, tags: input.tags, notes: input.notes, submitting: true }, ...state.jobs] }));
    let dispatched = false;
    try {
      if (input.sampleAuthorization !== true) throw new Error('请先授权使用录音生成音色');
      const file = await recordingToWave(input.audio, input.parameters, input.autoStopSeconds);
      if (!current()) return;
      const { signal } = controller;
      const { assetId } = await apiUploadMediaAsset(file, { signal });
      if (!current()) return;
      dispatched = true;
      const job = await apiCloneRecordedVoice({ ...input, sampleAssetId: assetId, requestId: id, signal });
      update({ submitting: false, voiceRef: job.voiceRef, cloneStatus: job.status,
        errorCode: job.errorCode, errorMessage: job.errorMessage });
    } catch (error) {
      if (!current()) return;
      const uncertain = dispatched && (!error.status || error.status === 408 || error.status >= 500);
      const message = uncertain ? '提交结果待确认，请刷新音色列表核实，勿重复生成' : error.message || '音色生成失败';
      update({ submitting: false, uncertain, error: message, errorCode: error.code });
      showGlobalToast('error', message);
    } finally {
      controllers.delete(controller);
    }
  },
  remove: (id) => set((state) => ({ jobs: state.jobs.filter((job) => job.id !== id && job.voiceRef !== id) })),
}));

if (typeof window !== 'undefined') window.addEventListener('auth:session-changed', () => {
  controllers.forEach((controller) => controller.abort());
  controllers.clear();
  useCustomVoiceStore.setState({ jobs: [] });
});
