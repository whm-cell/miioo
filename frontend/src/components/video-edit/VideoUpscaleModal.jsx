import { useEffect, useRef, useState } from 'react';
import ImageEditChrome from '../image-edit/ImageEditChrome';
import { QualityOption, UpscaleFooter } from '../image-edit/UpscaleControls';
import VideoPlaybackControls from '../ui/VideoPlaybackControls';
import { showGlobalToast } from '../../stores/toastStore';
import '../image-edit/Upscale.css';
import { videoUpscaleOptions } from '../../utils/VideoUpscale.js';
import useVideoEditSubmission from '../../hooks/useVideoEditSubmission';
import VideoEditComparison from './VideoEditComparison';

export default function VideoUpscaleModal({ videoUrl: previewUrl, posterUrl = '', onClose, sourceAsset, onCloseDetail, shotEdit }) {
  // 详情播放可能使用低清预览，升档以原片的显示尺寸为准。
  const videoUrl = sourceAsset?.originalUrl || sourceAsset?.original_url || previewUrl;
  const submission = useVideoEditSubmission(sourceAsset, undefined, 'upscale', shotEdit);
  const [selectedQuality, setQuality] = useState(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [feedbackVisible, setFeedbackVisible] = useState(false);
  const [failed, setFailed] = useState(false);
  const [source, setSource] = useState({});
  const videoRef = useRef(null);
  const feedbackTimerRef = useRef(null);
  const { capability, busy, pending } = submission;
  const { options, current, status } = videoUpscaleOptions(capability?.scenes, source, selectedQuality);
  const routeStatus = !capability ? '正在读取超清档位' : capability.error || status;
  const disabled = !videoUrl || failed || !current || busy || Boolean(pending);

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
    if (!disabled) submission.submit({ mode: 'upscale', resolution: current.resolution });
  }

  function close() {
    videoRef.current?.pause();
    onClose();
    if (submission.active) onCloseDetail?.();
  }

  return <ImageEditChrome title="智能超清" onClose={close} busy={submission.busy} allowCloseWhileBusy zIndex={1400} footer={<UpscaleFooter busy={submission.busy} allowCloseWhileBusy closeLabel="关闭" onClose={close} onSubmit={submit} disabled={disabled} />}>
    <div className="upscale-body">
      <VideoEditComparison submission={submission} onRetry={() => submission.submit(shotEdit ? undefined : pending.options)}>
      <div className="upscale-stage">
        {videoUrl && !failed ? <>
          <video ref={videoRef} src={videoUrl} poster={posterUrl || undefined} preload="metadata" playsInline controls autoPlay muted
            onPlay={() => setIsPlaying(true)} onPause={() => setIsPlaying(false)} onEnded={() => setIsPlaying(false)}
            onError={() => setFailed(true)}
            onLoadedMetadata={(event) => {
              const { videoWidth, videoHeight } = event.currentTarget;
              setSource({ width: videoWidth, height: videoHeight });
            }}
          />
          <VideoPlaybackControls isPlaying={isPlaying} feedbackVisible={feedbackVisible} onToggle={togglePlay} />
        </> : <span role="status">视频加载失败，请关闭后重试</span>}
      </div>
      </VideoEditComparison>
      <div className="upscale-toolbar">
        {routeStatus && <span className="upscale-edit-status" role="status">{routeStatus}</span>}
        <span className="upscale-current-quality">当前画质：{source.width && source.height ? `${source.width} × ${source.height}` : '未知'}</span>
        <div className="upscale-quality-options" role="group" aria-label="选择输出画质">
          {options.map(({ label, reason }) => <QualityOption key={label} value={label} selected={current?.label === label}
            disabled={busy || Boolean(pending) || Boolean(reason)} title={reason || undefined} onClick={setQuality} />)}
        </div>
      </div>
    </div>
  </ImageEditChrome>;
}
