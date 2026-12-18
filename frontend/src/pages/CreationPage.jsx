/**
 * @file CreationPage.jsx
 * @structure-index
 *
 * ─── 页面编排 ──────────────────────────────────────────────
 *   工作台 Tab 与账号入口 L57
 *   历史、账号模型目录、任务、批量动作与短期预览 L62–L184
 *   二次编辑与引用回填 L185–L255
 *   工作区、详情和保存目录弹窗 L257
 *
 * ─── 依赖边界 ──────────────────────────────────────────────
 *   useWorkbenchHistory 管理历史分页、重签及回填。
 *   useCreationGeneration 管理单次提交、原任务查询及按账号续查。
 *   CreationInputCard 管理动态能力、草稿、本地预览及提交前校验。
 *
 * ─── 更新记录 ──────────────────────────────────────────────
 *   2026-12-02  W4 使用 Mio 直连、原创作网格与详情参考重签。
 *   2026-12-09  现有图片目录的智能超清场景透传至详情 L269。
 *   2026-12-10  扩图场景沿同一网格透传至图片详情。
 *   2026-12-11  图片目录场景沿工作台网格交给已有详情工具 L269。
 *   2026-12-16  回填沿用结果自带的预览字段，草稿只保存引用身份。
 *   2026-12-18  视频超清沿原视频任务续查，成片和抽帧分别进入对应历史。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { apiClearAssetHistory, apiDeleteAssetHistory } from '../api/assets.js';
import { getAuthRequestSignal } from '../api/request.js';
import { apiReadEditedImage, normalizeEditedImage } from '../api/ImageEdit.js';
import { bindImageEditResult } from '../api/ImageEditSave.js';
import { resolveCompletedVideoEdit, submitVideoEdit } from '../api/VideoEdit.js';
import { useCreationStore } from '../stores/creationStore.js';
import { submitWorkbenchUpscale } from '../stores/videoEditStore.js';
import { listAcceptedWorkbenchImageEdits, settleAcceptedWorkbenchImageEdit } from '../stores/ImageEditSubmissionJournal.js';
import { showGlobalToast } from '../stores/toastStore.js';
import useAssetDownloads from '../hooks/useAssetDownloads.js';
import AssetDownloadProgress from '../components/assets/AssetDownloadProgress';
import useAssetSessionGeneration from '../components/assets/useAssetSessionGeneration';
import CreationWorkspace from '../components/creation/CreationWorkspace';
import CreationInputCard from '../components/creation/CreationInputCard';
import CreationPageOverlays from '../components/creation/CreationPageOverlays';
import WorkbenchSaveDialog from '../components/creation/WorkbenchSaveDialog';
import { useCreationGeneration } from '../components/creation/useCreationGeneration';
import { useWorkbenchHistory } from '../components/creation/useWorkbenchHistory';
import { useWorkbenchModelDirectory } from '../components/creation/useWorkbenchModels';
import { VideoEditSubmissionContext } from '../components/video-edit/VideoEditSubmissionContext';

const FONT = "'AlibabaPuHuiTi_2_55_Regular','Alibaba_PuHuiTi_2.0',system-ui,sans-serif";
const FONT_MEDIUM = "'AlibabaPuHuiTi_2_65_Medium','Alibaba_PuHuiTi_2.0',system-ui,sans-serif";
const TABS = { image: 'image', video: 'video', dubbing: 'audio' };
const notify = (kind, message) => showGlobalToast(message, kind);

function tabFromLocation() {
  const tab = new URLSearchParams(window.location.search).get('tab');
  return tab && Object.hasOwn(TABS, tab) ? tab : 'image';
}
function historySource(historyId) { return { kind: 'generation_history', historyId }; }

export default function CreationPage(props) {
  const session = useAssetSessionGeneration();
  return <AccountCreationPage key={session} {...props} />;
}

function AccountCreationPage({ isLoggedIn, ownerId, onLoginClick, apiConfigured, onShowNoModelNotice }) {
  const [tab, setTab] = useState(tabFromLocation);
  const [batchMode, setBatchMode] = useState(false);
  const [selected, setSelected] = useState(new Set());
  const [confirmation, setConfirmation] = useState(null);
  const [saveCard, setSaveCard] = useState(null);
  const [detail, setDetail] = useState(null);
  const [editResult, setEditResult] = useState(null);
  const [confirming, setConfirming] = useState(false);
  const actionLock = useRef(false);
  const videoEdits = useRef(new Set());
  const lifetime = useRef(null);
  const detailRequest = useRef(null);
  const mediaType = TABS[tab];
  const modelDirectory = useWorkbenchModelDirectory(tab, Boolean(isLoggedIn && ownerId));
  const history = useWorkbenchHistory({ userId: ownerId, mediaType, report: notify, models: modelDirectory.models });
  const onEdited = async (job, signal) => {
    if (job.edit.kind === 'image') {
      const { assetId } = job.outputs.find(output => output.assetId);
      const image = await apiReadEditedImage(assetId, { historyOnly: true, signal });
      signal.throwIfAborted();
      history.refresh();
      return normalizeEditedImage({ ...image, edit_type: 'image_edit', edit_mode: job.edit.mode, source_asset_id: job.edit.sourceId });
    }
    const result = await resolveCompletedVideoEdit(job, job.edit.mode, { signal });
    signal.throwIfAborted();
    setEditResult({ ...result, type: ['frame_extract', 'last_frame'].includes(job.edit.mode) ? 'image' : 'video' });
    return result;
  };
  const generation = useCreationGeneration({
    userId: ownerId, onPublished: history.notifyPublished, onEdited, onReport: notify,
    listImageEdits: listAcceptedWorkbenchImageEdits, settleImageEdit: settleAcceptedWorkbenchImageEdit,
  });
  const downloads = useAssetDownloads(ownerId);
  const refresh = history.refresh;
  useEffect(() => {
    const refreshSavedVideo = ({ detail }) => {
      if (detail.ownerId === ownerId && detail.type === mediaType) refresh();
    };
    window.addEventListener('miioo:video-edit-saved', refreshSavedVideo);
    return () => window.removeEventListener('miioo:video-edit-saved', refreshSavedVideo);
  }, [ownerId, mediaType, refresh]);
  const tabJobs = generation.jobs.filter(job => (job.type === mediaType || job.edit?.kind === mediaType) && !['completed', 'ready', 'succeeded'].includes(job.status));
  const activeAudio = generation.jobs.find(job => job.type === 'audio' && job.active && !job.cancelRequested);

  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = getAuthRequestSignal(controller.signal);
    useCreationStore.getState().setAccount(ownerId);
    const onLocation = () => {
      const next = tabFromLocation();
      setTab(next);
      setSelected(new Set());
      setBatchMode(false);
    };
    window.addEventListener('popstate', onLocation);
    return () => {
      window.removeEventListener('popstate', onLocation);
      controller.abort();
      detailRequest.current?.abort();
    };
  }, [ownerId]);

  const cancelBatch = () => { setBatchMode(false); setSelected(new Set()); };
  const changeTab = next => {
    if (!Object.hasOwn(TABS, next) || next === tab) return;
    history.clearPrefill();
    detailRequest.current?.abort();
    setDetail(null);
    cancelBatch();
    setTab(next);
  };
  const runConfirmation = async () => {
    const signal = lifetime.current;
    if (!confirmation || !signal || actionLock.current) return;
    actionLock.current = true;
    setConfirming(true);
    try {
      if (confirmation.kind === 'clear') {
        const { clearedCount } = await apiClearAssetHistory({ requestId: confirmation.requestId, mediaType: confirmation.mediaType, signal });
        signal.throwIfAborted();
        history.suppress(history.cards.filter(card => card.mediaType === confirmation.mediaType).map(card => card.historyId));
        notify('success', `已将 ${clearedCount} 条历史移入回收站`);
      } else {
        const ids = confirmation.historyIds;
        for (let offset = 0; offset < ids.length; offset += 200) {
          const chunk = ids.slice(offset, offset + 200);
          await apiDeleteAssetHistory({ historyIds: chunk, requestId: confirmation.requestIds[offset / 200], signal });
          signal.throwIfAborted();
          history.suppress(chunk);
        }
        notify('success', '已将所选历史移入回收站');
      }
      history.refresh();
      setConfirmation(null);
      setDetail(null);
      cancelBatch();
    } catch (error) { if (!signal.aborted) notify('error', error.message); }
    finally { actionLock.current = false; if (!signal.aborted) setConfirming(false); }
  };
  const askDelete = ids => {
    if (!ids.length || !ownerId) return;
    setConfirmation({ kind: 'delete', historyIds: ids, requestIds: Array.from({ length: Math.ceil(ids.length / 200) }, () => crypto.randomUUID()) });
  };
  const openCard = async card => {
    detailRequest.current?.abort();
    const controller = new AbortController();
    detailRequest.current = controller;
    const signal = getAuthRequestSignal(controller.signal);
    try {
      const next = await history.refreshCard(card, signal, { includeReferences: true });
      signal.throwIfAborted();
      if (card.mediaType !== 'image') setDetail(next);
      return next;
    } catch (error) {
      if (!signal.aborted) notify('error', error.message);
      return null;
    }
  };
  const closeDetail = () => {
    detailRequest.current?.abort();
    setDetail(null);
  };
  const makeImageEditAction = card => Object.assign(() => {}, {
    scope: `workbench:owner:${encodeURIComponent(ownerId)}:${card.assetId}`,
    destinationScope: 'workbench',
    onAccepted: (job, journal) => generation.rememberEdit('image', job, { kind: 'image', mode: journal.mode, sourceId: journal.sourceId, journal }),
    pending: async ({ accepted, image, mode, destination, sourceId, journal }) => {
      const signal = lifetime.current;
      if (accepted) return generation.followEdit('image', accepted, { kind: 'image', mode, sourceId, journal });
      const result = await bindImageEditResult(image, destination, { signal });
      signal.throwIfAborted();
      setEditResult({ ...result, type: 'image' });
      return result;
    },
  });
  const runVideoEdit = async (source, options, onStarted) => {
    const signal = lifetime.current;
    const key = source.assetId + ':' + options.mode;
    if (!signal || videoEdits.current.has(key)) return;
    const upscale = options.mode === 'upscale';
    if (upscale && generation.jobs.some(job => job.edit?.mode === options.mode && job.edit.sourceId === source.assetId
      && (job.active || job.recoverable || job.status === 'unknown'))) {
      notify('info', '这段视频有待确认的超清任务，请先查看原任务');
      return;
    }
    videoEdits.current.add(key);
    try {
      const accepted = upscale
        ? await submitWorkbenchUpscale(ownerId, source, options, signal)
        : await submitVideoEdit(source, options, { signal });
      signal.throwIfAborted();
      onStarted?.();
      const result = await generation.followEdit(upscale ? 'video' : 'media', accepted, { kind: 'video', mode: options.mode, sourceId: source.assetId });
      signal.throwIfAborted();
      notify('success', upscale ? '超清视频已登记' : options.mode === 'trim' ? '视频片段已登记' : '抽帧图片已登记');
      return result;
    } catch (error) {
      if (!signal.aborted) notify('error', error.message);
      if (upscale) throw error;
    } finally { videoEdits.current.delete(key); }
  };
  const useAsReference = async card => {
    const signal = lifetime.current;
    if (!signal) return;
    try {
      if (card.mediaType === 'video') {
        const result = await runVideoEdit(card, { mode: 'last_frame' });
        if (!result || signal.aborted) return;
        setEditResult(null);
        history.setPrefill({
          type: 'video', append: true, frame: true,
          references: [{ _uid: crypto.randomUUID(), assetId: result.asset_id, originalUrl: result.original_url,
            thumbnailUrl: result.thumbnailUrl,
            contentType: result.contentType, size: result.size, mediaType: 'image', name: '原视频尾帧', slot: 'firstFrame', available: true }],
        });
      } else {
        const item = await history.refreshCard(card, signal);
        signal.throwIfAborted();
        history.setPrefill({
          type: 'image', append: true,
          references: [{ _uid: crypto.randomUUID(), assetId: item.assetId, originalUrl: item.originalUrl,
            thumbnailUrl: item.thumbnailUrl,
            size: item.preview?.size, mediaType: 'image', name: item.displayName, available: true }],
        });
      }
    } catch (error) { if (!signal.aborted) notify('error', error.message); }
  };
  const downloadCard = card => { void downloads.start({ source: historySource(card.historyId) }); };
  const reeditCard = card => {
    closeDetail();
    void history.reedit(card);
  };
  const reportEdit = useCallback(() => setEditResult(null), []);

  return <>
    <CreationWorkspace loggedIn={Boolean(isLoggedIn && ownerId)} tab={tab} onLoginClick={onLoginClick}
      toolbar={{
        onTabChange: changeTab, batchMode, selectedCount: selected.size, font: FONT, fontMedium: FONT_MEDIUM,
        onEnterBatch: () => { if (ownerId) setBatchMode(true); }, onCancelBatch: cancelBatch,
        onSelectAll: () => setSelected(new Set(history.cards.filter(card => card.available).map(card => card.historyId))),
        onDelete: () => askDelete([...selected]),
        onDownload: () => { if (selected.size) void downloads.start({ items: [...selected].map(historySource) }); },
        onClearHistory: () => { if (ownerId) setConfirmation({ kind: 'clear', mediaType, requestId: crypto.randomUUID() }); },
      }}
      grid={{
        cards: history.cards, groups: history.groups, loading: history.loading, loadingError: history.error, hasMore: Boolean(history.nextCursor),
        imageEditScenes: modelDirectory.scenes,
        jobs: tabJobs, submitting: generation.submitting === mediaType, onJobAction: generation.control,
        onLoadMore: history.loadMore, onRetry: history.retry, batchMode, selected,
        onToggleSelect: id => setSelected(previous => {
          const next = new Set(previous);
          if (next.has(id)) next.delete(id); else next.add(id);
          return next;
        }),
        onOpen: openCard, onCloseDetail: closeDetail, onDelete: card => askDelete([card.historyId]), onSave: setSaveCard,
        onDownload: downloadCard, onReedit: reeditCard, onUseAsReference: useAsReference, makeImageEditAction,
      }}
      renderInput={(expanded, setExpanded) => <CreationInputCard key={tab} genType={tab} onGenTypeChange={changeTab} modelDirectory={modelDirectory}
        submitting={generation.submitting === mediaType}
        activeAudioJob={tab === 'dubbing' ? activeAudio : undefined}
        onCancelGeneration={job => generation.control(job, 'cancel')}
        cloneJobs={generation.jobs.filter(job => job.type === 'clone')} onRecoverClone={job => generation.control(job, 'recover')}
        onSubmit={generation.submit} showToast={notify}
        prefill={history.prefill?.type === mediaType ? history.prefill : null} loadingPrefill={history.loadingPrefill}
        apiConfigured={apiConfigured} onShowNoModelNotice={onShowNoModelNotice}
        dubbingParamsExpanded={expanded} onDubbingParamsExpandedChange={setExpanded} />}
    />
    <VideoEditSubmissionContext.Provider value={runVideoEdit}>
      <CreationPageOverlays
        batchDeleteConfirm={confirmation?.kind === 'delete'} clearHistoryConfirm={confirmation?.kind === 'clear'}
        confirmationBusy={confirming} editResult={editResult} onEditResultClose={reportEdit}
        onEditResultUse={result => {
          const to = result.type === 'image' ? 'image' : 'video';
          if (to !== tab) changeTab(to);
          history.setPrefill({ type: result.type, append: true,
            references: [{ _uid: crypto.randomUUID(), assetId: result.creationAssetId ?? result.asset_id, mediaType: result.type,
              thumbnailUrl: result.thumbnailUrl, posterUrl: result.posterUrl, previewVideoUrl: result.previewVideoUrl,
              name: '编辑结果', originalUrl: result.originalUrl ?? result.original_url ?? result.video_url, available: true }] });
          setEditResult(null);
        }}
        clearHistoryDescription="本页当前类型的创作历史将移入回收站，可在 30 天内恢复。"
        onBatchDeleteConfirm={runConfirmation} onClearHistoryConfirm={runConfirmation}
        onBatchDeleteCancel={() => setConfirmation(null)} onClearHistoryCancel={() => setConfirmation(null)}
        videoDetail={detail?.mediaType === 'video' ? detail : null} audioDetail={detail?.mediaType === 'audio' ? detail : null}
        onVideoDetailClose={closeDetail} onAudioDetailClose={closeDetail}
        onVideoDetailDownload={() => downloadCard(detail)} onAudioDetailDownload={() => downloadCard(detail)}
        onVideoDetailDelete={() => askDelete([detail.historyId])} onAudioDetailDelete={() => askDelete([detail.historyId])}
        onVideoDetailFavorite={() => setSaveCard(detail)} onAudioDetailFavorite={() => setSaveCard(detail)}
        onAudioDetailReedit={() => reeditCard(detail)}
      />
    </VideoEditSubmissionContext.Provider>
    {saveCard && <WorkbenchSaveDialog key={saveCard.historyId} historyId={saveCard.historyId}
      onClose={() => setSaveCard(null)} onSaved={() => { setSaveCard(null); notify('success', '已保存到我的资产'); }} />}
    <AssetDownloadProgress state={downloads.state} onDismiss={downloads.dismiss} onSave={downloads.save} onRetry={downloads.retry} />
  </>;
}
