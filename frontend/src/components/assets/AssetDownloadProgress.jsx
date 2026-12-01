import { Download } from 'lucide-react';
import { Button, ModalCloseButton } from '../ui';
import { formatAssetBytes } from './AssetLibraryUtils';

export default function AssetDownloadProgress({ state, onDismiss, onSave, onRetry }) {
  if (!state) return null;
  const { title, status, progress, error, name, saving, browserOnly } = state;
  const ratio = progress && (progress.totalBytes
    ? progress.processedBytes / progress.totalBytes
    : progress.processedEntries / progress.totalEntries);
  return (
    <aside aria-label={title} className="fixed bottom-[24px] right-[24px] z-[1000] flex w-[360px] max-w-[calc(100vw-48px)] flex-col gap-[12px] rounded-large border border-stroke-accent bg-surface-modal p-[16px] [box-shadow:0_8px_32px_var(--color-shadow)]">
      <div className="flex items-center justify-between gap-[12px]">
        <span className="flex items-center gap-[8px] text-font-size-16 font-font-weight-medium"><Download size={16} aria-hidden="true" />{title}</span>
        <ModalCloseButton disabled={saving} onClick={onDismiss} />
      </div>
      {status === 'working' && (progress ? (
        <>
          <progress className="h-[5px] w-full overflow-hidden rounded-full bg-input-bg-normal [&::-webkit-progress-bar]:bg-input-bg-normal [&::-webkit-progress-value]:bg-brand-main [&::-moz-progress-bar]:bg-brand-main"
            aria-label="下载进度" value={ratio} max={1} />
          <p className="flex flex-wrap justify-between gap-[8px] text-font-size-12 text-text-secondary">
            <span>{formatAssetBytes(progress.processedBytes)} / {formatAssetBytes(progress.totalBytes)}</span>
            <span>{progress.processedEntries} / {progress.totalEntries} 项</span>
          </p>
          <Button variant="secondary" onClick={onDismiss}>取消下载</Button>
        </>
      ) : <p role="status" className="text-text-secondary">正在获取下载信息…</p>)}
      {error && <p role="alert" className="text-text-danger">{error}</p>}
      {status === 'error' && <Button variant="secondary" onClick={onRetry}>重试下载</Button>}
      {['ready', 'handed-off'].includes(status) && (
        <>
          <p role="status" title={name} className="truncate text-text-secondary">{status === 'handed-off' ? '已交给浏览器保存' : name}</p>
          <Button variant="accent" loading={saving} onClick={onSave}>{browserOnly ? '使用浏览器下载' : status === 'handed-off' ? '再次保存' : '保存到本地'}</Button>
        </>
      )}
      {status === 'saved' && <p role="status" className="truncate text-text-success" title={name}>已保存 {name}</p>}
    </aside>
  );
}
