import { useMemo, useRef, useState } from 'react';
import { FolderPlus, Upload } from 'lucide-react';
import { useAssetSelection } from '../../hooks/useAssetSelection';
import { showGlobalToast } from '../../stores/toastStore';
import ConfirmDialog from '../ConfirmDialog';
import { Button, TextButton } from '../ui';
import AssetHistoryDetail from './AssetHistoryDetail';
import { ASSET_SELECTION_LIMIT, formatAssetPath, materialImportReceipt } from './AssetLibraryUtils';
import AssetsBatchToolbar from './AssetsBatchToolbar';
import { EmptyAssetState } from './AssetsEmptyState';
import AssetsScrollableContent from './AssetsScrollableContent';
import PersonalLibraryActionDialog from './PersonalLibraryActionDialog';
import { libraryCopyReceipt, libraryMaterialBlockReason, personalLibraryDownloadSource } from './PersonalLibraryActions.js';
import { LIBRARY_ROOT, canCreateLibraryFolder, libraryNodeKey } from './PersonalLibraryBrowse.js';
import PersonalLibraryGrid from './PersonalLibraryGrid';
import { LibraryBreadcrumbs, LibrarySearchField } from './PersonalLibraryNavigation';
import { recordLibraryUpload } from './PersonalLibraryUpload.js';
import PersonalLibraryUploadQueue from './PersonalLibraryUploadQueue';
import useAssetPreviews from './useAssetPreviews';
import useLocalUploadedPreviews, { filterRemotePreviewAssetIds, useMergedUploadedPreviews } from './useLocalUploadedPreviews';
import { usePersonalLibraryBrowse, usePersonalLibraryLocation } from './usePersonalLibraryBrowse';
import usePersonalLibraryUpload from './usePersonalLibraryUpload';
import useUploadedVideoPosters from './useUploadedVideoPosters';

const MEDIA_TYPES = ['image', 'video', 'audio'];

function LibraryReceipt({ receipt, onClose, onOpenSeedance }) {
  return (
    <ConfirmDialog title={receipt.title} manageFocus confirmVariant="primary" confirmText="完成" showCancel={false}
      onCancel={onClose} onConfirm={onClose}>
      {receipt.items && <ul className="grid list-disc gap-[6px] pl-[18px]">
        {receipt.items.map(item => <li key={item.id} className="break-words">{item.name}</li>)}
      </ul>}
      {receipt.message && <p role={receipt.accepted === false ? 'alert' : undefined}>{receipt.message}</p>}
      {receipt.errorCode && <p>状态码 {receipt.errorCode}</p>}
      {receipt.kind === 'material' && <TextButton onClick={onOpenSeedance}>前往认证素材库</TextButton>}
    </ConfirmDialog>
  );
}

export default function PersonalLibraryPanel({ active, revision, onLibraryChange, onRefreshStorage, onDownload, downloading, onOpenSeedance }) {
  const location = usePersonalLibraryLocation();
  const [action, setAction] = useState(null);
  const [detail, setDetail] = useState(null);
  const [receipt, setReceipt] = useState(null);
  const [uploadRevisions, setUploadRevisions] = useState(new Map());
  const [videoPosterDeadlines, setVideoPosterDeadlines] = useState(new Map());
  const fileInput = useRef(null);
  const uploadTarget = useRef(null);
  const localPreviews = useLocalUploadedPreviews();
  const uploads = usePersonalLibraryUpload((item, targetFolderId, file) => {
    if (file) {
      localPreviews.register(item.assetId, file, {
        mediaType: item.mediaType,
        contentType: item.contentType,
        size: item.size,
      });
    }
    setUploadRevisions(current => recordLibraryUpload(current, targetFolderId));
    if (item.mediaType === 'video') {
      const deadline = Date.now() + 120_000;
      setVideoPosterDeadlines(current => new Map(current).set(item.libraryItemId, deadline));
    }
    onRefreshStorage();
    showGlobalToast(`已上传「${item.name}」`, 'success');
  });
  const page = usePersonalLibraryBrowse(location, { active, revision: revision + (uploadRevisions.get(location.folderId) ?? 0) });
  const path = page.context?.breadcrumbs ?? location.breadcrumbs;
  const depth = page.context?.displayDepth ?? path.at(-1).displayDepth;
  const atMaxDepth = !canCreateLibraryFolder(depth);
  const remoteIds = useMemo(
    () => filterRemotePreviewAssetIds(page.items, localPreviews.entries),
    [page.items, localPreviews.entries],
  );
  const remotePreviews = useAssetPreviews(remoteIds, active);
  const mergedPreviews = useMergedUploadedPreviews(remotePreviews.previews, localPreviews.entries);
  const previewState = {
    ...remotePreviews,
    previews: mergedPreviews,
    refreshAsset: id => {
      const localEntry = localPreviews.entries.get(id);
      const remoteEntry = remotePreviews.previews.get(id);
      if (localEntry && !(localEntry.mediaType === 'video' && remoteEntry?.posterUrl)) {
        localPreviews.evict(id);
      }
      remotePreviews.refreshAsset(id);
    },
  };
  useUploadedVideoPosters(active, page.items, videoPosterDeadlines, previewState);
  const loaded = useMemo(() => page.items.map(libraryNodeKey), [page.items]);
  const selection = useAssetSelection(ASSET_SELECTION_LIMIT, loaded);
  const selected = page.items.filter(row => selection.selected.has(libraryNodeKey(row)));
  const available = node => node.kind === 'folder' || previewState.previews.get(node.assetId)?.available !== false;
  const canAddCanvas = node => node.kind === 'item' && MEDIA_TYPES.includes(node.mediaType) && available(node);
  const batchCanvasDisabled = selected.some(node => !canAddCanvas(node));

  const onOpenPath = nextPath => {
    selection.exitBatch();
    location.openPath(nextPath);
  };
  const selectFiles = () => {
    uploadTarget.current = { folderId: location.folderId, path: formatAssetPath(path) };
    fileInput.current?.click();
  };
  const onFiles = event => {
    const target = uploadTarget.current;
    if (target) uploads.enqueue(Array.from(event.target.files), target.folderId, target.path);
    event.target.value = '';
  };
  const apply = (kind, rows = selected) => setAction({ kind, rows, path });
  const downloadZip = (rows, archiveName = 'Mio 我的资产.zip') => onDownload({ items: rows.map(personalLibraryDownloadSource), archiveName });
  const download = node => {
    if (node.kind === 'folder') downloadZip([node], `${node.name}.zip`);
    else onDownload({ source: personalLibraryDownloadSource(node) });
    setDetail(null);
  };
  const open = node => {
    if (node.kind === 'folder') onOpenPath([...path, node]);
    else if (location.q) {
      selection.exitBatch();
      location.locate(node);
    } else setDetail(node);
  };
  const onSuccess = (result, payload) => {
    const { kind } = action;
    setAction(null);
    setDetail(null);
    if (kind === 'canvas') {
      setReceipt({ kind, title: '画布项目已创建', message: `素材已添加到项目「${payload.projectName}」的「画布1」。` });
      showGlobalToast(`已创建画布项目「${payload.projectName}」`, 'success');
    } else if (kind === 'material') {
      const material = materialImportReceipt(result);
      setReceipt({ kind, title: '认证素材库导入结果', ...material });
      showGlobalToast(material.message, material.accepted ? 'success' : 'warning');
    } else {
      selection.exitBatch();
      onLibraryChange();
      if (kind === 'copy') {
        setReceipt({ kind, title: '复制完成', items: libraryCopyReceipt(result, payload.targetFolderId) });
      } else {
        const messages = { create: `已创建「${result.name}」`, rename: `已重命名为「${result.name}」`, move: '已移动所选条目', delete: '已将所选条目移入回收站' };
        showGlobalToast(messages[kind], 'success');
      }
    }
    onRefreshStorage();
  };

  const batchActions = [
    { id: 'move', label: '移动', onClick: () => apply('move') },
    { id: 'copy', label: '复制', onClick: () => apply('copy') },
    { id: 'canvas', label: '添加到新画布', onClick: () => apply('canvas'), disabled: batchCanvasDisabled },
    { id: 'zip', label: '下载 ZIP', onClick: () => downloadZip(selected), disabled: downloading || selected.some(node => !available(node)) },
    { id: 'delete', label: '删除', onClick: () => apply('delete'), danger: true },
  ];
  const hasLocatedItem = location.locateId && page.items.some(node => node.libraryItemId === location.locateId);
  const detailActions = availableToUse => [
    { label: '重命名', kind: 'rename' }, { label: '移动', kind: 'move' }, { label: '复制', kind: 'copy' },
    { label: '添加到新画布', kind: 'canvas', disabled: !availableToUse || !canAddCanvas(detail) },
    { label: '导入到认证素材库', kind: 'material', reason: libraryMaterialBlockReason(detail, availableToUse) },
    { label: '移入回收站', kind: 'delete', danger: true },
  ].map(({ label, kind, disabled, danger, reason }) => (
    <Button key={kind} variant={danger ? 'danger' : 'secondary'} disabled={disabled || Boolean(reason)} title={reason || undefined}
      onClick={() => apply(kind, [detail])}>{label}</Button>
  ));

  return (
    <div className="relative flex min-h-[0px] min-w-[0px] flex-1 flex-col">
      <div className="flex shrink-0 flex-col gap-[10px] border-b border-stroke-normal px-[24px] py-[12px]">
        <div className="flex min-w-[0px] flex-wrap items-center justify-between gap-[8px]">
          <LibraryBreadcrumbs path={path} onOpen={onOpenPath} />
          <span className="text-font-size-12 text-text-secondary">{atMaxDepth ? '已达 10 层上限，无法新建子文件夹' : `第 ${depth} / 10 层`}</span>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-[8px]">
          <div className="flex flex-wrap items-center gap-[8px]">
            <Button variant="accent" icon={<Upload size={16} />} onClick={selectFiles}>上传文件</Button>
            <input hidden ref={fileInput} type="file" multiple accept=".jpg,.jpeg,.png,.mp4,.mp3" onChange={onFiles} />
            <Button variant="secondary" icon={<FolderPlus size={16} />} disabled={atMaxDepth || Boolean(page.error && !location.q)}
              onClick={() => apply('create', [])}>新建文件夹</Button>
          </div>
          <LibrarySearchField value={location.query} onChange={value => { selection.exitBatch(); location.changeQuery(value); }} />
          <AssetsBatchToolbar batchMode={selection.batchMode} selectedCount={selected.length}
            onEnterBatch={selection.enterBatch} onSelectAll={selection.selectAll} onCancel={selection.exitBatch}
            allSelected={selection.allSelected} selectAllDisabled={selection.selectAllDisabled} actions={batchActions} />
        </div>
        {selection.batchMode && batchCanvasDisabled && <p className="text-font-size-12 text-text-secondary">添加到新画布时请选择可用的图片、视频或音频文件。</p>}
        {location.q && <p className="text-font-size-12 text-text-secondary">全库文件搜索 · 点击结果打开所在文件夹</p>}
        {location.locateId && !page.loading && (
          <p role="status" className="text-font-size-12 text-text-secondary">
            {hasLocatedItem ? '已定位并高亮目标文件' : page.error ? '暂时无法定位文件，请重试读取目录。' : '目标文件已移动或删除，请重新搜索。'}
          </p>
        )}
      </div>
      {previewState.error && <div role="alert" className="flex flex-wrap items-center gap-[8px] px-[24px] pt-[8px] text-text-danger">
        {previewState.error.message}<TextButton onClick={previewState.refresh}>重试预览</TextButton>
      </div>}
      {page.error && !location.q && location.folderId !== null && <TextButton className="self-start px-[24px]" onClick={() => onOpenPath([LIBRARY_ROOT])}>返回根目录</TextButton>}
      <AssetsScrollableContent items={page.items} loading={page.loading} error={page.error} nextCursor={page.nextCursor}
        onMore={page.loadMore} onRetry={page.retry}
        emptyState={<EmptyAssetState mediaType="folder" title={location.q ? '没有匹配的文件' : '此文件夹为空'} />}>
        <PersonalLibraryGrid items={page.items} previewState={previewState} highlightedId={hasLocatedItem ? location.locateId : null}
          search={Boolean(location.q)} downloading={downloading} selection={{ ...selection, atLimit: selected.length >= ASSET_SELECTION_LIMIT }}
          onOpen={open} onAction={apply} onDownload={download} />
      </AssetsScrollableContent>
      {active && <PersonalLibraryUploadQueue {...uploads} />}
      {active && detail && !action && !receipt && (
        <AssetHistoryDetail item={{ ...detail, displayName: detail.name, available: true }}
          localPreview={localPreviews.entries.has(detail.assetId) ? previewState.previews.get(detail.assetId) : undefined}
          onEvictLocalPreview={() => localPreviews.evict(detail.assetId)}
          libraryPath={formatAssetPath(detail.path)} downloading={downloading} actionButtons={detailActions}
          onClose={() => setDetail(null)} onDownload={() => download(detail)} />
      )}
      {active && action && <PersonalLibraryActionDialog {...action} onRefresh={onLibraryChange} onSuccess={onSuccess} onClose={() => setAction(null)} />}
      {active && receipt && <LibraryReceipt receipt={receipt} onClose={() => setReceipt(null)}
        onOpenSeedance={() => { setReceipt(null); onOpenSeedance(); }} />}
    </div>
  );
}
