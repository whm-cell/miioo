import { HardDrive } from 'lucide-react';
import { TextButton } from '../ui';
import { formatAssetBytes } from './AssetLibraryUtils';

export default function AssetStorageUsage({ usage, error, onRetry }) {
  if (error) return <div role="alert" className="flex items-center gap-[8px] text-font-size-12 text-text-danger">
    <span>{error.message}</span><TextButton variant="link" onClick={onRetry}>重试</TextButton>
  </div>;
  if (!usage) return <p role="status" className="text-font-size-12 text-text-secondary">正在读取存储用量…</p>;

  const percent = Math.min(Math.max(usage.usageRatio, 0), 1);
  const label = `${formatAssetBytes(usage.usedBytes)} / ${formatAssetBytes(usage.quotaBytes)}`;
  const barColor = usage.status === 'full' ? 'bg-status-wrong' : usage.status === 'warning' ? 'bg-status-warning' : 'bg-brand-main';
  return (
    <div className="flex w-[210px] max-w-full shrink-0 flex-col gap-[6px] py-[4px] text-font-size-12 text-text-secondary">
      <p className="flex items-center justify-between gap-[8px]">
        <span className="flex items-center gap-[6px]"><HardDrive size={14} aria-hidden="true" />存储用量</span>
        <span title={`可用 ${formatAssetBytes(usage.availableBytes)}`}>{label}</span>
      </p>
      <div role="meter" aria-label="存储用量" aria-valuetext={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(percent * 100)}
        className="h-[4px] overflow-hidden rounded-full bg-input-bg-normal">
        <div className={`h-full rounded-full ${barColor}`} style={{ width: `${percent * 100}%` }} />
      </div>
    </div>
  );
}
