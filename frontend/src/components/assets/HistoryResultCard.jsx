import { useAssetAsyncScope } from '../../hooks/useAssetAsyncScope';
import { useCreationModelName } from '../../hooks/useCreationModelName';
import useHistoryMediaEdits from "../../hooks/useHistoryMediaEdits";
import { VideoEditSubmissionContext } from "../video-edit/VideoEditSubmissionContext";
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import AsyncImagePreview from '../AsyncImagePreview';
import CreationAudioDetailModal from '../creation/CreationAudioDetailModal';
import CreationAudioResultCard from '../creation/CreationAudioResultCard';
import RecoverableVideoPreview from '../creation/RecoverableVideoPreview';
import AssetCardCreativeDetail from './AssetCardCreativeDetail';
import AssetMediaCardShell from './AssetMediaCardShell';
import AssetsMoreMenu from './AssetsMoreMenu';
import HistoryCardActions from './HistoryCardActions';

const FONT = "'AlibabaPuHuiTi_2_55_Regular','Alibaba_PuHuiTi_2.0',system-ui,sans-serif";
const DEFAULT_DELETE_COPY = {
  deleteTitle: '确认删除生成历史',
  deleteDescription: '删除后，该生成历史将移入回收站并保留 30 天。',
  deleteConfirmText: '删除',
};

function MediaFallback() {
  return (
    <div style={{ width: '100%', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
      <span style={{ color: '#FFFFFF33', fontSize: '12px', fontFamily: FONT }}>暂无预览</span>
    </div>
  );
}

/**
 * 生成历史与我的资产共用创作结果卡的媒体外壳。
 * 复选框负责批量选择，卡片主体负责打开对应媒体的详情弹窗。
 */
export default function HistoryResultCard({
  item,
  enableEditing = false,
  ownerId,
  api,
  resourceType = 'generation_history',
  showVideoPlayIcon = false,
  selected = false,
  selectionMode = false,
  onToggleSelect,
  onDownload,
  onSaveToAsset,
  onAddToCanvas,
  onDelete,
  extraMenuActions = [],
  deleteActionLabel = '删除',
  deleteTitle = DEFAULT_DELETE_COPY.deleteTitle,
  deleteDescription = DEFAULT_DELETE_COPY.deleteDescription,
  deleteConfirmText = DEFAULT_DELETE_COPY.deleteConfirmText,
}) {
  const [menuActive, setMenuActive] = useState(false);
  const [opened, setOpened] = useState(null);
  const detailOpen = Boolean(opened && opened.asset_id === item.asset_id);
  const edits = useHistoryMediaEdits({ enabled: enableEditing && detailOpen, item, resourceType, ownerId });
  const media = item.media || {};
  const mediaType = String(item.media_type || media.content_type?.split('/')?.[0] || '').toLowerCase();
  const previewUrl = media.preview_url || media.original_url || null;
  const posterUrl = media.poster_url || media.thumbnail_url || '';
  const detail = item.historyDetail;
  const detailMedia = opened?.media || media;
  const detailUrl = detailMedia.preview_url || detailMedia.original_url;
  const model = useCreationModelName(detailOpen ? detail?.modelRef : null, mediaType);
  const capture = useAssetAsyncScope(JSON.stringify([ownerId, item.id, detailOpen]));
  const [resolved, setResolved] = useState(null);
  useEffect(() => {
    if (!detailOpen || !detail?.references?.length) return;
    const ticket = capture();
    api.history.references(item, { signal: ticket.signal }).then(files => {
      if (ticket.isCurrent()) setResolved({ detail, files });
    }, error => {
      if (ticket.isCurrent() && error.name !== 'AbortError') console.warn('历史参考素材读取失败', error.code || error.name);
    }).finally(ticket.release);
    return ticket.cancel;
  }, [api, capture, detail, detailOpen, item]);
  const originalName = item.name || '未命名生成结果';
  const cardLabel = resourceType === 'library_item'
    ? originalName.replace(/\.(?:jpe?g|png|webp|gif|avif|bmp|tiff?|svg|mp4|mov|webm|mkv|avi|m4v|mp3|wav|m4a|aac|ogg|flac|aiff?)$/i, '') || originalName
    : originalName;
  const detailAsset = {
    id: media.id || item.media_id || item.id,
    backendId: item.asset_id || item.creation_asset_id || media.asset_id,
    type: mediaType,
    imageUrl: detailUrl,
    videoUrl: mediaType === 'video' ? detailUrl : undefined,
    posterUrl,
    url: posterUrl || detailUrl,
    originalUrl: detailMedia.original_url || detailUrl,
    downloadUrl: media.original_url || previewUrl,
    ...detail,
    ...(resolved?.detail === detail && resolved?.files),
    prompt: mediaType === 'audio'
      ? item.transcript || media.transcript || detail?.prompt
      : detail?.prompt,
    model,
  };

  function handleOpenDetail() {
    if (selectionMode) { onToggleSelect?.(); return; }
    setResolved(null);
    setOpened(item);
  }

  const renderCard = ({ hovered }) => mediaType === 'audio' ? (
    <CreationAudioResultCard
      id={item.id}
      audioId={media.id}
      playbackKey={`history-${item.id}`}
      status="done"
      audioUrl={previewUrl}
      prompt={cardLabel}
      assetCaption={item.transcript || media.transcript || item.prompt || media.prompt || cardLabel}
      retainUnavailableLayout
      showFavorite={false}
      showSaveToAsset={false}
      showSelection={false}
      actions={null}
      isSelected={selected}
      showSelectionOutline={false}
      height="100%"
    />
  ) : (
    <div
      style={{
        width: '100%',
        height: '100%',
        backgroundColor: hovered ? '#343434' : '#272727',
        transition: 'background-color 0.15s',
        position: 'relative',
      }}
    >
      {mediaType === 'video' && previewUrl ? (
        <RecoverableVideoPreview src={previewUrl} poster={posterUrl} hovered={hovered} objectFit="cover" />
      ) : mediaType === 'image' && previewUrl ? (
        <AsyncImagePreview
          visual
          plain
          src={previewUrl}
          alt={cardLabel}
          imageStyle={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
        />
      ) : (
        <MediaFallback />
      )}
    </div>
  );

  const closeDetail = () => setOpened(null);
  const closeAndDelete = () => {
    setOpened(null);
    onDelete?.();
  };

  return (
    <>
      <AssetMediaCardShell
        showVideoPlayIcon={showVideoPlayIcon && mediaType === 'video'}
        itemLabel={cardLabel}
        style={mediaType === "audio" ? { outline: "none" } : undefined}
        selected={selected}
        onToggleSelect={onToggleSelect}
        onActivate={handleOpenDetail}
        activateLabel={`查看详情：${cardLabel}`}
        activateHasPopup="dialog"
        renderOverlay={({ hovered }) => onSaveToAsset ? (
          <HistoryCardActions visible={hovered} onSave={onSaveToAsset} onAddToCanvas={onAddToCanvas} onDownload={onDownload} onDelete={onDelete}
              deleteTitle={deleteTitle} deleteDescription={deleteDescription} deleteConfirmText={deleteConfirmText} />
        ) : (
          <div
            className="pointer-events-none flex items-center gap-[8px] opacity-0 focus-within:opacity-100 focus-within:pointer-events-auto"
            style={{ position: 'absolute', ...(mediaType === 'audio' ? { bottom: '14px' } : resourceType === 'library_item' ? { bottom: '8px', left: '8px' } : { top: '8px' }), right: '8px', zIndex: menuActive ? 5 : 3, opacity: hovered || menuActive ? 1 : undefined, pointerEvents: hovered || menuActive ? 'auto' : undefined }}
            onClick={(event) => event.stopPropagation()}
            onKeyDown={(event) => event.stopPropagation()}
          >
            {mediaType !== 'audio' && resourceType === 'library_item' && (
              <>
                <span aria-hidden="true" style={{ position: 'absolute', left: '-8px', right: '-8px', bottom: '-8px', height: '72px', borderRadius: '0 0 8px 8px', background: 'linear-gradient(to top, rgba(0,0,0,0.8) 0%, rgba(0,0,0,0.45) 45%, transparent 100%)', pointerEvents: 'none' }} />
                <span title={cardLabel} className="relative ml-[4px] min-w-0 flex-1 truncate text-[14px] leading-[20px] text-white">{cardLabel}</span>
              </>
            )}
            <AssetsMoreMenu
              cardShortcut={resourceType === 'library_item'}
              triggerSize={resourceType === 'library_item' ? '28px' : undefined}
              onDownload={onDownload}
              onDelete={onDelete}
              extraActions={extraMenuActions}
              deleteActionLabel={deleteActionLabel}
              deleteTitle={deleteTitle}
              deleteDescription={deleteDescription}
              deleteConfirmText={deleteConfirmText}
              onActiveChange={setMenuActive}
            />
          </div>
        )}
      >
        {renderCard}
      </AssetMediaCardShell>
      {detailOpen && createPortal(<VideoEditSubmissionContext.Provider value={edits.video || null}>{
        mediaType === 'audio' ? (
          <CreationAudioDetailModal
            audioUrl={detailUrl}
            showEditActions={enableEditing}
            onTrim={edits.audio}
            onSpeed={edits.audio}
            prompt={detailAsset.prompt}
            model={detailAsset.model}
            taskId={detail?.taskId}
            assetId={detail?.assetId}
            voiceId={detail?.voiceId}
            voiceSnapshot={detail?.voiceSnapshot}
            emotion={detail?.emotion}
            speed={detail?.speed}
            pitch={detail?.pitch}
            volume={detail?.volume}
            createdAt={detailAsset.createdAt}
            onClose={closeDetail}
            onDownload={onDownload}
            onSaveToAsset={onSaveToAsset}
            showSaveToAsset={Boolean(onSaveToAsset)}
            onDelete={closeAndDelete}
            showFavorite={false}
            deleteTitle={deleteTitle}
            deleteDescription={deleteDescription}
            deleteConfirmText={deleteConfirmText}
          />
        ) : (
          <AssetCardCreativeDetail
            asset={detailAsset}
            url={detailAsset.imageUrl}
            onClose={closeDetail}
            onDownload={onDownload}
            onSaveToAsset={onSaveToAsset}
            showSaveToAsset={Boolean(onSaveToAsset)}
            onDelete={closeAndDelete}
            showFavorite={false}
            showEditActions={enableEditing}
            onCreateImage={edits.image}
            deleteTitle={deleteTitle}
            deleteDescription={deleteDescription}
            deleteConfirmText={deleteConfirmText}
          />
        )
        }</VideoEditSubmissionContext.Provider>,
        document.body,
      )}
    </>
  );
}
