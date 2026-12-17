/**
 * @file SeedanceAssetLibraryPanel.jsx
 * @structure-index
 *   组列表 L130，封面回填 L161，详情与本地素材 L235，批量登记 L330，组创建 L457。
 * ─── 页面区块 ───────────────────────────────────────
 *   SeedanceAssetLibraryPanel：seedance认证素材库子 Tab 和文件夹网格
 *   真人素材组：从真人素材接口读取，空数据时仅展示录入入口
 *   SeedanceFolderDetail：打开文件夹后的图片/视频列表与上传入口
 *   AddVirtualGroupCard：虚拟人像素材库的新建素材组入口
 *   ConfirmDialog / AssetsProjectRenameModal：删除确认与素材库重命名
 *   CreationLiveMaterialModal：复用创作模块的真人素材录入流程
 *
 *   2026-10-29 新建入口复用 CreateCard，尺寸与业务行为不变。
 * ─── 更新记录 ───────────────────────────────────────
 *   2026-12-17  批量上传显示已知失败原因。先展示分组和真实数量，按送签时的封面编号回填，失败时复用卡片文字占位。
 *   2026-12-01  读取本地组和素材，独立同步供应商并跟踪本地登记审核。
 *   2026-11-03  真人/虚拟人像素材组列表读取期间使用品牌青色 DotsLoading，并保持内容区居中。
 *   2026-07-24  按 Paper 设计稿新增真人人像素材库 UI，抽离文件夹卡片
 *   2026-07-24  按 Paper 设计稿校准「录入新的真人」卡片的渐变、描边和文字颜色
 *   2026-07-24  统一录入卡片和文件夹卡片的 270×180 基准比例及宽度边界
 *   2026-07-24  卡片不再因少量内容拉伸，网格间距固定为 16px
 *   2026-10-20  复用 AssetFolderGrid：按 216px 计算列数，均分空间并保留 270px 上限
 *   2026-07-24  增加素材库重命名和删除二次确认交互
 *   2026-07-24  复用创作模块真人素材弹窗，接入扫码录入和认证流程
 *   2026-07-24  增加文件夹详情页，接入真人素材图片上传与真实列表
 *   2026-07-27  支持文件夹上传图片和视频素材，并按媒体类型展示
 *   2026-07-27  按官方规则增加图片、视频和音频上传前校验
 *   2026-07-29  真人素材上传后立即刷新审核状态，并持续轮询审核终态
 *   2026-07-24  增加虚拟人像素材库卡片网格和新建素材组入口
 *   2026-07-24  接入 AIGC 素材组真实接口，真人与虚拟素材组按类型隔离
 *   2026-07-27  详情页素材卡片增加悬停预览、删除确认和删除后列表同步
 *   2026-08-17  文件夹上传入口增加本地上传/资产库选择，并限制资产库选择为图片和视频
 *   2026-08-17  资产库导入优先下载原图地址，避免将 AVIF 缩略图上传至 Seedance
 *   2026-09-02  素材组新增、重命名、删除的 400 错误透传 detail，并通过确认型 Notice 展示
 *   2026-11-13  打开素材文件夹失败时，页面错误态和 Toast 直接展示后端反馈。
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import Tabs from '../ui/Tabs';
import { CreateCard } from '../ui';
import ConfirmDialog from '../ConfirmDialog';
import CreationLiveMaterialModal from '../creation/CreationLiveMaterialModal';
import { showGlobalToast } from '../../stores/toastStore';
import { AssetsProjectRenameModal } from './AssetsProjectModals';
import {
  apiDeleteLiveMaterialGroup,
  apiDeleteLiveMaterialAsset,
  apiAddLiveMaterialPreviews,
  apiGetLiveMaterialGroup,
  apiGetLiveMaterialAsset,
  apiListMaterialGroups,
  apiResolveLiveMaterialPreviews,
  apiReadLiveMaterialAssets,
  apiRefreshLiveMaterialAsset,
  apiSyncLiveMaterialGroup,
  createReadyAigcMaterialGroup,
  apiUploadLiveMaterialAsset,
  apiUpdateLiveMaterialGroup,
} from '../../api/liveMaterials';
import SeedanceFolderCard from './SeedanceFolderCard';
import SeedanceFolderDetail from './SeedanceFolderDetail';
import AddVirtualGroupCard from './AddVirtualGroupCard';
import AssetFolderGrid from './AssetFolderGrid';
import { validateSeedanceUpload } from './SeedanceUploadValidation';
import SeedanceResolutionDialog from './SeedanceResolutionDialog';
import SeedanceAssetPreviewModal from './SeedanceAssetPreviewModal';
import AssetPickerModal from '../AssetPickerModal';
import { getAuthSessionGeneration } from '../../api/request';
import { materialFailureMessage, toSeedanceMaterialCard } from './SeedanceMaterialView';
import DotsLoading from '../DotsLoading';
import { runSeedanceUploadQueue } from './SeedanceUploadQueue';

const SUB_TABS = [
  { value: 'real', label: '真人人像' },
  { value: 'virtual', label: '虚拟人像' },
];

function getBadRequestDetail(error) {
  if (error?.status !== 400) return '';
  return error.message;
}

export default function SeedanceAssetLibraryPanel({ initialTab = 'real' }) {
  const [activeTab, setActiveTab] = useState(initialTab);
  const [folders, setFolders] = useState([]);
  const [virtualFolders, setVirtualFolders] = useState([]);
  const [foldersLoading, setFoldersLoading] = useState(true);
  const [liveMaterialModalOpen, setLiveMaterialModalOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [renameTarget, setRenameTarget] = useState(null);
  const [renameValue, setRenameValue] = useState('');
  const [createVirtualGroupOpen, setCreateVirtualGroupOpen] = useState(false);
  const [creatingVirtualGroup, setCreatingVirtualGroup] = useState(false);
  const [activeFolder, setActiveFolder] = useState(null);
  const [folderAssets, setFolderAssets] = useState([]);
  const [folderAssetsLoading, setFolderAssetsLoading] = useState(false);
  const [folderReadError, setFolderReadError] = useState('');
  const [uploading, setUploading] = useState(false);
  const [resolutionDialogOpen, setResolutionDialogOpen] = useState(false);
  const [previewAsset, setPreviewAsset] = useState(null);
  const [assetDeleteTarget, setAssetDeleteTarget] = useState(null);
  const [assetPickerOpen, setAssetPickerOpen] = useState(false);
  const [deletingAsset, setDeletingAsset] = useState(false);
  const [notice, setNotice] = useState(null);
  const assetPollRef = useRef(null);
  const folderRequest = useRef(null);
  const folderListRequest = useRef(null);
  const uploadPending = useRef(false);
  const mutationPending = useRef(false);

  const stopGroupReads = useCallback(() => {
    folderRequest.current?.abort();
    folderRequest.current = null;
    const poll = assetPollRef.current;
    poll?.controller.abort();
    clearTimeout(poll?.timer);
    assetPollRef.current = null;
    uploadPending.current = false;
  }, []);

  const showToast = useCallback((message, type = 'error') => showGlobalToast(type, message, { compact: type === 'error' }), []);
  const mapGroupToFolder = useCallback(group => ({
    ...group,
    id: group.groupId,
    name: group.name || '未命名素材组',
    count: group.materialCount,
    images: [],
  }), []);

  const refreshFolders = useCallback(async () => {
    folderListRequest.current?.abort();
    const controller = new AbortController();
    folderListRequest.current = controller;
    const { signal } = controller;
    setFoldersLoading(true);
    let groups;
    try {
      groups = await apiListMaterialGroups({ signal });
    } catch (error) {
      if (!signal.aborted && error.name !== 'AbortError') showToast(error.message);
      return;
    } finally {
      if (!signal.aborted) setFoldersLoading(false);
    }
    if (signal.aborted) return;
    const next = groups.map(mapGroupToFolder);
    setFolders(next.filter(group => group.type === 'real'));
    setVirtualFolders(next.filter(group => group.type === 'aigc'));

    const ids = next.flatMap(folder => folder.coverMaterials.map(cover => cover.materialId));
    if (!ids.length) return;
    let previews;
    try {
      previews = await apiResolveLiveMaterialPreviews(ids, { signal });
    } catch (error) {
      if (signal.aborted || error.name === 'AbortError') return;
      previews = new Map();
    }
    if (signal.aborted) return;
    // 用送签时的封面编号匹配结果，保留签名期间的重命名和增删。
    const coversById = new Map(next.map(({ id, coverMaterials }) => {
      const images = coverMaterials.map(cover => {
        const card = toSeedanceMaterialCard({ ...cover, preview: previews.get(cover.materialId) });
        return card.preview_url ? card : { type: 'text', label: '封面加载失败' };
      });
      return [id, images];
    }));
    const fillCovers = current => current.map(folder => {
      const images = coversById.get(folder.id);
      return images ? { ...folder, images } : folder;
    });
    setFolders(fillCovers);
    setVirtualFolders(fillCovers);
  }, [mapGroupToFolder, showToast]);

  useEffect(() => {
    const timer = setTimeout(refreshFolders, 0);
    return () => {
      clearTimeout(timer);
      folderListRequest.current?.abort();
      stopGroupReads();
    };
  }, [refreshFolders, stopGroupReads]);

  const startReviewPolling = (items) => {
    const processing = items.filter(item => item.state === 'processing' && item.pollAfterMs > 0);
    if (processing.length === 0) return;
    let poll = assetPollRef.current;
    if (poll) {
      for (const item of processing) poll.targets.set(item.materialId, item);
      return;
    }
    poll = { controller: new AbortController(), targets: new Map(processing.map(item => [item.materialId, item])) };
    assetPollRef.current = poll;
    const { signal } = poll.controller;
    const schedule = () => {
      if (signal.aborted) return;
      if (poll.targets.size === 0) {
        assetPollRef.current = null;
        void refreshFolders();
      } else {
        const delay = Math.min(...[...poll.targets.values()].map(item => item.pollAfterMs));
        poll.timer = setTimeout(tick, delay);
      }
    };
    const tick = async () => {
      // Registration and refresh contend for the same group lease on Mio.
      if (!uploadPending.current) {
        for (const [id] of poll.targets) {
          if (signal.aborted) return;
          try {
            const updated = await apiRefreshLiveMaterialAsset(id, { signal });
            const [view] = await apiAddLiveMaterialPreviews([updated], { signal });
            if (signal.aborted) return;
            setFolderAssets(current => updated.state === 'deleted'
              ? current.filter(item => item.materialId !== id)
              : current.map(item => item.materialId === id
                ? { ...toSeedanceMaterialCard(view), posterUrl: view.preview?.posterUrl ?? item.posterUrl } : item));
            if (updated.state === 'processing') poll.targets.set(id, updated);
            else poll.targets.delete(id);
          } catch (error) {
            if (signal.aborted || error.name === 'AbortError') return;
            if (!['MATERIAL_BUSY', 'MATERIAL_QUERY_LIMITED'].includes(error.code)) {
              showToast(error.message);
              poll.targets.delete(id);
            }
          }
        }
      }
      schedule();
    };
    schedule();
  };

  const handleOpenFolder = async (folder) => {
    stopGroupReads();
    const controller = new AbortController();
    folderRequest.current = controller;
    const { signal } = controller;
    setFolderReadError('');
    setUploading(false);
    setActiveFolder(folder);
    setFolderAssets([]);
    setFolderAssetsLoading(true);
    let currentGroup;
    try {
      currentGroup = await apiGetLiveMaterialGroup(folder.id, { signal });
      const items = await apiReadLiveMaterialAssets(currentGroup.groupId, { signal });
      if (signal.aborted) return;
      setActiveFolder({ ...folder, ...currentGroup, count: currentGroup.materialCount });
      setFolderAssets(items.map(toSeedanceMaterialCard));
      startReviewPolling(items);
    } catch (error) {
      if (!signal.aborted && error.name !== 'AbortError') setFolderReadError(error.message);
      return;
    } finally {
      if (!signal.aborted) setFolderAssetsLoading(false);
    }
    if (signal.aborted || currentGroup.state !== 'ready') return;
    try {
      const group = await apiSyncLiveMaterialGroup(folder.id, { signal });
      const items = await apiReadLiveMaterialAssets(group.groupId, { signal });
      if (signal.aborted) return;
      setActiveFolder({ ...folder, ...group, count: group.materialCount });
      if (!uploadPending.current && !mutationPending.current) setFolderAssets(items.map(toSeedanceMaterialCard));
      startReviewPolling(items);
    } catch (error) {
      if (!signal.aborted && error.name !== 'AbortError') showToast(error.message);
    }
  };

  const handleBackToFolders = () => {
    stopGroupReads();
    setActiveFolder(null);
    setFolderAssets([]);
    void refreshFolders();
  };

  const handleTabChange = value => {
    stopGroupReads();
    setUploading(false);
    setAssetPickerOpen(false);
    setActiveTab(value);
    setActiveFolder(null);
    setFolderAssets([]);
  };

  const handlePreview = async (asset) => {
    const signal = folderRequest.current?.signal;
    try {
      const material = await apiGetLiveMaterialAsset(asset.materialId, { signal });
      const [view] = await apiAddLiveMaterialPreviews([material], { signal });
      if (!signal?.aborted) setPreviewAsset(toSeedanceMaterialCard(view));
    } catch (error) {
      if (error.name !== 'AbortError') showToast(error.message);
    }
  };

  const uploadAsset = async (item, { fromLibrary, groupId, signal, placeholderId }) => {
    const assetType = fromLibrary ? item.asset_type : item.type.startsWith('video/') ? 'video' : 'image';
    setFolderAssets(current => [{ id: placeholderId, name: item.name, asset_type: assetType, uploadState: 'uploading' }, ...current]);
    try {
      if (!fromLibrary) {
        const validation = await validateSeedanceUpload(item);
        if (validation.error || !validation.type) {
          return { error: validation.error || '当前素材类型暂不支持上传', resolution: validation.errorCode === 'resolution' };
        }
      }
      signal.throwIfAborted();
      const sourceAssetId = fromLibrary ? item.id : undefined;
      const material = await apiUploadLiveMaterialAsset(groupId, fromLibrary ? null : item, { sourceAssetId, name: item.name, signal });
      signal.throwIfAborted();
      const card = toSeedanceMaterialCard(material);
      setFolderAssets(current => [card, ...current.filter(existing => existing.id !== placeholderId && existing.id !== card.id)]);
      const failure = materialFailureMessage(material);
      if (failure) return { error: failure };
      startReviewPolling([material]);
      if (material.state === 'active') {
        void apiAddLiveMaterialPreviews([material], { signal }).then(([view]) => {
          if (signal.aborted) return;
          setFolderAssets(current => current.map(item => item.materialId === view.materialId ? toSeedanceMaterialCard(view) : item));
        }).catch(error => { if (error.name !== 'AbortError') showToast(error.message); });
      }
      return { success: true };
    } finally {
      if (!signal.aborted) setFolderAssets(current => current.filter(asset => asset.id !== placeholderId));
    }
  };

  const uploadBatch = async (items, fromLibrary = false) => {
    if (!activeFolder || !folderRequest.current || folderAssetsLoading || uploadPending.current || !items?.length) return;
    if (activeFolder.state !== 'ready') { showToast('素材组尚未就绪'); return; }
    uploadPending.current = true;
    setUploading(true);
    const { signal } = folderRequest.current;
    const groupId = activeFolder.groupId;
    const generation = getAuthSessionGeneration();
    const isCurrent = () => !signal.aborted && generation === getAuthSessionGeneration();
    const batchId = crypto.randomUUID();
    try {
      const results = await runSeedanceUploadQueue(items, (item, index) => uploadAsset(item, {
        fromLibrary, groupId, signal, placeholderId: 'uploading-' + batchId + '-' + index,
      }), isCurrent);
      if (!isCurrent()) return;
      const succeeded = results.filter(result => result?.success).length;
      const failed = results.filter(result => result?.error);
      if (failed.some(result => result.resolution)) setResolutionDialogOpen(true);
      if (failed.length) {
        const details = results.flatMap((result, index) => result?.error
          ? [(items[index].name || '素材' + (index + 1)) + '：' + result.error] : []);
        setNotice({ title: '批量上传结果', message: '上传成功 ' + succeeded + ' 个，失败 ' + failed.length + ' 个。成功素材已提交认证审核。' + details.join('；') });
      } else {
        showToast('已上传 ' + succeeded + ' 个素材，已提交认证审核', 'success');
      }
      void refreshFolders();
    } finally {
      if (isCurrent()) {
        uploadPending.current = false;
        setUploading(false);
      }
    }
  };

  const handleUploadAssets = files => uploadBatch(files);
  const handleSelectLibraryAssets = selectedAssets => {
    setAssetPickerOpen(false);
    return uploadBatch(selectedAssets, true);
  };

  const handleConfirmDeleteAsset = async () => {
    if (!assetDeleteTarget || !assetDeleteTarget.materialId || mutationPending.current) return;
    mutationPending.current = true;
    setDeletingAsset(true);
    const { materialId, revision } = assetDeleteTarget;
    try {
      await apiDeleteLiveMaterialAsset(materialId, { revision, signal: folderRequest.current?.signal });
      assetPollRef.current?.targets.delete(materialId);
      setFolderAssets(current => current.filter(asset => asset.materialId !== materialId));
      setPreviewAsset(current => current?.materialId === materialId ? null : current);
      setAssetDeleteTarget(null);
      void refreshFolders();
      showToast('素材已删除', 'success');
    } catch (error) {
      if (error.name !== 'AbortError') showToast(error.message);
      if (error.code === 'REVISION_CONFLICT') {
        setAssetDeleteTarget(null);
        void handleOpenFolder(activeFolder);
      }
    } finally {
      mutationPending.current = false;
      setDeletingAsset(false);
    }
  };

  const handleEdit = folder => {
    setRenameTarget(folder);
    setRenameValue(folder.name);
  };

  const handleRename = async () => {
    const name = renameValue.trim();
    if (!renameTarget || !name || mutationPending.current) return;
    mutationPending.current = true;
    try {
      const updated = await apiUpdateLiveMaterialGroup(renameTarget.id, { name, revision: renameTarget.revision });
      const update = folder => folder.id === updated.groupId ? { ...folder, ...updated } : folder;
      setFolders(current => current.map(update));
      setVirtualFolders(current => current.map(update));
      setActiveFolder(current => current ? update(current) : current);
      setRenameTarget(null);
      setRenameValue('');
    } catch (error) {
      if (getBadRequestDetail(error)) setNotice({ title: '重命名失败', message: error.message });
      else if (error.name !== 'AbortError') showToast(error.message);
      if (error.code === 'REVISION_CONFLICT') {
        setRenameTarget(null);
        void refreshFolders();
      }
    } finally {
      mutationPending.current = false;
    }
  };

  const handleDelete = folder => setDeleteTarget(folder);
  const handleConfirmDelete = async () => {
    if (!deleteTarget || mutationPending.current) return;
    mutationPending.current = true;
    try {
      await apiDeleteLiveMaterialGroup(deleteTarget.id, { revision: deleteTarget.revision });
      const remove = current => current.filter(folder => folder.id !== deleteTarget.id);
      setFolders(remove);
      setVirtualFolders(remove);
      setDeleteTarget(null);
    } catch (error) {
      if (getBadRequestDetail(error)) setNotice({ title: '删除失败', message: error.message });
      else if (error.name !== 'AbortError') showToast(error.message);
      if (error.code === 'REVISION_CONFLICT') {
        setDeleteTarget(null);
        void refreshFolders();
      }
    } finally {
      mutationPending.current = false;
    }
  };

  const handleCloseLiveMaterialModal = () => {
    setLiveMaterialModalOpen(false);
    void refreshFolders();
  };

  const handleOpenCreateVirtualGroup = () => {
    setRenameTarget(null);
    setRenameValue('');
    setCreateVirtualGroupOpen(true);
  };

  const handleCreateVirtualGroup = async () => {
    const name = renameValue.trim();
    if (!name || mutationPending.current) return;
    mutationPending.current = true;
    setCreatingVirtualGroup(true);
    try {
      const group = await createReadyAigcMaterialGroup(name);
      const folder = mapGroupToFolder(group);
      setVirtualFolders(current => [folder, ...current.filter(item => item.id !== folder.id)]);
      setCreateVirtualGroupOpen(false);
      setRenameValue('');
    } catch (error) {
      if (getBadRequestDetail(error)) setNotice({ title: '新建失败', message: error.message });
      else if (error.name !== 'AbortError') showToast(error.message);
    } finally {
      mutationPending.current = false;
      setCreatingVirtualGroup(false);
    }
  };

  return (
    <section className="flex min-h-0 flex-1 flex-col overflow-hidden" aria-label="seedance认证素材库">
      <div className="flex h-[48px] shrink-0 items-start justify-between px-[24px]">
        <Tabs options={SUB_TABS} value={activeTab} onChange={handleTabChange} variant="plain-ghost" gap="24px" />
      </div>
      {activeFolder ? (
        <>
          <SeedanceFolderDetail
            folder={activeFolder}
            assets={folderAssets}
            loading={folderAssetsLoading}
            error={folderReadError}
            onRetry={() => handleOpenFolder(activeFolder)}
            uploading={uploading}
            onBack={handleBackToFolders}
            onUpload={handleUploadAssets}
            onSelectFromLibrary={() => setAssetPickerOpen(true)}
            onPreview={handlePreview}
            onDelete={asset => { if (asset.materialId) setAssetDeleteTarget(asset); }}
          />
        </>
      ) : activeTab === 'real' ? (
        foldersLoading ? <div role="status" aria-label="真人人像列表加载中" className="flex min-h-0 flex-1 items-center justify-center"><DotsLoading size={5} color="#2DC3E1" gap={4} /></div> : <AssetFolderGrid className="min-h-0 flex-1 content-start overflow-y-auto px-[24px] py-[6px]">
          <CreateCard label="录入新的真人" onClick={() => setLiveMaterialModalOpen(true)} className="max-w-[270px]" />
          {folders.map((folder) => (
            <SeedanceFolderCard
              key={folder.id}
              {...folder}
              onOpen={() => handleOpenFolder(folder)}
              onEdit={() => handleEdit(folder)}
              onDelete={() => handleDelete(folder)}
            />
          ))}
        </AssetFolderGrid>
      ) : (
        foldersLoading ? <div role="status" aria-label="虚拟人像列表加载中" className="flex min-h-0 flex-1 items-center justify-center"><DotsLoading size={5} color="#2DC3E1" gap={4} /></div> : <AssetFolderGrid className="min-h-0 flex-1 content-start overflow-y-auto px-[24px] py-[6px]">
          <AddVirtualGroupCard onClick={handleOpenCreateVirtualGroup} />
          {virtualFolders.map((folder) => (
            <SeedanceFolderCard
              key={folder.id}
              {...folder}
              onOpen={() => handleOpenFolder(folder)}
              onEdit={() => handleEdit(folder)}
              onDelete={() => handleDelete(folder)}
            />
          ))}
        </AssetFolderGrid>
      )}

      {(renameTarget || createVirtualGroupOpen) && (
        <AssetsProjectRenameModal
          value={renameValue}
          onChange={setRenameValue}
          title={createVirtualGroupOpen ? '新建素材组' : '重命名'}
          nameLabel={createVirtualGroupOpen ? '素材组名称' : '项目名称'}
          confirming={createVirtualGroupOpen && creatingVirtualGroup}
          onConfirm={createVirtualGroupOpen ? handleCreateVirtualGroup : handleRename}
          onClose={() => {
            setRenameTarget(null);
            setCreateVirtualGroupOpen(false);
            setRenameValue('');
          }}
        />
      )}

      {deleteTarget && (
        <ConfirmDialog
          title="确定要删除吗？"
          description={`「${deleteTarget.name}」将被永久删除，无法恢复。`}
          confirmText="删除"
          onConfirm={handleConfirmDelete}
          onCancel={() => setDeleteTarget(null)}
        />
      )}

      {notice !== null && (
        <ConfirmDialog
          title={notice.title}
          description={notice.message}
          confirmText="确认"
          showCancel={false}
          onConfirm={() => setNotice(null)}
          onCancel={() => setNotice(null)}
          zIndex={12000}
        />
      )}

      {assetDeleteTarget && (
        <ConfirmDialog
          title="确认删除"
          description={`「${assetDeleteTarget.name || '该素材'}」删除后无法恢复，确定要删除吗？`}
          confirmText={deletingAsset ? '删除中...' : '删除'}
          onConfirm={handleConfirmDeleteAsset}
          onCancel={() => { if (!deletingAsset) setAssetDeleteTarget(null); }}
          zIndex={2100}
        />
      )}

      <CreationLiveMaterialModal
        open={liveMaterialModalOpen}
        qrOnly
        onClose={handleCloseLiveMaterialModal}
      />
      <SeedanceResolutionDialog open={resolutionDialogOpen} onClose={() => setResolutionDialogOpen(false)} />
      <SeedanceAssetPreviewModal asset={previewAsset} onClose={() => setPreviewAsset(null)} />
      <AssetPickerModal
        open={assetPickerOpen}
        accept="media"
        selectionMode="multiple"
        onClose={() => setAssetPickerOpen(false)}
        onConfirm={handleSelectLibraryAssets}
      />
    </section>
  );
}
