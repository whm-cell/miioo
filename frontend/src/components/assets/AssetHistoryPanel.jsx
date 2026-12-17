import { useCallback, useMemo, useState } from 'react';
import { apiListAssetHistory } from '../../api/assets';
import { useAssetSelection } from '../../hooks/useAssetSelection';
import { showGlobalToast } from '../../stores/toastStore';
import ConfirmDialog from '../ConfirmDialog';
import { TextButton } from '../ui';
import AssetsBatchToolbar from './AssetsBatchToolbar';
import { AssetCard } from './AssetsCards';
import { EmptyAssetState } from './AssetsEmptyState';
import AssetsScrollableContent from './AssetsScrollableContent';
import { AssetsTabBar } from './AssetsTabs';
import AssetHistoryDetail from './AssetHistoryDetail';
import AssetHistoryActions from './AssetHistoryActions';
import { ASSET_SELECTION_LIMIT, historyDownloadSource, materialImportReceipt } from './AssetLibraryUtils';
import useAssetCursor from './useAssetCursor';
import useAssetPreviews from './useAssetPreviews';
import useAssetSessionGeneration from './useAssetSessionGeneration';

function hasPreviewUrl(preview) {
  return [preview?.originalUrl, preview?.thumbnailUrl, preview?.posterUrl, preview?.previewVideoUrl, preview?.hlsUrl]
    .some(url => typeof url === 'string' && url.trim());
}

function AssetHistoryResults({ mediaType, active, revision, onHistoryChange, onRefreshStorage, onDownload, downloading, onOpenSeedance, onOpenCanvas }) {
  const [detail, setDetail] = useState(null);
  const [action, setAction] = useState(null);
  const [receipt, setReceipt] = useState(null);
  const read = useCallback(async page => ({
    ...await apiListAssetHistory({ ...page, mediaType: mediaType || undefined, limit: 30 }),
    context: { revision },
  }), [mediaType, revision]);
  const page = useAssetCursor(read, { active, revision });
  const items = useMemo(() => {
    // Preserve the server's cursor order and microsecond precision within each group.
    return [...page.items.filter(item => item.completedAt !== null), ...page.items.filter(item => item.completedAt === null)];
  }, [page.items]);
  // 刷新中或失败时游标仍保留旧行，只有新列表到达才能重新信任列表签名。
  const [retry, setRetry] = useState({});
  const retried = retry.revision === page.context?.revision ? retry.historyIds : null;
  const ids = useMemo(() => {
    const missing = new Set();
    for (const row of items) {
      if (!row.available || !row.assetId || row.preview?.available === false) continue;
      if (!hasPreviewUrl(row.preview) || retried?.has(row.historyId)) missing.add(row.assetId);
    }
    return [...missing];
  }, [items, retried]);
  const { previews, error: previewError, loading: resolving, refresh, refreshAsset, retryingAssetId } = useAssetPreviews(ids, active);
  // 同一资产可能跨页出现。明确失权后，切回面板等待补签时也不能再展示其它行的旧图。
  const revoked = items.filter(item => previews.get(item.assetId)?.available === false && !retried?.has(item.historyId));
  if (revoked.length) {
    const historyIds = new Set(retried);
    for (const item of revoked) historyIds.add(item.historyId);
    setRetry({ revision: page.context?.revision, historyIds });
  }
  const previewFor = item => {
    if (!active || !item.available) return undefined;
    if (item.preview?.available === false) return item.preview;
    const resolved = previews.get(item.assetId);
    if (resolved?.available === false || retried?.has(item.historyId) || !hasPreviewUrl(item.preview)) return resolved;
    return item.preview;
  };
  const retryPreview = item => {
    if (ids.includes(item.assetId)) refreshAsset(item.assetId);
    if (hasPreviewUrl(item.preview) && !retried?.has(item.historyId)) {
      setRetry({ revision: page.context?.revision, historyIds: new Set(retried).add(item.historyId) });
    }
  };
  const loadedIds = useMemo(() => items.map(item => item.historyId), [items]);
  const selection = useAssetSelection(ASSET_SELECTION_LIMIT, loadedIds);
  const selected = items.filter(item => selection.selected.has(item.historyId));
  const hasUnavailable = selected.some(item => item.available === false || previewFor(item)?.available === false
    || (retried?.has(item.historyId) && !previews.has(item.assetId)));
  const atLimit = selected.length >= ASSET_SELECTION_LIMIT;
  const act = (kind, rows = selected) => setAction({ kind, rows });
  const startZip = () => onDownload({ items: selected.map(historyDownloadSource), archiveName: 'Mio 生成历史.zip' });

  const onSuccess = (result, payload) => {
    if (action.kind === 'delete') {
      selection.exitBatch();
      setDetail(null);
      onHistoryChange();
      showGlobalToast(`已将 ${result.items.length} 条生成历史移入回收站`, 'success');
    } else if (action.kind === 'save') {
      setReceipt({ kind: 'save', items: result.items });
      onHistoryChange();
      showGlobalToast(`已保存 ${result.items.length} 项到我的资产`, 'success');
    } else if (action.kind === 'canvas') {
      onOpenCanvas(result.canvasId);
      showGlobalToast(`已创建画布项目「${payload.projectName}」`, 'success');
    } else {
      const material = materialImportReceipt(result);
      setReceipt({ kind: 'material', ...material });
      showGlobalToast(material.message, material.accepted ? 'success' : 'warning');
    }
    onRefreshStorage();
    setAction(null);
  };

  const actions = [
    { id: 'save', label: '保存到我的资产', disabled: hasUnavailable, onClick: () => act('save') },
    { id: 'canvas', label: '添加到新画布', disabled: hasUnavailable || selected.some(item => !['image', 'video', 'audio'].includes(item.mediaType)), onClick: () => act('canvas') },
    { id: 'zip', label: '下载 ZIP', disabled: hasUnavailable || downloading, onClick: startZip },
    { id: 'delete', label: '删除', danger: true, onClick: () => act('delete') },
  ];

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-x-[16px] gap-y-[8px] px-[24px]">
        <p className="text-font-size-12 text-text-secondary">
          删除仅移除记录，不影响已有作品引用。{atLimit && ' 单次最多选择 200 项。'}
        </p>
        <AssetsBatchToolbar batchMode={selection.batchMode} selectedCount={selected.length}
          onEnterBatch={selection.enterBatch} onCancel={selection.exitBatch}
          disabled={!loadedIds.length} allSelected={selection.allSelected} selectAllDisabled={selection.selectAllDisabled}
          onSelectAll={selection.selectAll} actions={actions} />
      </div>
      {previewError && <div role="alert" className="flex flex-wrap items-center gap-[8px] px-[24px] pt-[8px] text-text-danger">
        {previewError.message}<TextButton onClick={refresh}>重试预览</TextButton>
      </div>}
      <AssetsScrollableContent items={items} loading={page.loading} error={page.error} nextCursor={page.nextCursor}
        onMore={page.loadMore} onRetry={page.retry} emptyState={<EmptyAssetState mediaType={mediaType} title="暂无生成历史" description="生成完成的图片、视频和音频会显示在这里。" />}>
        <div className="grid grid-cols-[repeat(auto-fill,minmax(min(220px,100%),1fr))] items-start gap-[12px]">
          {items.map(item => (
            <AssetCard key={item.historyId} item={item} preview={previewFor(item)} resolving={resolving}
              batchMode={selection.batchMode} selected={selection.selected.has(item.historyId)}
              retryingPreview={retryingAssetId === item.assetId}
              onRetryPreview={() => retryPreview(item)}
              disabled={selection.batchMode && atLimit && !selection.selected.has(item.historyId)}
              onClick={() => selection.batchMode ? selection.toggleSelect(item.historyId) : setDetail(item)} />
          ))}
        </div>
      </AssetsScrollableContent>
      {active && detail && !action && !receipt && (
        <AssetHistoryDetail item={detail} downloading={downloading} onClose={() => setDetail(null)}
          onAction={kind => act(kind, [detail])} onDownload={() => {
            onDownload({ source: historyDownloadSource(detail) });
            setDetail(null);
          }} />
      )}
      {active && action && <AssetHistoryActions kind={action.kind} rows={action.rows} onClose={() => setAction(null)} onSuccess={onSuccess} />}
      {active && receipt?.kind === 'save' && (
        <ConfirmDialog title="已保存到我的资产" manageFocus showCancel={false} confirmVariant="primary" confirmText="完成"
          onCancel={() => setReceipt(null)} onConfirm={() => setReceipt(null)}>
          <ul className="grid list-disc gap-[6px] pl-[18px]">
            {receipt.items.map(item => <li key={item.libraryItemId} className="break-words">{item.name}</li>)}
          </ul>
        </ConfirmDialog>
      )}
      {active && receipt?.kind === 'material' && (
        <ConfirmDialog title={receipt.accepted ? receipt.message : '认证素材库导入结果'} manageFocus confirmVariant="primary" confirmText="查看认证素材库"
          cancelText="完成" onCancel={() => setReceipt(null)} onConfirm={() => {
            setDetail(null);
            setReceipt(null);
            onOpenSeedance();
          }}>
          <p>可在 Seedance 认证素材库查看该素材的登记状态。</p>
          {!receipt.accepted && <p role="alert" className="truncate text-text-danger" title={receipt.message}>{receipt.message}</p>}
        </ConfirmDialog>
      )}
    </>
  );
}

export default function AssetHistoryPanel(props) {
  const [mediaType, setMediaType] = useState('');
  const session = useAssetSessionGeneration();
  return (
    <>
      <div className="px-[24px] pt-[6px]"><AssetsTabBar active={mediaType} onChange={setMediaType} /></div>
      <AssetHistoryResults key={`${session}:${mediaType}`} {...props} mediaType={mediaType} />
    </>
  );
}
