/**
 * 画布资产详情：复用创作详情组件与云端图片编辑保存流程。
 * 只编排详情读取和收藏；下载、删除交回画布资产库。
 */
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import AssetCardCreativeDetail from './AssetCardCreativeDetail';
import CreationAudioDetailModal from '../creation/CreationAudioDetailModal';
import { useCreationModelName } from '../../hooks/useCreationModelName';
import useLocalImageEdits from '../../hooks/useLocalImageEdits';
import { canvasAssetLibrary } from '../../api/CanvasAssetLibrary';
import { normalizeHistoryVoiceSnapshot } from '../../api/PersonalAssetsV1';
import { normalizeAudioAssetDetail } from '../../utils/creationAudioDetailAdapter';
import { mergeCreationVideoDetail } from '../../utils/creationDetailAdapter';
import { showGlobalToast } from '../../stores/toastStore';
import { canvasLibraryAudioUrl } from './CanvasLibraryItems';

export default function CanvasLibraryDetail({ entry, onClose, onDownload, onDelete, onChanged, historyMode = false, onAddToCanvas }) {
  const [libraryAsset, setAsset] = useState(entry.asset || {});
  const asset = historyMode ? entry.asset : libraryAsset;
  const saving = useRef(false);
  const active = useRef(true);
  const version = useRef(0);
  const assetId = entry.asset_id ?? entry.asset?.id;
  const edits = useLocalImageEdits(`creation:${assetId}`);
  useEffect(() => {
    if (historyMode) return undefined;
    active.current = true;
    let cancelled = false;
    const requestedVersion = version.current;
    canvasAssetLibrary.detail(entry).then((detail) => {
      if (!cancelled && requestedVersion === version.current) setAsset((current) => ({ ...current, ...detail }));
    }).catch((error) => { if (!cancelled) showGlobalToast(error.message, 'error'); });
    return () => { cancelled = true; active.current = false; };
  }, [entry, historyMode]);

  async function favorite() {
    if (saving.current) return;
    saving.current = true;
    version.current += 1;
    const next = !(asset.is_starred ?? asset.is_favorite);
    try {
      if (historyMode) return;
      await canvasAssetLibrary.favorite(entry, next);
      if (active.current) setAsset((current) => ({ ...current, is_starred: next }));
      onChanged();
    } catch (error) {
      showGlobalToast(error.message || '收藏失败，请重试', 'error');
    } finally { saving.current = false; }
  }

  const type = String(asset.media_type || asset.asset_type || entry.asset?.media_type || '').split('/')[0];
  const snapshot = historyMode ? asset.sourceSnapshot : null;
  const model = useCreationModelName(snapshot?.modelRef, type);
  const unavailable = ['trashed', 'forbidden', 'missing', 'unavailable'].includes(asset.availability);
  if (unavailable) return createPortal(
    <div role="dialog" aria-modal="true" aria-label="素材不可用" className="fixed inset-0 z-[2200] flex items-center justify-center bg-black/70"><div className="rounded-[12px] bg-[#1A1A1A] p-[24px] text-text-primary"><p>素材不可用或没有访问权限</p><button className="mt-[16px] underline" onClick={onClose}>关闭</button></div></div>,
    document.body,
  );

  const shared = { onClose, onDownload, onDelete, showEditActions: false, historyMode, onAddToCanvas };
  if (type === 'audio') {
    const detail = historyMode ? {
      assetId, model, prompt: asset.prompt, createdAt: asset.createdAt, voiceId: snapshot?.voiceRef,
      voiceSnapshot: normalizeHistoryVoiceSnapshot(snapshot?.voiceSnapshot),
      taskId: snapshot?.kind === 'tts' ? entry.taskId : undefined,
    } : normalizeAudioAssetDetail(asset);
    return createPortal(
      <CreationAudioDetailModal {...detail} {...shared} audioUrl={canvasLibraryAudioUrl(asset)} />,
      document.body,
    );
  }

  let metadata = asset.metadata_json || asset.metadata || {};
  if (typeof metadata === 'string') { try { metadata = JSON.parse(metadata) || {}; } catch { metadata = {}; } }
  const originalUrl = asset.original_url || asset.originalUrl || asset.file_url || asset.fileUrl || asset.source_url || asset.url;
  const card = {
    ...metadata, ...asset, id: assetId, backendId: assetId, creationAssetId: assetId, type,
    imageUrl: asset.preview_url || asset.previewUrl || originalUrl, originalUrl,
    videoUrl: historyMode ? asset.preview_url : asset.video_url || asset.videoUrl || originalUrl || asset.preview_url,
    posterUrl: asset.poster_url || asset.posterUrl || asset.thumbnail_url,
    prompt: asset.input_prompt ?? asset.prompt ?? metadata.prompt,
    createdAt: asset.created_at || asset.createdAt,
    refImages: asset.refImages || metadata.refImages,
    ...(historyMode && { model, sceneKey: snapshot?.sceneKey }),
  };
  const starred = Boolean(asset.is_starred ?? asset.is_favorite);
  return createPortal(
    <AssetCardCreativeDetail {...shared} asset={type === 'video' && !historyMode ? mergeCreationVideoDetail(card, asset) : card}
      url={card.imageUrl} starred={starred} onFavorite={favorite} showFavorite={false} onCreateImage={historyMode ? undefined : edits.save} />,
    document.body,
  );
}
