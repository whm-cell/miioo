/**
 * @file StoryboardMediaDetailModal.jsx
 * @structure-index
 * 展示工具 L40，缩略图 L90，入口和选择 L103，历史与重签 L119，播放 L126，详情 L167，编辑弹窗 L187。
 * 2026-12-17  图像、视频优先展示候选快照。旧候选按需查询公开历史，原生视频校验输出后补读参数。
 */
import useCandidateGenerationDetail from '../../hooks/useCandidateGenerationDetail';
import useCandidatePreviewSource from '../../hooks/useCandidatePreviewSource';
import useStoryboardMediaEdit from '../../hooks/useStoryboardMediaEdit';
import { VideoEditSubmissionContext } from '../video-edit/VideoEditSubmissionContext';
import CandidateMediaPreview from './CandidateMediaPreview';
import { SubjectMentionContent } from './SubjectMentionText';
import { showDramaPrompt, writeDramaPrompt } from '../../utils/DramaSubjectMentions';
import MediaVideoPlayerBar from '../ui/MediaVideoPlayerBar';
import AsyncImagePreview from '../AsyncImagePreview';
import { useMediaPlayback } from '../../hooks/useMediaPlayback';
import MediaLoadStatus from '../feedback/MediaLoadStatus';
import { useEffect, useMemo, useRef, useState } from 'react';
import { VideoEditContext } from '../video-edit/VideoEditContext';
import VideoUpscaleModal from '../video-edit/VideoUpscaleModal';
import VideoSubtitleModal from '../video-edit/VideoSubtitleModal';
import VideoTrimModal from '../video-edit/VideoTrimModal';
import VideoFrameModal from '../video-edit/VideoFrameModal';
import LocalImageEditor from '../image-edit/LocalImageEditor';
import { ImageEditContext } from '../image-edit/ImageEditContext';
import useLocalImageEdits from '../../hooks/useLocalImageEdits';
import { downloadLocalImage } from '../../stores/LocalImageEdits';
import { createPortal } from 'react-dom';
import StoryboardMediaDetailPanel from './StoryboardMediaDetailPanel';
import { useModalSize } from '../../utils/useModalSize';
import { normalizeImageUrl } from '../../utils/imageUrl';
import { mergeStoryboardMediaItems } from './StoryboardMediaItems';
import { storyboardMediaType } from '../../utils/storyboardMediaDedup';

// 2026-12-04：随视口计算尺寸，右侧面板和控件保持实际像素尺寸。

const FONT = "'AlibabaPuHuiTi_2_55_Regular','Alibaba PuHuiTi 2.0',system-ui,sans-serif";
const FONT_MEDIUM = "'AlibabaPuHuiTi_2_65_Medium','Alibaba PuHuiTi 2.0',system-ui,sans-serif";

function isVideoMedia(media) {
  return storyboardMediaType(media) === 'video';
}

function mediaPreviewUrl(media) {
  if (isVideoMedia(media)) {
    return normalizeImageUrl(
      media?.poster_url
        || media?.posterUrl
        || media?.thumbnail_url
        || media?.thumbnailUrl
        || media?.video_thumbnail_url
        || media?.videoThumbnailUrl
        || media?.first_frame_url
        || media?.firstFrameUrl
        || '',
    );
  }
  return normalizeImageUrl(
    media?.thumbnail_url
      || media?.thumbnailUrl
      || media?.preview_url
      || media?.previewUrl
      || media?.large_url
      || media?.largeUrl
      || media?.url
      || '',
  );
}

function mediaImageUrl(media) {
  return normalizeImageUrl(media?.large_url || media?.preview_url || media?.url || '');
}

function formatDate(value) {
  if (!value) return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleString('zh-CN', { hour12: false });
}

function CloseButton({ onClick }) {
  return (
    <button type="button" aria-label="关闭" onClick={onClick} style={{ width: '28px', height: '28px', display: 'flex', alignItems: 'center', justifyContent: 'center', border: 0, borderRadius: '6px', padding: 0, background: 'transparent', cursor: 'pointer' }}>
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path d="M12 4L4 12M4 4L12 12" stroke="#FFFFFF99" strokeWidth="1.5" strokeLinecap="round" />
      </svg>
    </button>
  );
}

function CandidateThumbnail({ projectId, media, active, onClick }) {
  const video = isVideoMedia(media);
  const thumb = mediaPreviewUrl(media);
  const Thumbnail = 'div';
  return (
    <Thumbnail role="button" tabIndex={0} onKeyDown={event => { if (event.target === event.currentTarget && ['Enter', ' '].includes(event.key)) { event.preventDefault(); onClick(); } }} onClick={onClick} aria-label={`查看${video ? '视频' : '图片'}`} style={{ width: '100px', height: '76px', position: 'relative', flexShrink: 0, overflow: 'hidden', padding: 0, borderRadius: '6px', border: `1px solid ${active ? '#2DC3E1' : '#FFFFFF1F'}`, background: '#1D1E1E', cursor: 'pointer', boxShadow: active ? '0 0 0 1px #2DC3E166' : 'none' }}>
      <CandidateMediaPreview projectId={projectId} media={{ ...media, media_preview_url: thumb, url: video ? media.url || media.preview_video_url || media.previewVideoUrl : mediaImageUrl(media) }} />
      <span style={{ position: 'absolute', top: '4px', right: '4px', padding: '1px 4px', borderRadius: '2px', background: '#00000099', color: '#FFFFFFCC', font: `10px/14px ${FONT}` }}>{video ? '视频' : '图片'}</span>
      {media?.is_finalized && <span style={{ position: 'absolute', top: '4px', left: '4px', padding: '1px 4px', borderRadius: '2px', background: '#2DC3E1', color: '#090909', font: `10px/14px ${FONT}` }}>定稿</span>}
    </Thumbnail>
  );
}

export default function StoryboardMediaDetailModal({ projectId, subjectsById, shot, candidates = [], media, onClose, onDownload, onDelete, onSaveToAsset, onFrameSaved, onEditSaved, onFinalizeChange, visualMedia = true }) {
  const edits = useLocalImageEdits(`storyboard:${projectId || shot?.project_id}:${shot?.id}`);
  const [editMode, setEditMode] = useState(null);
  const { width: modalW, height: modalH, scale: modalScale } = useModalSize(1200, 800, false);
  const items = useMemo(() => {
    return mergeStoryboardMediaItems(candidates.length ? candidates : media ? [media] : [], edits.images);
  }, [candidates, media, edits.images]);
  const initial = media?.id || media?.url;
  const [activeKey, setActiveKey] = useState(initial);
  const [upscaleOpen, setUpscaleOpen] = useState(false);
  const [subtitleOpen, setSubtitleOpen] = useState(false);
  const [trimOpen, setTrimOpen] = useState(false);
  const [frameOpen, setFrameOpen] = useState(false);
  const videoRef = useRef(null);
  const selectedMedia = items.find((item) => (item.id || item.url) === activeKey) || items[0] || media;
  const mediaEdit = useStoryboardMediaEdit({ projectId, shotId: shot?.id, candidate: selectedMedia, onResult: onEditSaved });
  const detail = useCandidateGenerationDetail(projectId, shot?.id, selectedMedia);
  const preview = useCandidatePreviewSource(projectId, detail);
  const activeMedia = preview.media;
  const video = isVideoMedia(activeMedia);
  const activePoster = mediaPreviewUrl(activeMedia);
  const videoEditing = trimOpen || frameOpen || subtitleOpen || upscaleOpen;

  const playback = useMediaPlayback(videoRef, visualMedia && video && !videoEditing ? normalizeImageUrl(activeMedia?.url || activeMedia?.preview_video_url || activeMedia?.previewVideoUrl) : null, { autoPlay: true });
  const retryPlayback = playback.retry;
  useEffect(() => {
    // 重签仍返回相同 URL 时也必须重载已失败的原生视频元素。
    if (video && preview.version > 0) retryPlayback();
  }, [video, preview.version, retryPlayback]);

  if (!activeMedia) return null;

  const activeUrl = activeMedia?.url || activeMedia?.file_url || activeMedia?.fileUrl;
  if (editMode && !video) return <LocalImageEditor mode={editMode} card={{ ...activeMedia, imageUrl: activeUrl, originalUrl: activeUrl }} onSave={mediaEdit.imageSave} onClose={() => setEditMode(null)} onComplete={() => { setEditMode(null); onClose?.(); }} />;
  const prompt = activeMedia.displayPrompt ?? (activeMedia.localEdit ? activeMedia.prompt : '') ?? '';

  return createPortal(
    <VideoEditSubmissionContext.Provider value={mediaEdit.videoHost}>
    <div style={{ position: 'fixed', inset: 0, zIndex: 1200, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(0,0,0,0.60)', backdropFilter: 'blur(12px)' }} onMouseDown={(event) => { if (event.target === event.currentTarget) onClose?.(); }}>
      <div style={{ width: `${modalW}px`, height: `${modalH}px`, transform: `scale(${modalScale})`, transformOrigin: 'center center', display: 'flex', flexDirection: 'column', overflow: 'hidden', borderRadius: '16px', background: '#161616', border: '1px solid #FFFFFF14', boxShadow: '-10px 24px 64px #00000099' }} onMouseDown={(event) => event.stopPropagation()}>
        <header style={{ height: '60px', flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '0 24px', background: '#161616' }}>
          <span style={{ color: '#FFFFFF', font: `500 16px/20px ${FONT_MEDIUM}` }}>查看详情</span>
          <CloseButton onClick={onClose} />
        </header>
        <div style={{ flex: 1, minHeight: 0, display: 'flex' }}>
          <div style={{ flex: 1, minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column', background: '#0D0D0D' }}>
            <div style={{ flex: 1, minHeight: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '20px', background: '#0A0A0A', position: 'relative' }}>
              {video && videoEditing ? null : video ? <video ref={videoRef} onError={preview.retry} key={normalizeImageUrl(activeMedia.url || activeMedia.preview_video_url || activeMedia.previewVideoUrl)} src={normalizeImageUrl(activeMedia.url || activeMedia.preview_video_url || activeMedia.previewVideoUrl)} poster={activePoster || undefined} autoPlay={!visualMedia} playsInline style={{ width: '100%', height: '100%', minWidth: 0, minHeight: 0, objectFit: 'contain' }} /> : visualMedia ? <AsyncImagePreview key={preview.version} onLoadError={preview.retry} visual plain src={mediaImageUrl(activeMedia)} imageStyle={{ objectFit: 'contain' }} /> : <img src={mediaImageUrl(activeMedia)} alt="" style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' }} />}
              {visualMedia && video && !videoEditing && <MediaLoadStatus visual loadingVariant="spinner" {...playback} onPause={playback.pause} onRetry={() => { preview.retry(); playback.retry(); }} onPlay={() => playback.play()} />}
            </div>
            {video && !videoEditing && <MediaVideoPlayerBar displayScale={modalScale} videoRef={videoRef} src={normalizeImageUrl(activeMedia.url || activeMedia.preview_video_url || activeMedia.previewVideoUrl)} onToggle={visualMedia ? () => { if (videoRef.current?.paused) void playback.play(); else playback.pause(); } : undefined} />}
            <div style={{ flexShrink: 0, minHeight: '108px', padding: '16px', display: 'flex', gap: '12px', overflowX: 'auto', borderTop: '1px solid #FFFFFF0F', background: '#161616' }}>
              {items.map((item) => <CandidateThumbnail projectId={projectId} visualMedia={visualMedia} key={item.id || item.url} media={item} active={(item.id || item.url) === (activeMedia.id || activeMedia.url)} onClick={() => setActiveKey(item.id || item.url)} />)}
            </div>
          </div>
          <VideoEditContext.Provider value={video ? (mode) => {
            if (visualMedia) playback.pause();
            else videoRef.current?.pause();
            if (mode === '去字幕') setSubtitleOpen(true);
            else if (mode === '剪辑') setTrimOpen(true);
            else if (mode === '选帧') setFrameOpen(true);
            else if (mode === '智能超清') setUpscaleOpen(true);
          } : null}>
          <ImageEditContext.Provider value={video ? null : setEditMode}>
          <StoryboardMediaDetailPanel
            key={activeMedia.id || activeMedia.url}
            video={video}
            media={activeMedia}
            onFinalizeChange={onFinalizeChange}
            onSaveToAsset={onSaveToAsset}
            prompt={showDramaPrompt(prompt, subjectsById)}
            promptContent={<SubjectMentionContent
              value={writeDramaPrompt(prompt, [...new Map([...(subjectsById?.values() || [])].map(subject => [subject.id, subject])).values()])}
              subjectsById={subjectsById}
            />}
            completedAt={formatDate(activeMedia.generation?.completedAt)}
            onDownload={(item) => item.localEdit ? downloadLocalImage(item) : onDownload?.(item)}
            onDelete={(item) => item.localEdit ? edits.remove(item.id) : onDelete?.(item)}
          />
          </ImageEditContext.Provider>
          </VideoEditContext.Provider>
        </div>
      </div>
    </div>
    {video && trimOpen && <VideoTrimModal
      key={activeMedia.id || activeMedia.url}
      videoUrl={normalizeImageUrl(activeMedia.url || activeMedia.preview_video_url || activeMedia.previewVideoUrl)}
      posterUrl={activePoster}
      sourceAsset={activeMedia}
      onClose={() => setTrimOpen(false)}
      onCloseDetail={onClose}
    />}
    {video && frameOpen && <VideoFrameModal serverExport
      key={activeMedia.id || activeMedia.url}
      videoUrl={normalizeImageUrl(activeMedia.preview_video_url || activeMedia.previewVideoUrl || activeMedia.url)}
      originalVideoUrl={normalizeImageUrl(activeMedia.download_url || activeMedia.downloadUrl || activeMedia.original_url || activeMedia.originalUrl || activeMedia.video_url || activeMedia.videoUrl || activeMedia.url)}
      sourceAsset={activeMedia}
      onClose={() => setFrameOpen(false)}
      onSaved={result => result.candidateId ? true : onFrameSaved?.(result)}
      persistToCreation={!onFrameSaved}
    />}
    {video && subtitleOpen && <VideoSubtitleModal
      key={activeMedia.id || activeMedia.url}
      videoUrl={normalizeImageUrl(activeMedia.url || activeMedia.preview_video_url || activeMedia.previewVideoUrl)}
      posterUrl={activePoster}
      sourceAsset={activeMedia}
      onClose={() => setSubtitleOpen(false)}
    />}
    {video && upscaleOpen && <VideoUpscaleModal
      key={activeMedia.id || activeMedia.url}
      videoUrl={normalizeImageUrl(activeMedia.url || activeMedia.preview_video_url || activeMedia.previewVideoUrl)}
      posterUrl={activePoster}
      sourceAsset={activeMedia}
      onClose={() => setUpscaleOpen(false)}
    />}
    </VideoEditSubmissionContext.Provider>,
    document.body,
  );
}
