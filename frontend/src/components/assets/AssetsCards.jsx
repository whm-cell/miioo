import { useState } from 'react';
import { AudioLines, File, FileImage, Film, Folder, TriangleAlert } from 'lucide-react';
import { placeholderImageLabel } from '../../utils/MediaInputFormats.js';
import ImageFormatPlaceholder from '../ImageFormatPlaceholder';
import Checkbox from '../Checkbox';
import { TextButton } from '../ui';
import AssetsAudioCard from './AssetsAudioCard';
import { ASSET_MEDIA_TYPE_LABELS, assetCardPreviewUrl, assetSourceLabel, formatAssetTime } from './AssetLibraryUtils';

const MEDIA_ICONS = { image: FileImage, video: Film, audio: AudioLines, folder: Folder };

function AssetThumbnail({ src, videoSrc, Icon, onError, placeholder }) {
  if (!src && placeholder) return <ImageFormatPlaceholder label={placeholder} />;
  if (src) {
    return <img src={src} alt="" loading="lazy" decoding="async" className="h-full w-full object-cover" onError={onError} />;
  }
  if (videoSrc) {
    return <video src={videoSrc} muted playsInline preload="metadata" aria-hidden="true" className="h-full w-full object-cover" onError={onError} />;
  }
  return <Icon size={32} strokeWidth={1.5} aria-hidden="true" />;
}

function ThumbnailRetry({ retrying, onRetry, error }) {
  return (
    <div className="px-[12px] pt-[6px]">
      <TextButton variant="link" loading={retrying} onClick={onRetry}>重新获取缩略图</TextButton>
      {error && <p role="alert" className="text-font-size-12 text-text-danger">{error.message}</p>}
    </div>
  );
}

export function AssetCard({
  item, preview: sourcePreview, resolving, retryingPreview, onRetryPreview, batchMode, selected, disabled, onClick,
  showCompletedTime = true, description, disabledReason, actionLabel, imageFallbackUrl, highlighted, cardRef,
  allowBatchPreviewRetry, previewRetryError,
}) {
  const [failed, setFailed] = useState(null);
  const { mediaType, displayName, completedAt, sourceSnapshot, sourceDeleted, available } = item;
  const kind = mediaType === 'folder' ? '文件夹' : ASSET_MEDIA_TYPE_LABELS[mediaType] ?? '文件';
  const Icon = MEDIA_ICONS[mediaType] ?? File;
  const preview = sourcePreview && !sourcePreview.contentType && item.contentType
    ? { ...sourcePreview, contentType: item.contentType } : sourcePreview;
  const unavailable = available === false || preview?.available === false;
  const placeholder = mediaType === 'image' && placeholderImageLabel(item, preview);
  const url = assetCardPreviewUrl(mediaType, preview) ?? (mediaType === 'image' && !placeholder ? imageFallbackUrl : null);
  const videoUrl = !url && mediaType === 'video' ? preview?.localVideoUrl : null;
  const thumbnailFailed = Boolean((url || videoUrl) && failed === sourcePreview);
  const source = assetSourceLabel(sourceSnapshot);

  return (
    <article className="min-w-[0px]">
      <button ref={cardRef} type="button" aria-pressed={batchMode ? selected : undefined}
        aria-label={`${actionLabel ?? (batchMode ? '选择' : '查看')} ${displayName}${disabledReason ? `，${disabledReason}` : ''}`}
        disabled={disabled} onClick={onClick}
        className={`w-full overflow-hidden rounded-medium border bg-surface-card text-left transition-colors focus-visible:outline focus-visible:outline-stroke-active disabled:cursor-not-allowed disabled:opacity-[0.6] ${selected || highlighted ? 'border-stroke-active' : 'border-stroke-normal enabled:hover:border-stroke-accent'} ${highlighted ? 'outline outline-stroke-active' : ''}`}>
        <div className="relative grid aspect-[16/10] place-items-center overflow-hidden bg-surface-toolbar text-text-hint">
          {unavailable ? <span className="flex items-center gap-[8px] text-font-size-12"><TriangleAlert size={16} aria-hidden="true" />原件不可用</span>
            : resolving && !preview ? <span className="text-font-size-12">正在准备预览…</span>
              : mediaType === 'audio' ? <AssetsAudioCard durationSeconds={preview?.durationSeconds} />
                : <AssetThumbnail placeholder={placeholder} src={thumbnailFailed ? null : url} videoSrc={thumbnailFailed ? null : videoUrl} Icon={Icon} onError={() => setFailed(sourcePreview)} />}
          {batchMode && <span aria-hidden="true" className="pointer-events-none absolute left-[12px] top-[12px]">
            <Checkbox checked={selected} disabled={disabled} />
          </span>}
          <span className="absolute right-[12px] top-[12px] rounded-small bg-surface-overlay px-[8px] py-[4px] text-font-size-12 text-text-primary">{kind}</span>
        </div>
        <div className="flex flex-col gap-[6px] px-[12px] py-[12px]">
          <span title={displayName} className="truncate text-font-size-14 font-font-weight-medium text-text-primary">{displayName}</span>
          {showCompletedTime && <span className="truncate text-font-size-12 text-text-secondary">{formatAssetTime(completedAt)}</span>}
          {description && <span title={description} className="truncate text-font-size-12 text-text-secondary">{description}</span>}
          {(source || sourceDeleted) && <span title={source} className="truncate text-font-size-12 text-text-secondary">
            {source}{sourceDeleted ? (source ? '（来源已删除）' : '来源已删除') : ''}
          </span>}
          {disabledReason && <span title={disabledReason} className="max-w-full truncate text-font-size-12 text-text-secondary">{disabledReason}</span>}
        </div>
      </button>
      {thumbnailFailed && !placeholder && !unavailable && (!batchMode || allowBatchPreviewRetry) && onRetryPreview && (
        <ThumbnailRetry retrying={retryingPreview} onRetry={onRetryPreview} error={previewRetryError} />
      )}
    </article>
  );
}
