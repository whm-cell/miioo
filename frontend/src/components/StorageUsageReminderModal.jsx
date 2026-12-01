import { CircleAlert } from 'lucide-react';
import ConfirmDialog from './ConfirmDialog';
import { TextButton } from './ui';
import { formatAssetBytes } from './assets/AssetLibraryUtils';

export default function StorageUsageReminderModal({ usage, error, onRetry, onClose, onManageAssets }) {
  if (!usage) return null;
  const full = usage.status === 'full';
  const title = full ? '存储空间已满' : '存储空间不足';
  return (
    <ConfirmDialog title={title} manageFocus confirmText="管理资产" confirmVariant="accent"
      cancelText="稍后" onConfirm={onManageAssets} onCancel={onClose} zIndex={10000}>
      <p className={`flex items-start gap-[8px] ${full ? 'text-text-danger' : 'text-text-alert'}`}>
        <CircleAlert size={18} className="mt-[3px] shrink-0" aria-hidden="true" />
        {full ? '可用空间已用完。' : `可用空间少于提醒阈值（${formatAssetBytes(usage.warningAvailableBytes)}）。`}
      </p>
      <p>你仍可继续上传、生成和下载。可前往资产中心整理文件。</p>
      {error && <div role="alert" className="flex flex-wrap items-center gap-[8px] text-text-danger">
        {error.message}<TextButton onClick={onRetry}>重新确认</TextButton>
      </div>}
    </ConfirmDialog>
  );
}
