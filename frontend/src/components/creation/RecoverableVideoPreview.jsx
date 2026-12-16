import { useEffect, useRef, useState } from 'react';
import { useMediaPlayback } from '../../hooks/useMediaPlayback';
import AsyncImagePreview from '../AsyncImagePreview';
import MediaLoadStatus from '../feedback/MediaLoadStatus';

function VideoPreviewSession({ src, poster, hovered, objectFit = 'cover', timeoutMs, showRetry = true }) {
  const ref = useRef(null);
  const [loadedPoster, setLoadedPoster] = useState(null);
  const [loadedFrame, setLoadedFrame] = useState(null);
  const posterReady = Boolean(poster && loadedPoster === poster);
  const frameReady = loadedFrame === src;
  const media = useMediaPlayback(ref, src, { timeoutMs });
  const { play, pause } = media;
  const hoverRecoveryAttempted = useRef(false);
  useEffect(() => {
    if (hovered) void play({ automatic: true, hover: true });
    else { pause(); if (ref.current) ref.current.currentTime = 0; }
  }, [hovered, play, pause, src]);
  useEffect(() => {
    if (!hovered || media.status === 'error') hoverRecoveryAttempted.current = false;
    if (!hovered || !media.requiresClick || media.status !== 'ready' || hoverRecoveryAttempted.current) return;
    hoverRecoveryAttempted.current = true;
    void play({ automatic: true, hover: true });
  }, [hovered, media.status, media.requiresClick, play]);
  const showVideo = frameReady && (!posterReady || (hovered && media.status !== 'error'));
  return <>
    {poster && <img src={poster} alt="" onLoad={() => setLoadedPoster(poster)} onError={() => setLoadedPoster(null)}
      style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit, opacity: posterReady && !showVideo ? 1 : 0, pointerEvents: 'none' }} />}
    <video ref={ref} src={src} poster={poster || undefined} muted loop playsInline preload="metadata" onLoadedData={() => setLoadedFrame(src)} style={{ width: '100%', height: '100%', objectFit, display: 'block', position: 'relative', opacity: showVideo ? 1 : 0 }} />
    {!posterReady && !(frameReady && media.status === 'error') && <MediaLoadStatus showLoading={!frameReady} showRetry={showRetry} visual {...media} requiresClick={false} onPause={media.pause} onRetry={media.retry} onPlay={() => media.play()} />}
  </>;
}

export default function RecoverableVideoPreview(props) {
  if (props.poster && (!props.hovered || !props.src)) {
    return <AsyncImagePreview visual plain src={props.poster} imageStyle={{ objectFit: props.objectFit ?? 'cover' }}
      timeoutMs={props.timeoutMs} showRetry={props.showRetry} />;
  }
  return <VideoPreviewSession {...props} />;
}
