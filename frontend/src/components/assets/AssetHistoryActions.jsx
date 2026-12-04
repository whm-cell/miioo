import { useState } from 'react';
import { apiDeleteAssetHistory, apiImportNewCanvasProject, apiSavePersonalLibraryItems } from '../../api/assets';
import ConfirmDialog from '../ConfirmDialog';
import { TextField } from '../ui';
import AssetFolderDestination from './AssetFolderDestination';
import AssetMaterialImport from './AssetMaterialImport';
import { formatAssetPath, RECYCLE_RETENTION_DAYS } from './AssetLibraryUtils';
import useAssetAction from './useAssetAction';

export function AssetActionError({ error, uncertain }) {
  if (!error) return null;
  return (
    <div role="alert" className="text-text-danger">
      <p>{error.message}</p>
      {uncertain && <p>结果尚待确认，重试将核对原操作。</p>}
    </div>
  );
}

function SaveHistoryDialog({ rows, onClose, onSuccess }) {
  const [trail, setTrail] = useState([]);
  const folderId = trail.at(-1)?.folderId ?? null;
  const { busy, error, uncertain, submit } = useAssetAction(apiSavePersonalLibraryItems, onSuccess);
  const save = () => void submit({
    targetFolderId: folderId,
    sources: rows.map(({ historyId }) => ({ kind: 'generation_history', historyId })),
  });

  return (
    <ConfirmDialog title="保存到我的资产" manageFocus busy={busy} confirmVariant="accent"
      confirmText={error ? '重试保存' : '保存'} onConfirm={save} onCancel={onClose}>
      <p>将 {rows.length} 项保存到「{formatAssetPath(trail)}」。</p>
      <AssetFolderDestination key={folderId ?? 'root'} trail={trail} disabled={busy || uncertain}
        onOpen={folder => setTrail(current => [...current, folder])} onBack={length => setTrail(current => current.slice(0, length))} />
      <AssetActionError error={error} uncertain={uncertain} />
    </ConfirmDialog>
  );
}

export function CanvasImportDialog({ items, onClose, onSuccess }) {
  const [name, setName] = useState('');
  const { busy, error, uncertain, submit } = useAssetAction(apiImportNewCanvasProject, onSuccess);
  const normalized = name.trim();
  const create = () => void submit({
    projectName: normalized,
    items,
  });

  return (
    <ConfirmDialog title="添加到新画布" manageFocus busy={busy} confirmDisabled={!normalized}
      confirmVariant="accent" confirmText={error ? '重试创建' : '创建画布项目'} onConfirm={create} onCancel={onClose}>
      <p>将在新项目的「画布1」中为 {items.length} 项素材各创建一个节点。</p>
      <TextField label="项目名称" aria-label="项目名称" maxLength={128} value={name}
        disabled={busy || uncertain} placeholder="输入画布项目名称" onChange={event => setName(event.target.value)} />
      <AssetActionError error={error} uncertain={uncertain} />
    </ConfirmDialog>
  );
}

function DeleteHistoryDialog({ rows, onClose, onSuccess }) {
  const { busy, error, uncertain, submit } = useAssetAction(apiDeleteAssetHistory, onSuccess);
  return (
    <ConfirmDialog title={`删除 ${rows.length} 条生成历史`} manageFocus busy={busy}
      confirmText={error ? '重试删除' : '移入回收站'} onCancel={onClose}
      onConfirm={() => void submit({ historyIds: rows.map(({ historyId }) => historyId) })}>
      <p>所选生成历史将移入回收站，保留 {RECYCLE_RETENTION_DAYS} 天。</p>
      <p>删除仅移除记录。角色定稿、分镜已选素材、画布节点和已保存到我的资产的副本不受影响。</p>
      <AssetActionError error={error} uncertain={uncertain} />
    </ConfirmDialog>
  );
}

export default function AssetHistoryActions({ kind, rows, onClose, onSuccess }) {
  if (kind === 'save') return <SaveHistoryDialog rows={rows} onClose={onClose} onSuccess={onSuccess} />;
  if (kind === 'canvas') return <CanvasImportDialog items={rows.map(({ historyId }) => ({ type: 'history', historyId }))} onClose={onClose} onSuccess={onSuccess} />;
  if (kind === 'delete') return <DeleteHistoryDialog rows={rows} onClose={onClose} onSuccess={onSuccess} />;
  return <AssetMaterialImport item={rows[0]} onClose={onClose} onSuccess={onSuccess} />;
}
