import { useContext, useEffect, useRef, useState } from 'react';
import { showGlobalToast } from '../stores/toastStore';
import { VideoEditSubmissionContext } from '../components/video-edit/VideoEditSubmissionContext';
import { EMPTY_VIDEO_EDIT, runVideoEdit, useVideoEditStore, videoEditKey } from '../stores/videoEditStore';

export default function useVideoEditSubmission(source, onComplete, mode = 'trim') {
  const host = useContext(VideoEditSubmissionContext);
  const canvas = host?.canvas === true;
  const submitFromHost = canvas ? host.submit : host;
  const key = videoEditKey(source, mode);
  const state = useVideoEditStore((store) => store.tasks[key] || EMPTY_VIDEO_EDIT);
  const mounted = useRef(false);
  const [hostState, setHostState] = useState(EMPTY_VIDEO_EDIT);
  const hostBusy = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  async function submit(options, onStarted) {
    if (!canvas) {
      const result = await (submitFromHost || runVideoEdit)(source, options, onStarted);
      if (result && mounted.current) await onComplete?.(result);
      return;
    }
    if (hostBusy.current) return;
    hostBusy.current = true;
    setHostState({ ...EMPTY_VIDEO_EDIT, busy: true, active: true });
    try {
      const result = await submitFromHost(source, options, onStarted);
      if (result && mounted.current) await onComplete?.(result);
      if (mounted.current) setHostState(EMPTY_VIDEO_EDIT);
    } catch (error) {
      if (mounted.current) {
        setHostState({ ...EMPTY_VIDEO_EDIT, error: error.message });
        showGlobalToast(error.message, 'error');
      }
    } finally { hostBusy.current = false; }
  }
  return { ...(canvas ? hostState : state), submit };
}
