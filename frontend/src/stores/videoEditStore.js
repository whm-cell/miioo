import { create } from 'zustand';
import { getAuthRequestSignal } from '../api/request.js';
import { readWorkbenchPending } from '../utils/CreationPendingStore.js';
import { resolveVideoEdit, submitVideoEdit, videoEditPayload } from '../api/VideoEdit';
import { validateSourceAsset } from '../utils/MediaEditRequest';
import { showGlobalToast } from '../stores/toastStore';
import { invalidate } from '../utils/cache';
import { useCreationStore } from '../stores/creationStore';
import { normalizeCreationHistoryItem } from '../utils/creationHistoryAdapter';
import { openVideoFrameDestination } from '../utils/VideoFrameDestination';

export const EMPTY_VIDEO_EDIT = { busy: false, active: false, result: null, error: '', pending: null };
export const useVideoEditStore = create((set) => ({
  tasks: {},
  ownerId: null,
  notices: [],
  dismissNotice: () => set((state) => ({ notices: state.notices.slice(1) })),
}));

export function recoverVideoEdits(ownerId) {
  if (!ownerId) return;
  if (ownerId !== useVideoEditStore.getState().ownerId) {
    useVideoEditStore.setState({ ownerId, tasks: {}, notices: [] });
  }
  const records = [];
  try {
    for (let i = 0; i < sessionStorage.length; i++) {
      const key = sessionStorage.key(i);
      if (!key?.startsWith('miioo:video-edit:')) continue;
      try {
        const work = JSON.parse(sessionStorage.getItem(key));
        if (work?.ownerId === ownerId && work.source && work.accepted
          && !work.uncertain && work.options?.persistToCreation !== false) records.push(work);
      } catch { /* 单条损坏记录不影响其他任务恢复。 */ }
    }
  } catch { return; }
  for (const work of records) void runVideoEdit(work.source, work.options);
}
export function videoEditKey(source, mode) {
  try { return `miioo:video-edit:${validateSourceAsset(source)}:${mode}${source?.canvasEditScope ? `:canvas:${source.canvasEditScope}` : ''}`; }
  catch { return ''; }
}
function update(key, patch) {
  useVideoEditStore.setState((state) => ({ tasks: { ...state.tasks, [key]: { ...(state.tasks[key] || EMPTY_VIDEO_EDIT), ...patch } } }));
}
function remember(key, work) {
  try {
    if (work) sessionStorage.setItem(key, JSON.stringify(work));
    else sessionStorage.removeItem(key);
  } catch { /* 存储不可用时由页面内共享状态防止重复提交。 */ }
}

function savedEdit(key, ownerId) {
  try {
    const work = JSON.parse(sessionStorage.getItem(key));
    return work?.ownerId === ownerId ? work : null;
  } catch { return null; } // 存储不可读时，页面内任务仍按原编号续查。
}

function checkWorkbenchUpscale(ownerId, sourceId) {
  // 刷新后首次 GET 返回前，原任务可能还没有进入工作台内存列表。
  if (readWorkbenchPending(ownerId).some(job => job.edit?.mode === 'upscale' && job.edit.sourceId === sourceId)) {
    throw new Error('这段视频有待确认的超清任务，请先查看原任务');
  }
}

export async function submitWorkbenchUpscale(ownerId, source, options, signal) {
  const key = videoEditKey(source, 'upscale');
  checkWorkbenchUpscale(ownerId, validateSourceAsset(source));
  if (useVideoEditStore.getState().tasks[key]?.pending?.ownerId === ownerId || savedEdit(key, ownerId)) {
    throw new Error('上次超清尚未确认，请先核查原任务或资产库');
  }
  // 受理前和资产库共用同源标记；拿到编号后交还工作台既有任务记录。
  const pending = { ownerId, uncertain: true };
  remember(key, pending);
  try {
    const receipt = await submitVideoEdit(source, options, { signal });
    signal.throwIfAborted();
    remember(key, null);
    return receipt;
  } catch (error) {
    if (error.rejected) remember(key, null);
    else if (!signal.aborted) {
      error.message = '超清提交结果待确认，请先核查任务或资产库，不要重复生成';
      // 会话存储写满时，关窗后仍应保留当前账号的未决提交。
      if (ownerId === useVideoEditStore.getState().ownerId) {
        update(key, { ...EMPTY_VIDEO_EDIT, active: true, error: error.message, pending });
      }
    }
    throw error;
  }
}

// 弹窗卸载只取消订阅，不中止请求与资产写回。
export async function runVideoEdit(source, options, onStarted, { recover = false } = {}) {
    const storageKey = videoEditKey(source, options.mode);
    const current = useVideoEditStore.getState().tasks[storageKey] || EMPTY_VIDEO_EDIT;
    if (current.busy) return;
    const pending = { current: current.pending };
    const signal = getAuthRequestSignal();
    const ownerId = useVideoEditStore.getState().ownerId;
    let started = false;
    let placeholder;
    try {
      const assetId = validateSourceAsset(source);
      if (!pending.current) {
        pending.current = savedEdit(storageKey, ownerId);
        if (!pending.current) {
          videoEditPayload(options);
          if (options.mode === 'upscale' && !source.canvasEditScope) checkWorkbenchUpscale(ownerId, assetId);
          pending.current = {
            options, ownerId,
            source: {
              asset_id: assetId,
              canvas_id: source.canvas_id,
              model: source.model,
              ratio: source.ratio,
              resolution: source.resolution,
            },
          };
        }
      }
      const work = pending.current;
      if (work.ownerId && work.ownerId !== useVideoEditStore.getState().ownerId) return;
      if (work.uncertain) throw new Error('上次提交结果尚不明确，请先核查任务或资产库，避免重复生成');
      if (work.options.persistToCreation !== false && ['trim', 'upscale', 'subtitle_remove'].includes(options.mode)) {
        work.generationId ||= `video-edit-${Date.now()}-${Math.random().toString(36).slice(2)}`;
        work.createdAt ||= new Date().toISOString();
        placeholder = {
          id: work.generationId, createdAt: work.createdAt,
          model: work.options.mode === 'upscale' ? '视频智能超清' : source.model,
          ratio: source.ratio, resolution: work.options.resolution || source.resolution,
          cards: [{ id: null, type: 'video', status: 'loading', videoUrl: null }],
        };
        useCreationStore.getState().replaceGeneration('video', work.generationId, placeholder);
      }
      update(storageKey, { busy: true, active: true, error: '', pending: work, placeholder });
      started = true;
      if (options.mode === 'trim') showGlobalToast('正在保存剪辑片段', 'info');
      onStarted?.();
      if (!work.accepted) {
        work.uncertain = true;
        remember(storageKey, work);
        const receipt = await submitVideoEdit(work.source, {
          ...work.options,
          canvas_id: work.source.canvas_id,
        }, { signal });
        // 只保留续查所需的身份，不将请求快照、地址和执行细节存入会话。
        work.accepted = work.options.mode === 'upscale' ? { id: receipt.id } : receipt;
        work.uncertain = false;
        remember(storageKey, work);
      }
      let result;
      // 受理后的读取失败不代表生成失败，只查询原任务，禁止重复提交。
      for (;;) {
        if (work.ownerId && work.ownerId !== useVideoEditStore.getState().ownerId) return;
        try {
          signal.throwIfAborted();
          const read = resolveVideoEdit(work.accepted, work.options.mode, { recover, signal });
          recover = false;
          result = await read;
          break;
        } catch (error) {
          work.recoverable = error.recoverable === true;
          const retryable = !error.resultInvalid && (error.name === 'TypeError'
            || /超时/.test(error.message) || error.status === 408 || error.status === 429 || error.status >= 500);
          if (error.terminal || error.rejected || !retryable) throw error;
          await new Promise((resolve) => setTimeout(resolve, 10000));
        }
      }
      signal.throwIfAborted();
      const type = ['frame_extract', 'last_frame'].includes(work.options.mode) ? 'image' : 'video';
      if (work.ownerId && work.ownerId !== useVideoEditStore.getState().ownerId) return;
      if (work.options.persistToCreation !== false) {
        invalidate(`creation_history:${type}:`);
        invalidate('project-assets:');
        const store = useCreationStore.getState();
        const generation = normalizeCreationHistoryItem(result, type);
        if (placeholder) store.replaceGeneration(type, placeholder.id, { ...generation, id: placeholder.id, createdAt: placeholder.createdAt });
        else store.addGeneration(type, generation);
        store.updateHistoryMeta(type, { page: 0, hasMore: true, initialized: false });
        window.dispatchEvent(new CustomEvent('miioo:video-edit-saved', { detail: { result, type, ownerId: work.ownerId } }));
      }
      if (!work.options.suppressSuccessToast) {
        const href = work.options.resultHref;
        if (type === 'image' && href) {
          showGlobalToast('选帧图片已经保存成功，请', 'success', {
            action: { label: '查看', href, onClick: () => openVideoFrameDestination(href) },
          });
        } else {
          showGlobalToast(type === 'image' ? '选帧图片已经保存成功' : work.options.mode === 'trim' ? '剪辑片段已保存' : '编辑视频已保存', 'success');
        }
      }
      pending.current = null;
      remember(storageKey, null);
      update(storageKey, { result, pending: null, error: '', placeholder: null });
      return result;
    } catch (error) {
      if (ownerId !== useVideoEditStore.getState().ownerId) return;
      if (signal.aborted) {
        // 改密等操作中断查询后可能仍是原账号，保留原编号的续查入口。
        if (started) update(storageKey, { error: pending.current?.accepted
          ? '读取中断，请继续读取原任务' : '视频提交结果待确认，请先核查任务或资产库' });
        return;
      }
      // 无法自动恢复的读取异常也退出加载展示，但保留受理信息供人工继续读取。
      if (placeholder && (error.rejected || error.terminal || !pending.current?.uncertain)) {
        useCreationStore.getState().deleteGeneration('video', placeholder.id);
      }
      if (error.rejected || error.terminal) {
        pending.current = null;
        if (storageKey) remember(storageKey, null);
      }
      if (started) update(storageKey, { error: error.message || '视频编辑失败，请重试', pending: pending.current, placeholder: null });
      if (started) {
        useVideoEditStore.setState((state) => ({ notices: [...state.notices, {
          title: pending.current?.uncertain ? '视频任务提交结果待确认' : options.mode === 'trim' ? '剪辑片段保存失败' : '视频编辑失败',
          message: pending.current?.uncertain
            ? `${error.message || '网络异常'}。暂时无法确认后台是否已受理，请先核查任务或资产库，不要重复生成。`
            : error.message || '视频编辑失败，请稍后重试',
        }] }));
      } else showGlobalToast(error.message || '视频编辑失败，请重试', 'error');
    } finally {
      if (started && ownerId === useVideoEditStore.getState().ownerId) update(storageKey, { busy: false });
    }
  }
