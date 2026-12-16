import { useCallback, useMemo, useState } from 'react';
import { apiListAssetHistory } from '../../api/AssetLibrary.js';
import { apiListMaterialGroups, apiReadLiveMaterialAssets } from '../../api/liveMaterials';
import { Tabs, TextButton } from '../ui';
import { ASSET_MEDIA_TYPE_LABELS, formatAssetPath } from './AssetLibraryUtils';
import { AssetCard } from './AssetsCards';
import { EmptyAssetState } from './AssetsEmptyState';
import AssetsScrollableContent from './AssetsScrollableContent';
import { assetPickerMaterialReason, toAssetPickerMaterial, toAssetPickerMedia } from './AssetPickerData.js';
import { libraryNodeKey } from './PersonalLibraryBrowse.js';
import { LibraryBreadcrumbs, LibrarySearchField } from './PersonalLibraryNavigation';
import useAssetCursor from './useAssetCursor';
import useAssetPickerPreview from './useAssetPickerPreview';
import useAssetPreviews from './useAssetPreviews';
import { usePersonalLibraryBrowse, usePersonalLibraryLocation } from './usePersonalLibraryBrowse';

const GRID = 'grid grid-cols-[repeat(auto-fill,minmax(min(180px,100%),1fr))] items-start gap-[12px]';
const MATERIAL_GROUP_TYPES = [{ value: 'real', label: '真人' }, { value: 'aigc', label: '虚拟' }];

function PickerMediaCard({ row, preview: initialPreview, source, group, resolving, selection }) {
  const material = source === 'seedance';
  const { preview, busy, error, retry } = useAssetPickerPreview(initialPreview, material
    ? { materialId: row.materialId } : { assetId: row.assetId });
  const asset = material ? toAssetPickerMaterial(row, preview, group) : toAssetPickerMedia(row, preview, source);
  const unavailable = material
    ? assetPickerMaterialReason(row, preview, group)
    : row.available === false || preview?.available === false
      ? '原件不可用'
      : !preview?.originalUrl ? (resolving ? '正在准备预览' : '预览暂不可用') : '';
  const preselected = selection.isPreselected(asset);
  const disabledReason = unavailable || (preselected ? '已添加' : selection.isExcluded(asset) ? '此素材已被使用' : '');
  const blocked = !selection.accepts(asset);

  const reason = disabledReason || selection.formatIssue(asset) || (blocked ? '此入口无法使用该素材' : '');
  const selected = preselected || selection.selected.has(asset.pickerId);
  return (
    <AssetCard item={{ ...row, displayName: asset.name, mediaType: asset.assetType }}
      showCompletedTime={source === 'history'} imageFallbackUrl={preview?.originalUrl} preview={preview} resolving={resolving}
      description={source === 'library' ? formatAssetPath(row.path) : preview?.previewUnavailable ? '无本地预览，可按认证编号选择' : undefined}
      batchMode selected={selected} disabled={Boolean(reason)}
      disabledReason={reason} onClick={() => selection.toggle({ row, source, group, asset })}
      allowBatchPreviewRetry retryingPreview={busy} previewRetryError={error} onRetryPreview={retry} />
  );
}

function PickerResults({ page, children, emptyTitle }) {
  return (
    <AssetsScrollableContent items={page.items} loading={page.loading} error={page.error}
      nextCursor={page.nextCursor} onRetry={page.retry} onMore={page.loadMore}
      emptyState={<EmptyAssetState mediaType="folder" title={emptyTitle} />}>
      <div className={GRID}>{children}</div>
    </AssetsScrollableContent>
  );
}

export function HistoryPickerSource({ active, types, selection }) {
  const [filter, setFilter] = useState(types.length === 1 ? types[0] : '');
  const read = useCallback((page) => apiListAssetHistory({ ...page, mediaType: filter || undefined, limit: 30 }), [filter]);
  const page = useAssetCursor(read, { active, queryKey: filter });
  const items = page.items.filter(item => types.includes(item.mediaType));
  const tabs = [
    { value: '', label: '全部' },
    ...types.map(type => ({ value: type, label: ASSET_MEDIA_TYPE_LABELS[type] })),
  ];
  return (
    <>
      {types.length > 1 && <div className="px-[24px]">
        <Tabs options={tabs} value={filter} onChange={setFilter} variant="underline-ghost" ariaLabel="生成历史媒体类型" />
      </div>}
      <PickerResults page={{ ...page, items }} emptyTitle="暂无匹配的生成历史">
        {items.map(row => <PickerMediaCard key={row.historyId} row={row} source="history" preview={row.preview} selection={selection} />)}
      </PickerResults>
    </>
  );
}

export function LibraryPickerSource({ active, types, selection }) {
  const location = usePersonalLibraryLocation();
  const page = usePersonalLibraryBrowse(location, { active });
  const path = page.context?.breadcrumbs ?? location.breadcrumbs;
  const items = useMemo(() => page.items.filter(node => node.kind === 'folder' || types.includes(node.mediaType)), [page.items, types]);
  const ids = useMemo(() => items.filter(node => node.kind === 'item').map(node => node.assetId), [items]);
  const { previews, loading, error, refresh } = useAssetPreviews(ids, active);

  return (
    <>
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-[8px] px-[24px]">
        <LibraryBreadcrumbs path={path} onOpen={location.openPath} />
        <LibrarySearchField value={location.query} onChange={location.changeQuery} />
      </div>
      {error && <div role="alert" className="flex items-center gap-[8px] px-[24px] pt-[8px] text-text-danger">
        {error.message}<TextButton onClick={refresh}>重试预览</TextButton>
      </div>}
      <PickerResults page={{ ...page, items }} emptyTitle={location.q ? '没有匹配的文件' : '此目录暂无可选文件'}>
        {items.map(node => node.kind === 'folder'
          ? <AssetCard key={libraryNodeKey(node)} item={{ displayName: node.name, mediaType: 'folder' }}
            actionLabel="打开文件夹" showCompletedTime={false} onClick={() => location.openPath([...path, node])} />
          : <PickerMediaCard key={libraryNodeKey(node)} row={node} source="library" preview={previews.get(node.assetId)}
            selection={selection} resolving={loading} />)}
      </PickerResults>
    </>
  );
}

function MaterialGroupPicker({ active, group, onBack, types, selection }) {
  const read = useCallback(async ({ signal }) => ({
    items: await apiReadLiveMaterialAssets(group.groupId, { signal }), nextCursor: null,
  }), [group.groupId]);
  const page = useAssetCursor(read, { active });
  const items = page.items.filter(item => types.includes(item.assetType));
  return (
    <>
      <div className="flex shrink-0 items-center gap-[8px] px-[24px]">
        <TextButton onClick={onBack}>返回素材组</TextButton>
        <span className="truncate text-text-secondary">{group.name || '未命名素材组'}</span>
      </div>
      <PickerResults page={{ ...page, items }} emptyTitle="素材组暂无匹配的文件">
        {items.map(row => <PickerMediaCard key={row.materialId} row={row} source="seedance" preview={row.preview} group={group} selection={selection} />)}
      </PickerResults>
    </>
  );
}

export function SeedancePickerSource({ active, types, selection }) {
  const [group, setGroup] = useState(null);
  const [groupType, setGroupType] = useState('real');
  const read = useCallback(async ({ signal }) => ({
    items: await apiListMaterialGroups({ type: groupType, signal }), nextCursor: null,
  }), [groupType]);
  const page = useAssetCursor(read, { active: active && !group, queryKey: groupType });
  if (group) return <MaterialGroupPicker key={group.groupId} active={active} group={group} onBack={() => setGroup(null)}
    types={types} selection={selection} />;

  return (
    <>
      <div className="px-[24px]">
        <Tabs options={MATERIAL_GROUP_TYPES} value={groupType} onChange={setGroupType} variant="underline-ghost" ariaLabel="认证素材分组类型" />
      </div>
      <PickerResults page={page} emptyTitle="暂无认证素材组">
        {page.items.map(item => <AssetCard key={item.groupId} item={{ displayName: item.name || '未命名素材组', mediaType: 'folder' }}
          actionLabel="打开素材组" showCompletedTime={false}
          description={`${item.materialCount} 项素材`} onClick={() => setGroup(item)} />)}
      </PickerResults>
    </>
  );
}
