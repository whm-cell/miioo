import { useState } from 'react';
import { AudioLines, File, FileImage, Film, TriangleAlert } from 'lucide-react';
import Checkbox from '../Checkbox';
import { TextButton } from '../ui';
import AssetsAudioCard from './AssetsAudioCard';
import { ASSET_MEDIA_TYPE_LABELS, assetCardPreviewUrl, assetSourceLabel, formatAssetTime } from './AssetLibraryUtils';

const MEDIA_ICONS = { image: FileImage, video: Film, audio: AudioLines };

function AssetThumbnail({ src, Icon, onError }) {
  return src ? (
    <img src={src} alt="" loading="lazy" decoding="async" className="h-full w-full object-cover" onError={onError} />
  ) : <Icon size={32} strokeWidth={1.5} aria-hidden="true" />;
}

function ThumbnailRetry({ retrying, onRetry }) {
  return (
    <div className="px-[12px] pt-[6px]">
      <TextButton variant="link" loading={retrying} onClick={onRetry}>重新获取缩略图</TextButton>
    </div>
  );
}

export function AssetCard({ item, preview, resolving, retryingPreview, onRetryPreview, batchMode, selected, disabled, onClick }) {
  const [failed, setFailed] = useState(null);
  const { mediaType, displayName, completedAt, sourceSnapshot, sourceDeleted, available } = item;
  const kind = ASSET_MEDIA_TYPE_LABELS[mediaType] ?? '文件';
  const Icon = MEDIA_ICONS[mediaType] ?? File;
  const unavailable = available === false || preview?.available === false;
  const url = assetCardPreviewUrl(mediaType, preview);
  const thumbnailFailed = Boolean(url && failed === preview);
  const source = assetSourceLabel(sourceSnapshot);

  return (
    <article className="min-w-[0px]">
      <button type="button" aria-pressed={batchMode ? selected : undefined} aria-label={batchMode ? `选择 ${displayName}` : `查看 ${displayName}`}
        disabled={disabled} onClick={onClick}
        className={`w-full overflow-hidden rounded-medium border bg-surface-card text-left transition-colors focus-visible:outline focus-visible:outline-stroke-active disabled:cursor-not-allowed disabled:opacity-[0.6] ${selected ? 'border-stroke-active' : 'border-stroke-normal enabled:hover:border-stroke-accent'}`}>
        <div className="relative grid aspect-[16/10] place-items-center overflow-hidden bg-surface-toolbar text-text-hint">
          {unavailable ? <span className="flex items-center gap-[8px] text-font-size-12"><TriangleAlert size={16} aria-hidden="true" />原件不可用</span>
            : resolving && !preview ? <span className="text-font-size-12">正在准备预览…</span>
              : mediaType === 'audio' ? <AssetsAudioCard durationSeconds={preview?.durationSeconds} />
                : <AssetThumbnail src={thumbnailFailed ? null : url} Icon={Icon} onError={() => setFailed(preview)} />}
          {batchMode && <span aria-hidden="true" className="pointer-events-none absolute left-[12px] top-[12px]">
            <Checkbox checked={selected} disabled={disabled} />
          </span>}
          <span className="absolute right-[12px] top-[12px] rounded-small bg-surface-overlay px-[8px] py-[4px] text-font-size-12 text-text-primary">{kind}</span>
        </div>
        <div className="flex flex-col gap-[6px] px-[12px] py-[12px]">
          <span title={displayName} className="truncate text-font-size-14 font-font-weight-medium text-text-primary">{displayName}</span>
          <span className="truncate text-font-size-12 text-text-secondary">{formatAssetTime(completedAt)}</span>
          {(source || sourceDeleted) && <span title={source} className="truncate text-font-size-12 text-text-secondary">
            {source}{sourceDeleted ? (source ? '（来源已删除）' : '来源已删除') : ''}
          </span>}
        </div>
      </button>
      {thumbnailFailed && !unavailable && !batchMode && <ThumbnailRetry retrying={retryingPreview} onRetry={onRetryPreview} />}
    </article>
  );
}
