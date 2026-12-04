import { useMemo, useState } from 'react';
import { File, Folder, History, RotateCcw, Trash2 } from 'lucide-react';
import { apiEmptyRecycleBin, apiListRecycleBin, apiPurgeRecycleBatches, apiRestoreRecycleBatches } from '../../api/assets';
import { useAssetSelection } from '../../hooks/useAssetSelection';
import { showGlobalToast } from '../../stores/toastStore';
import Checkbox from '../Checkbox';
import ConfirmDialog from '../ConfirmDialog';
import { Button, IconButton } from '../ui';
import { AssetActionError } from './AssetHistoryActions';
import AssetsBatchToolbar from './AssetsBatchToolbar';
import { EmptyAssetState } from './AssetsEmptyState';
import AssetsScrollableContent from './AssetsScrollableContent';
import { ASSET_SELECTION_LIMIT, assetSourceLabel, formatAssetPath, formatAssetTime, RECYCLE_RETENTION_DAYS, restoredAssetMessage } from './AssetLibraryUtils';
import useAssetAction from './useAssetAction';
import useAssetCursor from './useAssetCursor';

const ROW_TYPES = {
  history: { Icon: History, label: '生成历史' },
  folder: { Icon: Folder, label: '我的资产 · 文件夹' },
  library_item: { Icon: File, label: '我的资产 · 文件' },
};

const ACTIONS = {
  restore: { execute: apiRestoreRecycleBatches, title: '恢复所选条目', confirm: '恢复' },
  purge: { execute: apiPurgeRecycleBatches, title: '彻底删除所选条目', confirm: '彻底删除' },
  empty: { execute: apiEmptyRecycleBin, title: '清空回收站', confirm: '清空回收站' },
};

function RecycleActionDialog({ action, onClose, onSuccess }) {
  const { execute, title, confirm } = ACTIONS[action.kind];
  const { busy, error, uncertain, submit } = useAssetAction(execute, onSuccess);
  const empty = action.kind === 'empty';
  const restore = action.kind === 'restore';

  return (
    <ConfirmDialog title={title} manageFocus busy={busy} confirmVariant={restore ? 'accent' : 'danger'}
      confirmText={error ? '重试' : confirm} onCancel={onClose}
      onConfirm={() => void submit(empty ? {} : { batchIds: action.batchIds })}>
      {restore ? <p>将恢复 {action.batchIds.length} 个条目。原位置不可用时，会恢复到我的资产根目录。</p> : (
        <>
          <p className="font-font-weight-medium text-text-danger">{empty
            ? '清空后，回收站中的所有条目都无法恢复。'
            : `彻底删除后，所选的 ${action.batchIds.length} 个条目无法恢复。`}</p>
          <p>已被角色、分镜、画布等位置使用的内容不受影响。</p>
        </>
      )}
      <AssetActionError error={error} uncertain={uncertain} />
    </ConfirmDialog>
  );
}

function RecycleRow({ item, batchMode, selected, disabled, onSelect, onAction }) {
  const { Icon, label } = ROW_TYPES[item.kind] ?? ROW_TYPES.library_item;
  const path = item.kind === 'history' ? assetSourceLabel(item.snapshot?.source) : formatAssetPath(item.snapshot?.path);
  return (
    <li className={`flex flex-wrap items-center gap-x-[16px] gap-y-[10px] rounded-medium border bg-surface-card p-[12px] ${selected ? 'border-stroke-active' : 'border-stroke-normal'}`}>
      {batchMode && <Checkbox checked={selected} disabled={disabled} aria-label={`选择 ${item.name}`} onChange={onSelect} />}
      <span className="grid size-[36px] shrink-0 place-items-center rounded-medium bg-input-bg-normal text-text-secondary"><Icon size={18} aria-hidden="true" /></span>
      <div className="flex min-w-[116px] flex-1 flex-col gap-[4px]">
        <span title={item.name} className="truncate font-font-weight-medium">{item.name}</span>
        <span title={path} className="truncate text-font-size-12 text-text-secondary">{label}{path ? ` · ${path}` : ''}</span>
      </div>
      <p className="w-[148px] text-font-size-12 text-text-secondary">删除于 {formatAssetTime(item.deletedAt)}</p>
      <p className={`min-w-[94px] text-font-size-12 ${item.remainingDays > 0 ? 'text-text-secondary' : 'text-text-alert'}`}>剩余 {item.remainingDays} 天</p>
      {!batchMode && <div className="ml-auto flex items-center gap-[8px]">
        <IconButton variant="secondary" icon={<RotateCcw size={16} />} aria-label={`恢复 ${item.name}`} title={item.remainingDays > 0 ? '恢复' : '此条目已到期'}
          disabled={item.remainingDays <= 0} onClick={() => onAction('restore', [item.recycleBatchId])} />
        <IconButton variant="danger" icon={<Trash2 size={16} />} aria-label={`彻底删除 ${item.name}`} title="彻底删除"
          onClick={() => onAction('purge', [item.recycleBatchId])} />
      </div>}
    </li>
  );
}

export default function AssetRecycleBinPanel({ active, revision, onRecycleChange, onRefreshStorage }) {
  const page = useAssetCursor(apiListRecycleBin, { active, revision });
  const [action, setAction] = useState(null);
  const [restored, setRestored] = useState(null);
  const { items } = page;
  const loadedIds = useMemo(() => items.map(item => item.recycleBatchId), [items]);
  const selection = useAssetSelection(ASSET_SELECTION_LIMIT, loadedIds);
  const selected = items.filter(item => selection.selected.has(item.recycleBatchId));
  const ids = selected.map(item => item.recycleBatchId);
  const atLimit = ids.length >= ASSET_SELECTION_LIMIT;
  const openAction = (kind, batchIds = ids) => setAction({ kind, batchIds });
  const actions = [
    { id: 'restore', label: '批量恢复', disabled: selected.some(item => item.remainingDays <= 0), onClick: () => openAction('restore') },
    { id: 'purge', label: '彻底删除', danger: true, onClick: () => openAction('purge') },
  ];

  const onSuccess = (result) => {
    if (action.kind === 'restore') {
      setRestored(result.items);
      showGlobalToast(`已恢复 ${result.items.length} 项`, 'success');
    } else {
      showGlobalToast(`已彻底删除 ${result.purgedBatchCount} 项`, 'success');
    }
    setAction(null);
    selection.exitBatch();
    onRecycleChange();
    onRefreshStorage();
  };

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-[12px] px-[24px] pt-[16px]">
        <p className="text-font-size-14 text-text-secondary">回收站保留 {RECYCLE_RETENTION_DAYS} 天，到期后将自动清理。{atLimit && ' 单次最多选择 200 项。'}</p>
        <div className="flex flex-wrap items-center gap-[8px]">
          <AssetsBatchToolbar batchMode={selection.batchMode} selectedCount={ids.length} disabled={!items.length}
            onEnterBatch={selection.enterBatch} onCancel={selection.exitBatch} actions={actions}
            allSelected={selection.allSelected} selectAllDisabled={selection.selectAllDisabled}
            onSelectAll={selection.selectAll} />
          <Button variant="danger" disabled={!items.length} icon={<Trash2 size={16} />} onClick={() => openAction('empty')}>清空回收站</Button>
        </div>
      </div>
      <AssetsScrollableContent items={items} loading={page.loading} error={page.error} nextCursor={page.nextCursor}
        onMore={page.loadMore} onRetry={page.retry} emptyState={<EmptyAssetState mediaType="recycle" title="回收站为空" description="删除的生成历史和个人资产会显示在这里。" />}>
        <ul className="flex flex-col gap-[8px]" aria-label="已删除的条目">
          {items.map(item => (
            <RecycleRow key={item.recycleBatchId} item={item} batchMode={selection.batchMode}
              selected={selection.selected.has(item.recycleBatchId)} disabled={atLimit && !selection.selected.has(item.recycleBatchId)}
              onSelect={() => selection.toggleSelect(item.recycleBatchId)} onAction={openAction} />
          ))}
        </ul>
      </AssetsScrollableContent>
      {active && action && <RecycleActionDialog action={action} onClose={() => setAction(null)} onSuccess={onSuccess} />}
      {active && restored && <ConfirmDialog title={`已恢复 ${restored.length} 项`} manageFocus showCancel={false} confirmVariant="primary"
        confirmText="完成" onConfirm={() => setRestored(null)} onCancel={() => setRestored(null)}>
        <ul className="grid list-disc gap-[8px] pl-[18px]">
          {restored.map(item => <li key={item.recycleBatchId} className="break-words">{restoredAssetMessage(item)}</li>)}
        </ul>
      </ConfirmDialog>}
    </>
  );
}
