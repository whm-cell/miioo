import { useContext, useEffect, useRef, useState } from 'react';
import { showGlobalToast } from '../stores/toastStore';
import { VideoEditSubmissionContext } from '../components/video-edit/VideoEditSubmissionContext';
import { EMPTY_VIDEO_EDIT, runVideoEdit, useVideoEditStore, videoEditKey } from '../stores/videoEditStore';
import { apiGetProviderModels } from '../api/config.js';
import { apiGetDramaShotVideoEditRoutes } from '../api/dramaStoryboard.js';

const SHOT_EDIT_ERRORS = {
  SHOT_VIDEO_EDIT_ROUTE_UNSUPPORTED: '当前模型已不支持此视频编辑档位，请重新打开编辑器选择',
  VIDEO_CAPABILITIES_STALE: '模型能力已变更，请按最新可用档位重新确认',
  SHOT_VIDEO_EDIT_DURATION_UNSUPPORTED: '原视频画面时长超出所选档位支持范围',
  SHOT_VIDEO_EDIT_SOURCE_INVALID: '无法读取原视频画面，请选择可播放的镜头候选',
  CANDIDATE_NOT_FOUND: '原视频候选已移除，请重新选择',
};

export function shotVideoEditDurationHint(duration, resolution) {
  const minimum = resolution === '4k' ? 2 : 3;
  return Number.isFinite(duration) && duration > 0 && (duration < minimum - 0.01 || duration > 15.01)
    ? `此档要求原视频画面时长为 ${minimum}–15 秒，当前视频约 ${Number(duration.toFixed(2))} 秒`
    : '';
}

export default function useVideoEditSubmission(source, onComplete, mode = 'trim', shotEdit) {
  const host = useContext(VideoEditSubmissionContext);
  const fromShot = Boolean(shotEdit);
  const canvas = host?.canvas === true;
  const submitFromHost = canvas ? host.submit : host;
  const workbenchUpscale = mode === 'upscale' && typeof host === 'function';
  const key = videoEditKey(source, mode);
  const state = useVideoEditStore((store) => store.tasks[key] || EMPTY_VIDEO_EDIT);
  const mounted = useRef(false);
  const [hostState, setHostState] = useState(EMPTY_VIDEO_EDIT);
  const [capability, setCapability] = useState(null);
  const [routeAttempt, setRouteAttempt] = useState(0);
  const hostBusy = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  useEffect(() => {
    if (!fromShot && mode !== 'upscale') return;
    const controller = new AbortController();
    const { signal } = controller;
    const request = mode === 'upscale'
      ? apiGetProviderModels({ category: 'video', signal })
      : apiGetDramaShotVideoEditRoutes({ signal });
    request.then(result => {
      if (!controller.signal.aborted) setCapability(result);
    }).catch(error => {
      if (!controller.signal.aborted && error.name !== 'AbortError') setCapability({ routes: {}, errors: {}, error: error.message });
    });
    return () => controller.abort();
  }, [fromShot, mode, routeAttempt]);

  async function submit(options, onStarted) {
    if (!canvas && !fromShot && !workbenchUpscale) {
      const result = submitFromHost
        ? await submitFromHost(source, options, onStarted)
        : await runVideoEdit(source, options, onStarted, { recover: state.pending?.recoverable === true });
      if (result && mounted.current) await onComplete?.(result);
      return;
    }
    if (hostBusy.current) return;
    hostBusy.current = true;
    setHostState({ ...EMPTY_VIDEO_EDIT, busy: true, active: true });
    try {
      const result = await (fromShot ? shotEdit.submit(options) : submitFromHost(source, options, onStarted));
      if (result && mounted.current) await onComplete?.(result);
      if (mounted.current) setHostState((fromShot || workbenchUpscale) && result ? { ...EMPTY_VIDEO_EDIT, result, active: true } : EMPTY_VIDEO_EDIT);
    } catch (error) {
      if (mounted.current) {
        const message = fromShot ? SHOT_EDIT_ERRORS[error.code] ?? error.message : error.message;
        if (fromShot && error.code === 'VIDEO_CAPABILITIES_STALE') {
          setCapability(null);
          setRouteAttempt(value => value + 1);
        }
        setHostState({ ...EMPTY_VIDEO_EDIT, error: message, active: fromShot || workbenchUpscale });
        if (canvas) showGlobalToast(message, 'error');
      }
    } finally { hostBusy.current = false; }
  }
  if (!fromShot) return { ...(canvas || workbenchUpscale ? hostState : state), submit, capability };
  const busy = hostState.busy || shotEdit.status === 'running';
  const pending = shotEdit.status === 'pending' ? { recoverOriginal: true } : null;
  return { ...hostState, busy, pending, active: hostState.active || busy || Boolean(pending), submit, capability };
}
