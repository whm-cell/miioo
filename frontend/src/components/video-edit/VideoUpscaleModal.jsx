import { useEffect, useRef, useState } from 'react';
import ImageEditChrome from '../image-edit/ImageEditChrome';
import { QualityOption, UpscaleFooter } from '../image-edit/UpscaleControls';
import VideoPlaybackControls from '../ui/VideoPlaybackControls';
import { showGlobalToast } from '../../stores/toastStore';
import '../image-edit/Upscale.css';
import useVideoEditSubmission, { shotVideoEditDurationHint } from '../../hooks/useVideoEditSubmission';
import VideoEditComparison from './VideoEditComparison';

const QUALITY_OPTIONS = ['1080P', '4K'];

export default function VideoUpscaleModal({ videoUrl, posterUrl = '', onClose, sourceAsset, onCloseDetail, shotEdit }) {
  const submission = useVideoEditSubmission(sourceAsset, undefined, 'upscale', shotEdit);
  const [selectedQuality, setQuality] = useState(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [feedbackVisible, setFeedbackVisible] = useState(false);
  const [failed, setFailed] = useState(false);
  const [source, setSource] = useState({});
  const videoRef = useRef(null);
  const feedbackTimerRef = useRef(null);
  const quality = selectedQuality ?? QUALITY_OPTIONS.find(value => submission.capability?.routes[value.toLowerCase()]) ?? '1080P';
  const resolution = quality.toLowerCase();
  const route = submission.capability?.routes[resolution];
  const routeStatus = shotEdit && (!submission.capability ? '正在读取可用模型' : submission.capability.error
    || submission.capability.errors[resolution] || (!route ? '当前账号没有支持该超清档位的模型'
      : shotVideoEditDurationHint(source.duration ?? sourceAsset?.duration, resolution) || '保留原声'));

  useEffect(() => () => clearTimeout(feedbackTimerRef.current), []);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !videoUrl) return undefined;

    const playVideo = () => {
      video.play().catch(() => {
        // 浏览器阻止自动播放时保留暂停状态，用户仍可通过播放控件启动。
      });
    };
    video.addEventListener('canplay', playVideo, { once: true });
    if (video.readyState >= 3) playVideo();
    return () => video.removeEventListener('canplay', playVideo);
  }, [videoUrl]);

  function togglePlay() {
    const video = videoRef.current;
    if (!video) return;
    const nextPlaying = video.paused;
    clearTimeout(feedbackTimerRef.current);
    setIsPlaying(nextPlaying);
    setFeedbackVisible(true);
    feedbackTimerRef.current = setTimeout(() => setFeedbackVisible(false), 500);
    if (nextPlaying) video.play().catch(() => { setIsPlaying(false); setFeedbackVisible(false); });
    else video.pause();
  }

  function submit() {
    if (!videoUrl) {
      showGlobalToast('未找到可用视频，请关闭后重试', 'error');
      return;
    }
    if (!shotEdit) submission.submit({ mode: 'upscale', resolution: quality, duration: videoRef.current?.duration });
    else if (route) submission.submit({ mode: 'upscale', ...route, resolution });
  }

  function close() {
    videoRef.current?.pause();
    onClose();
    if (submission.active) onCloseDetail?.();
  }

  return <ImageEditChrome title="智能超清" onClose={close} busy={submission.busy} allowCloseWhileBusy zIndex={1400} footer={<UpscaleFooter busy={submission.busy} allowCloseWhileBusy closeLabel="关闭" onClose={close} onSubmit={submit} disabled={!videoUrl || failed || Boolean(shotEdit && !route)} />}>
    <div className="upscale-body">
      <VideoEditComparison submission={submission} onRetry={shotEdit ? () => submission.submit() : submit}>
      <div className="upscale-stage">
        {videoUrl && !failed ? <>
          <video ref={videoRef} src={videoUrl} poster={posterUrl || undefined} preload="metadata" playsInline controls autoPlay muted
            onPlay={() => setIsPlaying(true)} onPause={() => setIsPlaying(false)} onEnded={() => setIsPlaying(false)}
            onError={() => setFailed(true)}
            onLoadedMetadata={(event) => {
              const { videoWidth, videoHeight, duration } = event.currentTarget;
              setSource({ dimensions: `${videoWidth} × ${videoHeight}`, duration });
            }}
          />
          <VideoPlaybackControls isPlaying={isPlaying} feedbackVisible={feedbackVisible} onToggle={togglePlay} />
        </> : <span role="status">视频加载失败，请关闭后重试</span>}
      </div>
      </VideoEditComparison>
      <div className="upscale-toolbar">
        {routeStatus && <span className="upscale-edit-status" role="status">{routeStatus}</span>}
        <span className="upscale-current-quality">当前画质：{source.dimensions || '未知'}</span>
        <div className="upscale-quality-options" role="group" aria-label="选择输出画质">
          {QUALITY_OPTIONS.map((value) => <QualityOption key={value} value={value} selected={quality === value}
            disabled={submission.busy || Boolean(shotEdit && !submission.capability?.routes[value.toLowerCase()])}
            title={shotEdit ? submission.capability?.errors[value.toLowerCase()] : undefined} onClick={setQuality} />)}
        </div>
      </div>
    </div>
  </ImageEditChrome>;
}
