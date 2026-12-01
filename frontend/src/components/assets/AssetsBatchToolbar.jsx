import { ListChecks } from 'lucide-react';
import { Button } from '../ui';

export default function AssetsBatchToolbar({
  batchMode, selectedCount, onEnterBatch, onSelectAll, onCancel, allSelected, disabled, selectAllDisabled, actions = [],
}) {
  if (!batchMode) {
    return <Button variant="secondary" icon={<ListChecks size={16} />} disabled={disabled} onClick={onEnterBatch}>批量操作</Button>;
  }

  return (
    <div className="flex flex-wrap items-center justify-end gap-[8px]">
      <span role="status" className="text-font-size-12 text-text-secondary">已选 {selectedCount} 项</span>
      {selectAllDisabled ? (
        <span className="text-font-size-12 text-text-secondary">已加载超过 200 项，请逐项选择。</span>
      ) : <Button variant="secondary" disabled={disabled} onClick={onSelectAll}>{allSelected ? '取消全选' : '全选已加载'}</Button>}
      {actions.map(({ id, label, onClick, disabled: blocked, danger }) => (
        <Button key={id} variant={danger ? 'danger' : 'secondary'}
          disabled={disabled || blocked || selectedCount === 0} onClick={onClick}>{label}</Button>
      ))}
      <Button variant="secondary" onClick={onCancel}>结束多选</Button>
    </div>
  );
}
