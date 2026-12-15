/**
 * 结构索引（2026-12-15）
 * 导入与常量：L12–L38；素材归一化：L40–L84；页面入口与数据恢复：L86–L219；视图编排：L221–L287。
 * 2026-10-29 导出弹窗关闭仅收起，不触发页面返回。
 * 2026-10-30 素材箱保留完整小图候选链；原始媒体仅用于兜底与实际剪辑。
 * 保留原文件身份与导出来源；中央视频优先轻量预览，图片使用原图。
 * 页面仅负责加载、草稿恢复和面板编排；媒体鉴权由 API 与播放 Hook 承担。
 * 2026-12-09 定稿素材按草稿分集读取；独立链接仅有草稿编号时先读取归属。
 * 2026-12-15 分别保留原件与下载地址，剪辑视频优先使用原件。
 * 2026-12-15 剪辑页共享视频签名，切换会话、工程或移除素材时清理。
 */
import { useCallback, useEffect, useState } from 'react';
import { apiGetComposition, apiGetCompositions } from '../api/compositions';
import { apiGetSessionIdentity } from '../api/auth';
import { getAuthSessionUserId, setAuthSession } from '../api/request';
import { createCompositionVideoSources } from '../api/CompositionPreview';
import useAssetSessionGeneration from '../components/assets/useAssetSessionGeneration';
import { CompositionVideoSources } from '../components/compositionEditor/UseVideoPreview';
import { clearVideoFilmstrips } from '../components/compositionEditor/UseVideoFilmstrip';
import { getErrorMessage } from '../api/error';
import { normalizeImageUrl } from '../utils/imageUrl';
import { compositionAssetCoverUrls } from '../utils/CompositionAssetCover';
import { compositionMediaSource } from '../utils/CompositionMediaSource';
import { resolveFinalizedStoryboardAssets, getFinalizedStoryboardMedia, getMissingCompositionAssets, selectFinalizedStoryboardAssets } from '../utils/FinalizedStoryboardAssets';
import { useCompositionEditorStore } from '../stores/compositionEditorStore';
import EditorHeader from '../components/compositionEditor/EditorHeader';
import AssetLibraryPanel from '../components/compositionEditor/AssetLibraryPanel';
import PreviewCanvas from '../components/compositionEditor/PreviewCanvas';
import TimelineBar from '../components/compositionEditor/TimelineBar';
import PropsPanel from '../components/compositionEditor/PropsPanel';
import ExportModal from '../components/compositionEditor/ExportModal';
import WorkspaceHeader from '../components/compositionEditor/WorkspaceHeader';
import ResizableWorkspace from '../components/compositionEditor/ResizableWorkspace';
import { Button } from '../components/ui';
import ConfirmDialog from '../components/ConfirmDialog';
import CompositionJianyingButton from '../components/compositionEditor/CompositionJianyingButton';

const FONT = "'AlibabaPuHuiTi 2_55 Regular','Alibaba PuHuiTi 2.0',system-ui,sans-serif";

/**
 * 把后端资产原始项归一化为剪辑台所需的视图模型。
 * 说明：assets.js 的 normalizeAsset 未对外导出，且项目资产分页接口对主体类素材
 * 返回的是「聚合卡片」（缺 asset_type / duration），无法满足剪辑台按独立素材上时间线
 * 的需求，故在此按统一口径做一次轻量归一化，回退顺序固定、可复查。
 */
function toEditorAsset(item) {
  const meta = item.metadata_json || {};
  const assetType = item.asset_type || item.type || '';
  const isVideo = assetType === 'video';
  const coverUrls = compositionAssetCoverUrls(item);
  const thumbnail = coverUrls[0] || null;
  const fileUrl = compositionMediaSource(item) || null;
  const rawDuration = meta.duration ?? item.duration;
  return {
    id: item.id,
    manuallyAdded: item.manuallyAdded === true,
    type: assetType,
    asset_type: assetType,
    name: item.name || '',
    // prompt 仅供素材面板关键词搜索（与后端搜索口径 name OR prompt 对齐）
    prompt: item.prompt || '',
    // url 仅承接缩略图，杜绝把视频地址塞进 <img>
    url: thumbnail,
    originalUrl: item.originalUrl || item.original_url || null,
    fileUrl,
    videoUrl: isVideo ? fileUrl : null,
    videoSource: item.videoSource,
    downloadUrl: normalizeImageUrl(item.download_url || item.downloadUrl || item.file_url) || null,
    posterUrl: isVideo ? (normalizeImageUrl(item.poster_url || item.posterUrl || meta.poster_url) || thumbnail) : null,
    thumbnailUrl: thumbnail,
    coverUrls,
    duration: rawDuration && Number(rawDuration) > 0 ? Number(rawDuration) : null,
    ratio: item.ratio || meta.ratio || '',
    resolution: item.resolution || meta.resolution || '',
    category: item.category || '',
    shot_number: meta.shot_number ?? null,
    storyboard_id: meta.storyboard_id ?? null,
    storyboardMediaUrl: meta.storyboard_media_url ?? null,
    episode_number: meta.episode_number ?? null,
    is_primary: item.is_primary ?? false,
    scope: item.scope || 'personal',
    createdAt: item.created_at || '',
  };
}

export default function CompositionEditorPage({ embedded = false, projectId: suppliedProjectId, compId: suppliedCompId, projectName, episodes = [], initialEpisode, onBack, showToast } = {}) {
  const [query] = useState(() => new URLSearchParams(window.location.search));
  const projectId = suppliedProjectId || query.get('project_id');
  const compId = suppliedCompId || query.get('comp_id') || undefined;
  const requestedEpisodeId = initialEpisode?.id || query.get('episode_id') || undefined;
  const generation = useAssetSessionGeneration();
  const editorKey = JSON.stringify([generation, projectId, compId, requestedEpisodeId]);
  const [loadedEditor, setEditor] = useState(null);
  const editor = loadedEditor?.key === editorKey ? loadedEditor : null;
  const initialized = editor?.status === 'ready';

  const init = useCompositionEditorStore((s) => s.init);
  const loadAlbum = useCompositionEditorStore((s) => s.loadAlbum);
  const isLoaded = useCompositionEditorStore((s) => s.loaded);
  const exportState = useCompositionEditorStore((s) => s.exportState);
  const exportModalOpen = useCompositionEditorStore((s) => s.exportModalOpen);
  const storeAlbum = useCompositionEditorStore((s) => s.album);
  const [pendingRemoval, setPendingRemoval] = useState(null);
  const addAssets = (items) => {
    editor.sources.add(items);
    useCompositionEditorStore.getState().addLibraryAssets(items);
  };
  const removeAsset = (asset) => {
    useCompositionEditorStore.getState().removeAsset(asset.id);
    setPendingRemoval(null);
  };
  const requestRemoval = (asset) => {
    const count = useCompositionEditorStore.getState().segments.filter((segment) => String(segment.assetId) === String(asset.id)).length;
    if (count) setPendingRemoval({ key: editorKey, asset, count });
    else removeAsset(asset);
  };

  const [album, setAlbum] = useState({ assets: [], finalized: [], loading: false, error: null });
  const draftEpisodeId = requestedEpisodeId || album.episodeId;
  const episode = initialEpisode || episodes.find((item) => item.id === draftEpisodeId) || null;
  const effectiveEpisodeId = episode?.id || draftEpisodeId;

  const fetchAlbum = useCallback(async (episodeId, isCancelled = () => false) => {
    if (!projectId || !episodeId) return [];
    setAlbum({ episodeId, assets: [], finalized: [], loading: true, error: null });
    try {
      const finalized = await getFinalizedStoryboardMedia(projectId, episodeId);
      const { assets, unavailable } = resolveFinalizedStoryboardAssets(finalized);
      const list = [...new Map(assets.map((asset) => [String(asset.id), toEditorAsset(asset)])).values()];
      if (!isCancelled()) setAlbum({ episodeId, assets: list, finalized, loading: false, error: null, warning: unavailable ? `${unavailable} 个定稿素材缺少可用资产关联或媒体地址，暂不可添加；其他素材可正常使用。` : null });
      return list;
    } catch (err) {
      if (!isCancelled()) setAlbum((prev) => ({ ...prev, loading: false, error: getErrorMessage(err, '素材库加载失败') }));
      return [];
    }
  }, [projectId]);

  useEffect(() => {
    if (!projectId) return;
    let cancelled = false;
    let sources;
    let unsubscribe;
    const isCancelled = () => cancelled;
    (async () => {
      try {
        if (!embedded && !getAuthSessionUserId()) {
          const identity = await apiGetSessionIdentity();
          if (cancelled) return;
          if (!identity?.userId) throw new Error('请先登录后打开剪辑草稿');
          setAuthSession(identity);
          // 新登录代次会重新进入本 effect，避免旧代次并行请求草稿。
          return;
        }
        if (!compId && !requestedEpisodeId) throw new Error('请从分集草稿列表进入剪辑');
        const [scopedAssets, compositions] = await Promise.all([
          requestedEpisodeId ? fetchAlbum(requestedEpisodeId, isCancelled) : null,
          compId ? apiGetComposition(projectId, compId).then(composition => [composition])
            : apiGetCompositions(projectId, requestedEpisodeId),
        ]);
        if (cancelled) return;
        const composition = compId ? compositions.find((item) => String(item.id) === String(compId)) : compositions[0];
        if (composition && requestedEpisodeId && composition.episodeId !== requestedEpisodeId) throw new Error('草稿不属于当前分集');
        if (compId && !composition) throw new Error('草稿加载失败或已被删除，请返回列表重试');
        const episodeId = composition?.episodeId || requestedEpisodeId;
        if (!episodeId) throw new Error('草稿缺少分集归属，请返回分集列表新建');
        const assets = scopedAssets ?? await fetchAlbum(episodeId, isCancelled);
        if (cancelled) return;
        const libraryIds = composition?.libraryAssetIds || [];
        const missingAssets = await getMissingCompositionAssets(projectId, composition?.timeline, assets, libraryIds);
        if (cancelled) return;
        const restoredAssets = missingAssets.map(toEditorAsset);
        const byId = new Map([...assets, ...restoredAssets].map((asset) => [String(asset.id), asset]));
        const librarySet = new Set(libraryIds.map(String));
        const allAssets = [
          ...libraryIds.map((id) => byId.get(String(id))).filter(Boolean).map((asset) => ({ ...asset, manuallyAdded: true })),
          ...[...byId.values()].filter((asset) => !librarySet.has(String(asset.id))),
        ];
        const unavailableIds = [...new Set([...libraryIds, ...(composition?.timeline || []).map((item) => item.clip_id)].filter(Boolean).map(String))].filter((id) => !byId.has(id));
        loadAlbum(allAssets);
        setAlbum((previous) => ({
          ...previous,
          assets: allAssets,
          loading: false,
          warning: unavailableIds.length ? `${unavailableIds.length} 个草稿素材暂不可用，引用已保留，请检查素材权限或删除状态。` : previous.warning,
        }));
        useCompositionEditorStore.setState({ compositionId: null, segments: [], playing: false, dirty: false });
        await init({ projectId, compId, episodeId, compositions, isCancelled });
        if (!cancelled) {
          const loadedId = useCompositionEditorStore.getState().compositionId;
          if (!loadedId || (compId && String(loadedId) !== String(compId))) {
            setEditor({ key: editorKey, status: 'failed', message: '草稿加载失败或已被删除，请返回列表重试' });
          } else {
            sources = createCompositionVideoSources(projectId, allAssets, clearVideoFilmstrips);
            // 删除、撤销与重做都会替换素材箱。仅剪掉一段视频时不影响其他引用。
            unsubscribe = useCompositionEditorStore.subscribe((next, before) => {
              if (next.album === before.album) return;
              const retained = new Set(next.album.map(asset => asset.id));
              for (const asset of before.album) {
                if (asset.asset_type === 'video' && !retained.has(asset.id)) {
                  sources.remove(asset.id);
                  clearVideoFilmstrips(asset.id);
                }
              }
            });
            setEditor({ key: editorKey, status: 'ready', sources });
            void useCompositionEditorStore.getState().startExport({ resume: true });
          }
        }
      } catch (err) {
        if (!cancelled) setEditor({ key: editorKey, status: 'failed', message: getErrorMessage(err, '草稿加载失败，请返回列表重试') });
      }
    })();
    return () => {
      cancelled = true;
      unsubscribe?.();
      sources?.dispose();
      clearVideoFilmstrips();
    };
  }, [editorKey, projectId, compId, requestedEpisodeId, embedded, init, fetchAlbum, loadAlbum]);

  if (!projectId) {
    return (
      <div className="bg-neutral-400 h-[100vh] w-screen overflow-clip flex items-center justify-center">
        <div className="bg-surface-card border border-stroke-normal rounded-large px-[32px] py-[32px] flex flex-col items-center gap-[16px]">
          <span className="text-text-primary text-font-size-16 font-font-weight-medium" style={{ fontFamily: FONT }}>
            未指定项目，无法进入剪辑工作台
          </span>
          <button
            type="button"
            onClick={() => window.location.assign('/project')}
            className="flex items-center h-9 shrink-0 rounded-medium px-[16px] gap-[4px] bg-btn-primary-bg-normal hover:bg-btn-primary-bg-hover active:bg-btn-primary-bg-active border border-btn-primary-border cursor-pointer"
          >
            <span className="text-btn-primary-text text-font-size-14 font-font-weight-regular" style={{ fontFamily: FONT }}>
              返回项目
            </span>
          </button>
        </div>
      </div>
    );
  }

  return (
    <div
      className={embedded ? 'absolute inset-0 flex min-h-0 flex-col overflow-hidden' : 'bg-neutral-400 h-[100vh] w-screen overflow-clip flex flex-col [font-synthesis:none] antialiased'}
      style={{ fontFamily: FONT, ...(embedded ? { marginBottom: '24px', marginRight: '32px' } : {}) }}
    >
      <section
        className={embedded ? 'flex min-h-0 flex-1 flex-col gap-[8px] overflow-hidden rounded-[12px] border border-stroke-normal bg-[#060606] px-[16px] pt-[8px] pb-[16px]' : 'flex min-h-0 flex-1 flex-col'}
        style={embedded ? { borderRadius: '12px' } : undefined}
      >
      {embedded ? <WorkspaceHeader projectName={projectName} episode={episode} onBack={onBack} showToast={showToast} ready={initialized && isLoaded}
        exportOptions={<CompositionJianyingButton ready={initialized && isLoaded} />} />
        : <EditorHeader exportOptions={<CompositionJianyingButton ready={initialized && isLoaded} />} />}

      {editor?.status === 'failed' ? (
        <div role="alert" className="flex flex-1 flex-col items-center justify-center gap-[12px] text-text-secondary">
          <span>{editor.message}</span>
          <Button className="cursor-pointer" onClick={onBack || (() => window.location.assign('/project'))}>返回草稿列表</Button>
        </div>
      ) : !initialized || !isLoaded ? (
        <div className="flex-1 flex items-center justify-center">
          <span className="text-text-hint text-font-size-14">正在加载工程…</span>
        </div>
      ) : (
        <CompositionVideoSources.Provider value={editor.sources}>
          <ResizableWorkspace
            assets={<AssetLibraryPanel projectId={projectId}
              albumState={{ ...album, assets: selectFinalizedStoryboardAssets(storeAlbum, album.finalized, effectiveEpisodeId) }}
              onFetch={() => fetchAlbum(effectiveEpisodeId)} onAssetAdded={addAssets} onRemoveAsset={requestRemoval} />}
            preview={<PreviewCanvas />}
            properties={<PropsPanel />}
            timeline={<TimelineBar showToast={showToast} />}
          />
        </CompositionVideoSources.Provider>
      )}
      </section>
      {exportModalOpen && exportState.status !== 'idle' && <ExportModal />}
      {initialized && pendingRemoval?.key === editorKey && <ConfirmDialog
        title="删除素材"
        description={`当前素材「${pendingRemoval.asset.name || '未命名素材'}」已应用到轨道中，共关联 ${pendingRemoval.count} 个片段。删除后，将从素材区移除该素材，并同步删除当前工程所有轨道中的关联片段。资产库原文件和其他草稿不受影响。确定删除吗？`}
        confirmText="删除素材及关联片段"
        onConfirm={() => removeAsset(pendingRemoval.asset)}
        onCancel={() => setPendingRemoval(null)}
      />}
    </div>
  );
}
