/**
 * 画布资产详情：复用创作详情组件与云端图片编辑保存流程。
 * 只编排详情读取和收藏；下载、删除交回画布资产库。
 */
import { createPortal } from 'react-dom';
import AssetCardCreativeDetail from './AssetCardCreativeDetail';
import CreationAudioDetailModal from '../creation/CreationAudioDetailModal';
import { normalizeAudioAssetDetail } from '../../utils/creationAudioDetailAdapter';
import { mergeCreationVideoDetail } from '../../utils/creationDetailAdapter';
import { canvasLibraryAudioUrl } from './CanvasLibraryItems';

export default function CanvasLibraryDetail({ entry, onClose, onDownload, onDelete, onAddToCanvas }) {
  const asset = entry.asset;
  const assetId = entry.asset_id;
  const unavailable = ['trashed', 'forbidden', 'missing'].includes(asset.availability);
  let metadata = asset.metadata_json || asset.metadata || {};
  if (typeof metadata === 'string') { try { metadata = JSON.parse(metadata) || {}; } catch { metadata = {}; } }
  const type = String(asset.media_type || asset.asset_type || entry.asset?.media_type || '').split('/')[0];
  const originalUrl = asset.original_url || asset.originalUrl || asset.file_url || asset.fileUrl || asset.source_url || asset.url;
  const card = {
    ...metadata, ...asset, id: assetId, backendId: assetId, creationAssetId: assetId, type,
    imageUrl: asset.preview_url || asset.previewUrl || originalUrl, originalUrl,
    videoUrl: asset.video_url || asset.videoUrl || originalUrl || asset.preview_url,
    posterUrl: asset.poster_url || asset.posterUrl || asset.thumbnail_url,
    prompt: asset.input_prompt ?? asset.prompt ?? metadata.prompt,
    createdAt: asset.created_at || asset.createdAt,
    refImages: asset.refImages || metadata.refImages,
  };
  const shared = { onClose, onDownload, onDelete };
  return createPortal(unavailable ? (
    <div role="dialog" aria-modal="true" aria-label="素材不可用" className="fixed inset-0 z-[2200] flex items-center justify-center bg-black/70"><div className="rounded-[12px] bg-[#1A1A1A] p-[24px] text-text-primary"><p>素材不可用或没有访问权限</p><button className="mt-[16px] underline" onClick={onClose}>关闭</button></div></div>
  ) : type === 'audio' ? (
    <CreationAudioDetailModal {...normalizeAudioAssetDetail(asset)} {...shared} audioUrl={canvasLibraryAudioUrl(asset)} historyMode onAddToCanvas={onAddToCanvas} />
  ) : (
    <AssetCardCreativeDetail {...shared} asset={type === 'video' ? mergeCreationVideoDetail(card, asset) : card}
      url={card.imageUrl} historyMode onAddToCanvas={onAddToCanvas} />
  ), document.body);
}
