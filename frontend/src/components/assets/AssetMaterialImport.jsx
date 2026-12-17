import { useCallback, useId, useState } from 'react';
import { apiListMaterialGroups, apiUploadLiveMaterialAsset } from '../../api/liveMaterials';
import ConfirmDialog from '../ConfirmDialog';
import ListLoading from '../feedback/ListLoading';
import { Radio, TextButton } from '../ui';
import useAssetCursor from './useAssetCursor';
import useAssetAction from './useAssetAction';

export default function AssetMaterialImport({ item, onClose, onSuccess }) {
  const [groupId, setGroupId] = useState('');
  const groupName = useId();
  const list = useCallback(async ({ signal }) => ({
    items: (await apiListMaterialGroups({ signal })).filter(group =>
      group.state === 'ready' && (group.type === 'aigc' || group.authStatus === 'verified')),
    nextCursor: null,
  }), []);
  const { items: groups, loading, error: readError, retry } = useAssetCursor(list);
  const doImport = async ({ groupId: selectedGroupId }) => {
    const name = Array.from(item.displayName.replace(/\p{Cc}/gu, '')).slice(0, 100).join('').trim();
    try {
      return await apiUploadLiveMaterialAsset(selectedGroupId, undefined, { sourceAssetId: item.assetId, name: name || undefined });
    } catch (error) {
      if (['failed', 'unknown'].includes(error.operationState)) return {
        state: error.operationState, errorCode: error.code, errorMessage: error.operationState === 'failed' ? error.message : null,
      };
      throw error;
    }
  };
  const { busy, error, uncertain, submit } = useAssetAction(doImport, onSuccess);

  return (
    <ConfirmDialog title="导入到认证素材库" manageFocus busy={busy} confirmVariant="accent"
      confirmDisabled={!groupId || loading} confirmText={error ? '重试导入' : '导入'}
      onCancel={onClose} onConfirm={() => void submit({ groupId })}>
      <p>选择「{item.displayName}」要导入的素材组。</p>
      {loading && <ListLoading more />}
      {readError && <div role="alert" className="flex items-center gap-[8px] text-text-danger">
        {readError.message}<TextButton onClick={retry}>重试读取</TextButton>
      </div>}
      {!loading && !readError && !groups.length && <p>暂无可用素材组，请在 Seedance 认证素材库创建或认证素材组。</p>}
      {groups.length > 0 && <div role="radiogroup" aria-label="素材组" className="max-h-[200px] overflow-y-auto">
        {groups.map(group => (
          <label key={group.groupId} className="flex cursor-pointer items-center gap-[10px] rounded-medium p-[8px] hover:bg-select-item-bg-hover">
            <Radio name={groupName} value={group.groupId} checked={groupId === group.groupId}
              disabled={busy || uncertain} onChange={() => setGroupId(group.groupId)} aria-label={group.name} />
            <span className="min-w-[0px] flex-1 truncate text-text-primary" title={group.name}>{group.name}</span>
            <span className="text-font-size-12 text-text-secondary">{group.type === 'real' ? '真人' : '虚拟'}</span>
          </label>
        ))}
      </div>}
      {error && <p role="alert" className="truncate text-text-danger" title={error.message}>{error.message}</p>}
    </ConfirmDialog>
  );
}
