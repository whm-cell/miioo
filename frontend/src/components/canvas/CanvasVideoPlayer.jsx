/**
 * 视频节点：单击选中自动播放、原生控制条、媒体恢复及独立拖动区域。
 * 2026-11-11：区分单击选中和拖动选中，拖动不触发自动播放；失活仍暂停。
 * 2026-12-16：匿名分享无选中态，点击播放后展示原生控制条。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { LoaderCircle, Play, RotateCw } from 'lucide-react';
import { useMediaPlayback } from '../../hooks/useMediaPlayback';
import AsyncImagePreview from '../AsyncImagePreview';
import VideoCircleBadge from '../ui/VideoCircleBadge';
import { shouldPauseCanvasVideo } from './CanvasVideoInteraction';
import { useCanvasVideoAutoplay } from './UseCanvasVideoAutoplay';
import { CANVAS_HLS_MIME, getCanvasVideoPlaybackSource } from './CanvasMediaSources';
import { hasBlockingDialog } from './CanvasModalGuard';

export default function CanvasVideoPlayer({ src: originalUrl, hlsUrl, previewVideoUrl, poster, active = false, clickToPlay = false }) {
  const videoRef = useRef(null);
  const containerRef = useRef(null);
  const [requested, setRequested] = useState(false);
  const requestPlayback = useCallback(() => setRequested(true), []);
  const [supportsHls] = useState(() => Boolean(globalThis.document?.createElement('video').canPlayType(CANVAS_HLS_MIME)));
  const [failedHls, setFailedHls] = useState(null);
  const { src, manifest } = getCanvasVideoPlaybackSource({ hlsUrl, previewVideoUrl, originalUrl },
    globalThis.location?.origin, supportsHls, failedHls);
  const controls = active || (clickToPlay && requested);
  const deferred = Boolean(poster || clickToPlay);
  const media = useMediaPlayback(videoRef, src, { deferred });
  const { pause, play, retry } = media;
  const playing = media.status === 'playing';
  const loading = media.status === 'loading';
  const failed = media.status === 'error';
  const centerActionLabel = failed ? '重新加载视频' : loading ? '正在加载，点击取消等待' : '播放视频';
  useCanvasVideoAutoplay(videoRef, containerRef, active, src, play, pause, requestPlayback);
  useEffect(() => {
    const stopPlayback = (event) => {
      if (!shouldPauseCanvasVideo(controls, containerRef.current, event?.target)) return;
      pause();
    };
    document.addEventListener('pointerdown', stopPlayback, true);
    document.addEventListener('canvas-media-preview-open', stopPlayback);
    window.addEventListener('blur', stopPlayback);
    return () => {
      document.removeEventListener('pointerdown', stopPlayback, true);
      document.removeEventListener('canvas-media-preview-open', stopPlayback);
      window.removeEventListener('blur', stopPlayback);
    };
  }, [controls, pause]);
  // 中央按钮沿用真实点击手势发起播放（不受自动播放策略限制），点击继续冒泡让卡片进入激活态。
  const startFromCenterButton = () => {
    if (hasBlockingDialog()) return;
    if (failed) { retry(); return; }
    if (loading) { pause(); return; }
    const video = videoRef.current;
    if (!video) return;
    requestPlayback();
    if (!src) return;
    if (video.getAttribute('src') !== src) { video.src = src; video.load(); }
    video.muted = false;
    void play();
  };
  return <div ref={containerRef} className="canvas-video">
    <video ref={videoRef} className="canvas-node__media nodrag nopan nowheel" src={deferred && !requested ? undefined : src} poster={poster} controls={controls} playsInline preload={deferred ? 'none' : 'metadata'}
      onError={() => { if (manifest) setFailedHls(manifest); }} />
    {poster && media.status === 'idle' && <div style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}><AsyncImagePreview plain decorative src={poster} /></div>}
    <div className="canvas-video__drag-surface" data-controls={controls ? 'true' : undefined} aria-hidden="true" />
    {!playing && <button type="button" className="canvas-video__play nodrag nopan" onClick={startFromCenterButton} aria-label={centerActionLabel} title={centerActionLabel}>
      <VideoCircleBadge size={32}>{loading ? <LoaderCircle size={16} className="animate-spin" /> : failed ? <RotateCw size={16} /> : <Play size={16} fill="currentColor" />}</VideoCircleBadge>
    </button>}
  </div>;
}
