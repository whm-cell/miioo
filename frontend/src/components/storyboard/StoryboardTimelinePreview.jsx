import { useEffect, useRef, useState } from 'react';
import DotsLoading from '../DotsLoading';
import { normalizeImageUrl } from '../../utils/imageUrl';
import { storyboardPreviewSources } from './StoryboardMediaSources.js';
import StoryboardVideoViewport from './StoryboardVideoViewport';
import { createTimelineMediaLoad } from '../../utils/TimelineMediaLoad';

/** 时间轴专用预览：保留成功封面，持续自动恢复；不影响其他媒体卡片。 */
export default function StoryboardTimelinePreview({ media, hovered }) {
  const { video, cover, original, previewVideo } = storyboardPreviewSources(media);
  const id = media.assetId || media.asset_id || media.id;
  const session = <TimelinePreviewSession key={id}
    cover={normalizeImageUrl(cover)}
    fallback={video ? null : normalizeImageUrl(original)}
    videoSrc={video ? normalizeImageUrl(previewVideo || (cover ? null : original)) : null}
    hovered={hovered && Boolean(previewVideo)} />;
  return video && !cover ? <StoryboardVideoViewport key={id}>{session}</StoryboardVideoViewport> : session;
}

function TimelinePreviewSession({ cover, fallback, videoSrc, hovered }) {
  const mountVideo = Boolean(videoSrc && (!cover || hovered));
  const image = useRef(null);
  const video = useRef(null);
  const session = useRef(null);
  const [state, setState] = useState({ coverReady: false, frameReady: false, playing: false });
  useEffect(() => {
    const current = createTimelineMediaLoad({ image: image.current, video: video.current, covers: [cover, fallback], videoSrc, onChange: setState });
    session.current = current;
    current.start();
    return () => { current.dispose(); session.current = null; };
  }, [cover, fallback, videoSrc, mountVideo]);
  useEffect(() => { session.current?.setHovered(hovered); }, [hovered, cover, fallback, videoSrc, mountVideo]);
  const showVideo = mountVideo && state.frameReady && (!state.coverReady || (hovered && state.playing));
  const style = { position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'contain', pointerEvents: 'none' };
  return <>
    <img ref={image} alt="" style={{ ...style, opacity: state.coverReady && !showVideo ? 1 : 0 }} />
    {mountVideo && <video ref={video} muted loop playsInline preload="metadata" style={{ ...style, opacity: showVideo ? 1 : 0 }} />}
    {!state.coverReady && !state.frameReady && <div role="status" aria-label="媒体加载中" style={{ ...style, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
      <DotsLoading size={5} color="var(--color-brand-main)" gap={4} />
    </div>}
  </>;
}
