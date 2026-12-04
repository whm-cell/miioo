import { useCallback, useEffect, useRef, useState } from 'react';
import { apiCreatePersonalLibraryFolder } from '../../api/AssetLibrary.js';
import ConfirmDialog from '../ConfirmDialog';
import ListLoading from '../feedback/ListLoading';
import { TextButton, TextField } from '../ui';
import AssetFolderDestination from './AssetFolderDestination';
import { AssetActionError, CanvasImportDialog } from './AssetHistoryActions';
import { formatAssetPath, RECYCLE_RETENTION_DAYS } from './AssetLibraryUtils';
import AssetMaterialImport from './AssetMaterialImport';
import { submitPersonalLibraryChange } from './PersonalLibraryActions.js';
import { LIBRARY_ROOT, libraryDestinationStatus, libraryNodeKey, readLibrarySelectionHeight } from './PersonalLibraryBrowse.js';
import useAssetAction from './useAssetAction';
import useAssetCursor from './useAssetCursor';

const TITLES = { create: '新建文件夹', rename: '重命名', move: '移动到', copy: '复制到', delete: '移入回收站' };

function TargetDialog({ kind, rows, path, state, blocked, onClose }) {
  const [trail, setTrail] = useState(() => path.slice(1));
  const key = JSON.stringify(rows.map(row => [libraryNodeKey(row), row.revision]));
  const read = useCallback(async ({ signal }) => ({
    items: [await readLibrarySelectionHeight(rows, { signal })], nextCursor: null,
  }), [rows]);
  const hasFolders = rows.some(row => row.kind === 'folder');
  const size = useAssetCursor(read, { active: hasFolders, queryKey: key });
  const target = trail.at(-1) ?? LIBRARY_ROOT;
  const statusFor = pathToFolder => libraryDestinationStatus(kind, rows, pathToFolder, size.items[0] ?? 0);
  const status = statusFor([LIBRARY_ROOT, ...trail]);
  const checking = hasFolders && size.loading;
  const heightError = hasFolders && size.error;

  return (
    <ConfirmDialog title={TITLES[kind]} manageFocus busy={state.busy} confirmVariant="accent"
      confirmDisabled={blocked || checking || Boolean(heightError || status.reason)}
      confirmText={kind === 'copy' ? '复制到此处' : '移动到此处'} onCancel={onClose}
      onConfirm={() => void state.submit({ targetFolderId: target.folderId })}>
      <p>将 {rows.length} 项素材放入「{formatAssetPath([LIBRARY_ROOT, ...trail])}」。</p>
      {checking && <ListLoading more />}
      {heightError && (
        <div role="alert" className="flex flex-wrap gap-[8px] text-text-danger">
          {heightError.message}<TextButton onClick={size.retry}>重试核对选中目录</TextButton>
        </div>
      )}
      <AssetFolderDestination key={target.folderId ?? 'root'} trail={trail}
        disabled={state.busy || state.uncertain || blocked || checking || Boolean(heightError)}
        getFolderStatus={folder => statusFor([LIBRARY_ROOT, ...trail, folder])}
        onOpen={folder => setTrail(current => [...current, folder])} onBack={length => setTrail(current => current.slice(0, length))}
        emptyHint="没有子目录。" />
      {status.reason && <p role="status">{status.reason}</p>}
      <ActionFeedback state={state} rows={rows} />
    </ConfirmDialog>
  );
}

function ActionFeedback({ state, rows, create = false }) {
  return (
    <>
      <AssetActionError error={state.error} uncertain={!create && state.uncertain} />
      {create && state.uncertain && <p>关闭后将刷新目录，请核对新文件夹是否已创建。</p>}
      {state.error?.latestError && <p role="alert" className="text-text-danger">{state.error.latestError.message}</p>}
      {state.error?.latestRows && rows.length > 0 && (
        <p>当前名称 · {rows.map(row => row.name).join('、')}</p>
      )}
    </>
  );
}

function VersionedDialog({ kind, rows: initialRows, path, onClose, onSuccess, onRefresh }) {
  const [rows, setRows] = useState(initialRows);
  const [name, setName] = useState(kind === 'rename' ? rows[0].name : '');
  const [mustReselect, setMustReselect] = useState(false);
  const lifetime = useRef(null);
  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    return () => controller.abort();
  }, []);

  const execute = async payload => {
    const signal = lifetime.current.signal;
    if (kind === 'create') return apiCreatePersonalLibraryFolder({ parentId: path.at(-1).folderId, name: payload.name, signal });
    try {
      return await submitPersonalLibraryChange(kind, rows, { ...payload, signal });
    } catch (error) {
      if (!signal.aborted && error.code === 'REVISION_CONFLICT') {
        onRefresh();
        if (error.latestRows) setRows(error.latestRows);
        if (!error.latestRows || error.latestRows.length !== rows.length) setMustReselect(true);
      }
      throw error;
    }
  };
  const state = useAssetAction(execute, (result, payload) => {
    if (!lifetime.current.signal.aborted) onSuccess(result, payload);
  });
  const close = () => {
    if (kind === 'create' && state.uncertain) onRefresh();
    onClose();
  };

  if (kind === 'copy' || kind === 'move') {
    return <TargetDialog kind={kind} rows={rows} path={path} state={state} blocked={mustReselect} onClose={close} />;
  }
  if (kind === 'delete') {
    return (
      <ConfirmDialog title={TITLES[kind]} manageFocus busy={state.busy} onCancel={close}
        confirmText="移入回收站" confirmDisabled={mustReselect} onConfirm={() => void state.submit({})}>
        <p>所选 {rows.length} 项及其中的文件将移入回收站并保留 {RECYCLE_RETENTION_DAYS} 天。</p>
        <ActionFeedback state={state} rows={rows} />
      </ConfirmDialog>
    );
  }
  const normalized = name.trim();
  const invalidName = !normalized || !normalized.isWellFormed() || /[\p{Cc}/\\]/u.test(normalized);
  const blocked = mustReselect || (kind === 'create' && state.uncertain);
  const save = () => {
    if (!invalidName && !blocked && !state.busy) void state.submit({ name: normalized });
  };
  return (
    <ConfirmDialog title={TITLES[kind]} manageFocus busy={state.busy} confirmVariant="accent"
      onCancel={close} confirmText={kind === 'create' ? '创建' : '保存'}
      confirmDisabled={invalidName || blocked} onConfirm={save}>
      <TextField aria-label={kind === 'create' ? '文件夹名称' : '新名称'} label={kind === 'create' ? '文件夹名称' : '新名称'}
        value={name} disabled={state.busy || state.uncertain || blocked} maxLength={255} hideCounter
        placeholder="输入名称" error={Boolean(normalized && invalidName)} errorMsg="名称不能包含控制字符或路径分隔符"
        onChange={event => setName(event.target.value)}
        onKeyDown={event => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) save(); }} />
      <ActionFeedback state={state} rows={rows} create={kind === 'create'} />
    </ConfirmDialog>
  );
}

export default function PersonalLibraryActionDialog({ kind, rows, path, onClose, onSuccess, onRefresh }) {
  if (kind === 'canvas') {
    return <CanvasImportDialog items={rows.map(({ libraryItemId }) => ({ type: 'libraryItem', libraryItemId }))} onClose={onClose} onSuccess={onSuccess} />;
  }
  if (kind === 'material') {
    return <AssetMaterialImport item={{ ...rows[0], displayName: rows[0].name }} onClose={onClose} onSuccess={onSuccess} />;
  }
  return <VersionedDialog kind={kind} rows={rows} path={path} onClose={onClose} onSuccess={onSuccess} onRefresh={onRefresh} />;
}
