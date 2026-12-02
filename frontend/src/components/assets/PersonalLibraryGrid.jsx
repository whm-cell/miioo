import { useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Copy, Download, Ellipsis, FolderInput, Pencil, ShieldCheck, Trash2, PanelsTopLeft } from 'lucide-react';
import { DropdownMenu, IconButton } from '../ui';
import { AssetCard } from './AssetsCards';
import { formatAssetPath } from './AssetLibraryUtils';
import { libraryMaterialBlockReason } from './PersonalLibraryActions.js';
import { libraryNodeKey } from './PersonalLibraryBrowse.js';

function LibraryCardActions({ node, downloadable, canUseMedia, materialBlock, onAction, onDownload }) {
  const [position, setPosition] = useState(null);
  const trigger = useRef(null);
  const isFolder = node.kind === 'folder';
  const close = () => setPosition(null);
  const open = event => {
    const rect = event.currentTarget.getBoundingClientRect();
    const left = Math.max(8, rect.right - 240);
    const fromBottom = rect.bottom + 260 > window.innerHeight;
    setPosition(position ? null : {
      position: 'fixed', left, right: 'auto', top: fromBottom ? 'auto' : rect.bottom + 4,
      bottom: fromBottom ? window.innerHeight - rect.top + 4 : 'auto', zIndex: 1200,
    });
  };
  useLayoutEffect(() => {
    if (!position) return;
    const closeOnScroll = () => setPosition(null);
    const first = document.querySelector('[data-library-card-menu] [role="menuitem"]:not(:disabled)');
    first?.focus({ preventScroll: true });
    window.addEventListener('scroll', closeOnScroll, true);
    window.addEventListener('resize', closeOnScroll);
    return () => {
      window.removeEventListener('scroll', closeOnScroll, true);
      window.removeEventListener('resize', closeOnScroll);
    };
  }, [position]);

  const items = [
    { label: '重命名', icon: <Pencil size={16} />, onClick: () => onAction('rename', [node]) },
    { label: '移动', icon: <FolderInput size={16} />, onClick: () => onAction('move', [node]) },
    { label: '复制', icon: <Copy size={16} />, onClick: () => onAction('copy', [node]) },
    { label: materialBlock ? `认证导入 · ${materialBlock}` : '导入到认证素材库', icon: <ShieldCheck size={16} />, disabled: Boolean(materialBlock), onClick: () => onAction('material', [node]) },
    { label: isFolder ? '添加到新画布（仅文件）' : '添加到新画布', icon: <PanelsTopLeft size={16} />, disabled: !canUseMedia, onClick: () => onAction('canvas', [node]) },
    { label: isFolder ? '下载目录 ZIP' : '下载原文件', icon: <Download size={16} />, disabled: !downloadable, onClick: () => onDownload(node) },
    { label: '移入回收站', icon: <Trash2 size={16} />, danger: true, onClick: () => onAction('delete', [node]) },
  ];

  return (
    <div className={`absolute right-[10px] top-[10px] flex gap-[4px] rounded-medium bg-surface-overlay p-[2px] group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100 ${position ? '' : 'opacity-0'}`}>
      <IconButton aria-label={`下载 ${node.name}`} variant="secondary" icon={<Download size={16} />}
        disabled={!downloadable} onClick={() => onDownload(node)} />
      <IconButton ref={trigger} aria-label={`${node.name} 的更多操作`} aria-haspopup="menu" aria-expanded={Boolean(position)}
        variant="secondary" icon={<Ellipsis size={16} />} onClick={open}
        onMouseDown={event => { if (position) event.stopPropagation(); }} />
      {position && createPortal(
        <div data-library-card-menu onKeyDown={event => {
          if (event.key === 'Escape') trigger.current?.focus();
        }}>
          <DropdownMenu width="240px" style={position} items={items} onClose={close} />
        </div>, document.body,
      )}
    </div>
  );
}

export default function PersonalLibraryGrid({
  items, previewState, highlightedId, search, selection, downloading,
  onOpen, onAction, onDownload,
}) {
  const { previews, loading, retryingAssetId, refreshAsset } = previewState;
  const highlightedNode = useRef(null);
  useLayoutEffect(() => {
    const node = highlightedNode.current;
    if (highlightedId && node) {
      node.scrollIntoView({ block: 'nearest' });
      node.focus({ preventScroll: true });
    }
  }, [highlightedId]);

  return (
    <div className="grid grid-cols-[repeat(auto-fill,minmax(min(220px,100%),1fr))] items-start gap-[12px]">
      {items.map(node => {
        const isFolder = node.kind === 'folder';
        const preview = previews.get(node.assetId);
        const key = libraryNodeKey(node);
        const isHighlighted = !isFolder && node.libraryItemId === highlightedId;
        const available = preview?.available !== false;
        const isSelected = selection.selected.has(key);
        return (
          <div key={key} data-library-item-id={node.libraryItemId} className="group relative min-w-[0px]">
            <AssetCard item={{ ...node, displayName: node.name, mediaType: isFolder ? 'folder' : node.mediaType }}
              showCompletedTime={false} imageFallbackUrl={preview?.originalUrl} description={search ? formatAssetPath(node.path) : undefined}
              actionLabel={selection.batchMode ? undefined : search ? '打开所在文件夹并定位' : isFolder ? '打开文件夹' : '查看'}
              preview={preview} resolving={!isFolder && loading} batchMode={selection.batchMode} selected={isSelected}
              disabled={selection.batchMode && !isSelected && selection.atLimit}
              retryingPreview={retryingAssetId === node.assetId} onRetryPreview={isFolder ? undefined : () => refreshAsset(node.assetId)}
              highlighted={isHighlighted} cardRef={isHighlighted ? highlightedNode : undefined}
              onClick={() => selection.batchMode ? selection.toggleSelect(key) : onOpen(node)} />
            {!selection.batchMode && (
              <LibraryCardActions node={node} downloadable={available && !downloading}
                canUseMedia={available && ['image', 'video', 'audio'].includes(node.mediaType)}
                materialBlock={libraryMaterialBlockReason(node, available)}
                onAction={onAction} onDownload={onDownload} />
            )}
          </div>
        );
      })}
    </div>
  );
}
