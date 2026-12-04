import { useCallback } from 'react';
import { ChevronRight, Folder } from 'lucide-react';
import { apiListPersonalLibraryNodes } from '../../api/assets';
import ListLoading from '../feedback/ListLoading';
import { Button, TextButton } from '../ui';
import useAssetCursor from './useAssetCursor';

export default function AssetFolderDestination({ trail, onOpen, onBack, disabled, getFolderStatus, emptyHint = '没有子目录，可保存到当前位置。' }) {
  const folderId = trail.at(-1)?.folderId;
  const read = useCallback((page) => apiListPersonalLibraryNodes({ ...page, folderId, limit: 40 }), [folderId]);
  const { items, loading, error, loadMore, nextCursor, retry } = useAssetCursor(read);
  const folders = items.filter(node => node.kind === 'folder');
  const hasMoreFolders = nextCursor && items.length === folders.length;

  return (
    <div className="flex flex-col gap-[10px]">
      <nav aria-label="目标目录" className="flex flex-wrap items-center gap-[6px]">
        <TextButton disabled={disabled || !trail.length} onClick={() => onBack(0)}>我的资产</TextButton>
        {trail.map((folder, index) => (
          <span key={folder.folderId} className="inline-flex min-w-[0px] items-center gap-[6px]">
            <ChevronRight size={14} aria-hidden="true" />
            <TextButton disabled={disabled || index === trail.length - 1} onClick={() => onBack(index + 1)}>{folder.name}</TextButton>
          </span>
        ))}
      </nav>
      <div className="flex max-h-[200px] flex-col gap-[4px] overflow-y-auto rounded-medium border border-stroke-normal p-[8px]">
        {folders.map(folder => {
          const status = getFolderStatus?.(folder);
          return (
            <div key={folder.folderId} className="grid gap-[4px]">
              <Button variant="secondary" icon={<Folder size={16} />} disabled={disabled || status?.canOpen === false}
                className="justify-start" contentClassName="min-w-[0px]" onClick={() => onOpen(folder)}>
                <span className="truncate" title={folder.name}>{folder.name}</span><ChevronRight size={15} aria-hidden="true" />
              </Button>
              {status?.reason && <span className="px-[8px] text-font-size-12 text-text-secondary">{status.reason}</span>}
            </div>
          );
        })}
        {loading && <ListLoading more />}
        {error && <div role="alert" className="flex flex-wrap items-center gap-[8px] text-text-danger">
          {error.message}<TextButton onClick={retry}>重试</TextButton>
        </div>}
        {!loading && !error && !!hasMoreFolders && <TextButton disabled={disabled} onClick={loadMore}>加载更多</TextButton>}
        {!loading && !error && !folders.length && !hasMoreFolders && <p className="px-[8px] py-[6px] text-text-secondary">{emptyHint}</p>}
      </div>
    </div>
  );
}
