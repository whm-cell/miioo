import { useEffect, useMemo, useRef, useState } from 'react';
import { placeholderImageLabel } from '../../utils/MediaInputFormats.js';
import ImageFormatPlaceholder from '../ImageFormatPlaceholder';
import FilePreviewTooltip from '../FilePreviewTooltip';
import { formatFileSize, isImageFile, isVideoFile, truncateFileName } from './CreationFileUtils';
import { normalizeImageUrl } from '../../utils/imageUrl';

const FONT = "'AlibabaPuHuiTi_2_55_Regular','Alibaba_PuHuiTi_2.0',system-ui,sans-serif";

function normalizeAssetPreviewUrl(value) {
  if (!value || typeof value !== 'string') return null;
  const trimmed = value.trim()
    .replace(/\\\//g, '/')
    .replace(/\\&/g, '&')
    .replace(/\\_/g, '_');
  const urlMatch = trimmed.match(/https?:\/\/[^\s)\]]+/i);
  const url = (urlMatch ? urlMatch[0] : trimmed).replace(/[),]+$/, '');
  if (url.startsWith('asset://')) return null;
  return normalizeImageUrl(url);
}

export default function CreationFileCard({ file, formatIssue, onRemove, disabled = false, onInsert }) {
  const [hovered, setHovered] = useState(false);
  const [previewVisible, setPreviewVisible] = useState(false);
  const [cardRect, setCardRect] = useState(null);
  const [failedAssetPreviewUrls, setFailedAssetPreviewUrls] = useState(() => new Set());
  const hoverTimerRef = useRef(null);
  const cardRef = useRef(null);
  const mediaType = file.mediaType ?? file.assetType ?? file.type?.split('/')[0];
  const isImage = mediaType ? mediaType === 'image' : isImageFile(file);
  const isVideo = mediaType ? mediaType === 'video' : isVideoFile(file);
  const available = file.available !== false && !file.previewUnavailable;
  const generatedImageUrl = useMemo(() => {
    if (!isImage || file?.isAsset || file?.previewUrl || !(file instanceof File)) return null;
    return URL.createObjectURL(file);
  }, [file, isImage]);
  const generatedVideoUrl = useMemo(() => {
    if (!isVideo || file?.isAsset || file?._objectUrl || !(file instanceof File)) return null;
    return URL.createObjectURL(file);
  }, [file, isVideo]);
  const placeholder = isImage && placeholderImageLabel(file);
  const imagePreviewUrl = isImage && available && !placeholder
    ? (file?.isAsset
      ? [file.thumbnailUrl, file.previewUrl, file.originalUrl, file.url, file.sourceUrl, file.source_url, file.fileUrl, file.file_url]
        .map(normalizeAssetPreviewUrl)
        .filter(Boolean)
        .find((url) => !failedAssetPreviewUrls.has(url)) || null
      : file?.previewUrl || generatedImageUrl)
    : null;
  // 卡片封面可以使用缩略图，但悬浮预览应优先使用资产的原图地址，避免被缩略图固有尺寸限制。
  const imageHoverPreviewUrl = isImage && file?.isAsset
    ? [file.originalUrl, file.fileUrl, file.file_url, file.sourceUrl, file.source_url, file.url, file.previewUrl]
      .map(normalizeAssetPreviewUrl)
      .filter(Boolean)
      .find(Boolean) || imagePreviewUrl
    : imagePreviewUrl;
  const localVideoUrl = isVideo && available && !file.isAsset && (file._objectUrl || generatedVideoUrl || (file.file instanceof Blob && file.originalUrl));
  const videoSrc = isVideo && available && (localVideoUrl || file.originalUrl || file.videoUrl || file.video_url || file.fileUrl || file.file_url);
  const videoPosterUrl = isVideo && available
    ? [file.posterUrl, file.poster_url, file.thumbnailUrl, file.thumbnail_url, file.coverUrl, file.cover_url, file.firstFrameUrl, file.first_frame_url]
      .map(normalizeAssetPreviewUrl)
      .find(url => url && !failedAssetPreviewUrls.has(url))
    : null;

  useEffect(() => () => {
    if (generatedImageUrl) URL.revokeObjectURL(generatedImageUrl);
    if (generatedVideoUrl) URL.revokeObjectURL(generatedVideoUrl);
  }, [generatedImageUrl, generatedVideoUrl]);

  const displayPreviewUrl = placeholder && !failedAssetPreviewUrls.has(file.thumbnailUrl)
    ? file.thumbnailUrl : imagePreviewUrl || videoPosterUrl;

  const removeButton = (
    <button type="button" onClick={(event) => { event.stopPropagation(); onRemove(); }} style={{ position: 'absolute', display: 'flex', alignItems: 'center', justifyContent: 'center', top: '-5px', right: '-5px', width: '16px', height: '16px', borderRadius: '9999px', background: '#505151', border: 'none', cursor: 'pointer', padding: 0, zIndex: 1 }}>
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M5 5L11 11M11 5L5 11" stroke="#FFFFFF" strokeWidth="1.5" strokeLinecap="round" /></svg>
    </button>
  );

  if (isImage || isVideo) {
    return <>
      <div ref={cardRef} title={formatIssue} className={formatIssue ? 'ring-2 ring-input-border-wrong' : undefined} style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: '2px', borderRadius: '8px', width: '100px', height: '100px', justifyContent: 'space-between', flexShrink: 0, position: 'relative', background: '#1D1E1E', border: '1px solid #FFFFFF14', overflow: 'hidden', opacity: disabled ? 0.45 : 1, cursor: disabled ? 'default' : 'pointer' }} onMouseEnter={() => { if (!disabled) { setHovered(true); hoverTimerRef.current = setTimeout(() => { if (cardRef.current) setCardRect(cardRef.current.getBoundingClientRect()); setPreviewVisible(true); }, 500); } }} onMouseLeave={() => { setHovered(false); clearTimeout(hoverTimerRef.current); setPreviewVisible(false); }} onClick={() => { if (!disabled) onInsert?.(); }}>
        <div style={{ flex: 1, borderRadius: '7px', alignSelf: 'stretch', overflow: 'hidden', background: displayPreviewUrl ? '#1D1E1E' : '#FFFFFF14', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          {placeholder && !displayPreviewUrl && <ImageFormatPlaceholder label={placeholder} />}
          {isImage && displayPreviewUrl && (
            <img
              src={displayPreviewUrl}
              alt={file?.name || '图片素材'}
              onError={() => {
                if (!file?.isAsset) return;
                setFailedAssetPreviewUrls((current) => new Set([...current, displayPreviewUrl]));
              }}
              style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
            />
          )}
          {isVideo && displayPreviewUrl && (
            <img
              src={displayPreviewUrl}
              alt={file?.name || '视频素材封面'}
              onError={() => {
                if (!file?.isAsset) return;
                setFailedAssetPreviewUrls((current) => new Set([...current, displayPreviewUrl]));
              }}
              style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
            />
          )}
          {isVideo && !displayPreviewUrl && localVideoUrl && (
            <video src={localVideoUrl} muted playsInline preload="metadata"
              style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }} />
          )}
          {isVideo && !displayPreviewUrl && !localVideoUrl && <svg width="24" height="24" viewBox="0 0 24 24" fill="none" style={{ flexShrink: 0, opacity: 0.35 }}><path d="M5 4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2H5Zm10.7 7.316a1 1 0 0 1 0 1.368l-4.7 4.8a1 1 0 0 1-1.7-.684V7.2a1 1 0 0 1 1.7-.684l4.7 4.8Z" fill="currentColor" /></svg>}
        </div>
        {hovered && !disabled && (
          <button type="button" onClick={(event) => { event.stopPropagation(); onRemove(); }} style={{ position: 'absolute', display: 'flex', alignItems: 'center', justifyContent: 'center', top: '4px', right: '4px', width: '16px', height: '16px', borderRadius: '9999px', background: '#505151', border: 'none', cursor: 'pointer', padding: 0, zIndex: 1 }}>
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M5 5L11 11M11 5L5 11" stroke="#FFFFFF" strokeWidth="1.5" strokeLinecap="round" /></svg>
          </button>
        )}
      </div>
      {previewVisible && available && (displayPreviewUrl || videoSrc || file.previewVideoUrl) && (
        <FilePreviewTooltip isVideo={isVideo} previewUrl={isImage && !placeholder ? imageHoverPreviewUrl : displayPreviewUrl}
          previewVideoUrl={file.previewVideoUrl} videoSrc={videoSrc} cardRect={cardRect} />
      )}
    </>;
  }

  return <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: '2px', paddingLeft: '8px', paddingRight: '8px', paddingTop: '6px', paddingBottom: '6px', borderRadius: '8px', width: '100px', height: '100px', justifyContent: 'space-between', flexShrink: 0, position: 'relative', background: '#1D1E1E', border: `1px solid ${hovered ? '#FFFFFF33' : '#FFFFFF14'}`, transition: 'border-color 0.15s', opacity: disabled ? 0.45 : 1 }} onMouseEnter={() => !disabled && setHovered(true)} onMouseLeave={() => setHovered(false)}>
    <div style={{ fontFamily: FONT, fontSize: '14px', lineHeight: '150%', alignSelf: 'stretch', flex: 1, overflow: 'hidden', color: '#FFFFFF' }}>{truncateFileName(file.name)}</div>
    <div style={{ fontFamily: FONT, fontSize: '12px', lineHeight: '150%', alignSelf: 'stretch', color: '#FFFFFF66' }}>{file.isAsset ? '资产库' : formatFileSize(file.size)}</div>
    {hovered && !disabled && removeButton}
  </div>;
}
