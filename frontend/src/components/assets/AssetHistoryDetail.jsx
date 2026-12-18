import { useMemo, useState } from 'react';
import { Box, Download, FolderPlus, ShieldCheck, Trash2 } from 'lucide-react';
import { placeholderImageLabel } from '../../utils/MediaInputFormats.js';
import ImageFormatPlaceholder from '../ImageFormatPlaceholder';
import ConfirmDialog from '../ConfirmDialog';
import ListLoading from '../feedback/ListLoading';
import { Button, TextButton } from '../ui';
import VideoUpscaleModal from '../video-edit/VideoUpscaleModal';
import AssetLibraryPlayer from './AssetLibraryPlayer';
import { EmptyAssetState } from './AssetsEmptyState';
import { ASSET_MEDIA_TYPE_LABELS, assetSourceLabel, formatAssetBytes, formatAssetTime } from './AssetLibraryUtils';
import useAssetPreviews from './useAssetPreviews';

function DetailPreview({ item, preview, onRetry }) {
  const [failed, setFailed] = useState(false);
  const type = item.mediaType;
  const placeholder = type === 'image' && placeholderImageLabel(item, preview);
  if (placeholder && item.available !== false && preview?.available !== false && (!preview?.thumbnailUrl || failed)) {
    return <ImageFormatPlaceholder label={placeholder} />;
  }
  const mime = preview?.contentType ?? item.contentType;
  const preferThumbnail = placeholder || mime === 'image/tiff' || (mime === 'image/gif' && preview?.thumbnailUrl);
  const url = type === 'video' ? preview?.previewVideoUrl ?? preview?.originalUrl
    : preferThumbnail ? preview?.thumbnailUrl : preview?.originalUrl;
  if (!url || failed || item.available === false) {
    return <EmptyAssetState mediaType={type} title={item.available === false || preview?.available === false ? '原件不可用' : '暂时无法预览'}>
      {item.available !== false && preview?.available !== false && <TextButton onClick={onRetry}>重新获取预览</TextButton>}
    </EmptyAssetState>;
  }
  if (type === 'image') {
    return <img src={url} alt={item.displayName} className="max-h-[440px] max-w-full object-contain" onError={() => setFailed(true)} />;
  }
  if (type === 'audio' || type === 'video') {
    return <AssetLibraryPlayer src={url} type={type} poster={preview.posterUrl} label={item.displayName} onError={() => setFailed(true)} />;
  }
  return <EmptyAssetState title="此文件无在线预览" />;
}

export default function AssetHistoryDetail({ item, localPreview, onEvictLocalPreview, onClose, onAction, onDownload, downloading, libraryPath, actionButtons }) {
  const [upscalePreview, setUpscalePreview] = useState(null);
  const [remoteFallbackAssetId, setRemoteFallbackAssetId] = useState(null);
  const useLocal = Boolean(localPreview && remoteFallbackAssetId !== item.assetId);
  const assetIds = useMemo(
    () => !useLocal && item.assetId && item.available ? [item.assetId] : [],
    [useLocal, item.assetId, item.available],
  );
  const { previews, error, loading, refresh, revision } = useAssetPreviews(assetIds);
  const preview = useLocal ? localPreview : previews.get(item.assetId);
  const retryPreview = () => {
    if (useLocal) {
      onEvictLocalPreview?.();
      setRemoteFallbackAssetId(item.assetId);
    } else {
      refresh();
    }
  };
  const kind = ASSET_MEDIA_TYPE_LABELS[item.mediaType];
  const available = item.available && preview?.available !== false;
  if (upscalePreview) {
    return <VideoUpscaleModal key={item.assetId} videoUrl={upscalePreview.originalUrl} posterUrl={upscalePreview.posterUrl}
      sourceAsset={item} onClose={() => setUpscalePreview(null)} onCloseDetail={onClose} />;
  }
  const source = assetSourceLabel(item.sourceSnapshot);
  const transcript = item.transcript ?? preview?.transcript;
  const model = item.sourceSnapshot?.modelRef?.modelId;
  const meta = [
    ['媒体类型', kind ?? '文件'], libraryPath ? ['所在目录', libraryPath] : ['完成时间', formatAssetTime(item.completedAt)],
    ['来源', source || (item.sourceDeleted ? '已删除' : null)], ['模型', model],
    ['文件大小', (preview?.size ?? item.size) == null ? null : formatAssetBytes(preview?.size ?? item.size)],
    ['尺寸', preview?.width && preview?.height ? `${preview.width} × ${preview.height}` : null],
    ['时长', preview?.durationSeconds == null ? null : `${preview.durationSeconds} 秒`],
  ].filter(([, value]) => value != null);

  return (
    <ConfirmDialog title={item.displayName} manageFocus showConfirm={false} showCancel={false}
      dialogWidth="880px" onCancel={onClose}>
      <div className="grid gap-[20px] lg:grid-cols-[minmax(0,1fr)_260px]">
        <div className="grid min-h-[240px] min-w-[0px] place-items-center overflow-hidden rounded-medium bg-surface-toolbar">
          {!useLocal && loading ? <ListLoading /> : !useLocal && error ? (
            <div role="alert" className="flex flex-col items-center gap-[10px] p-[16px] text-text-danger">
              {error.message}<TextButton onClick={refresh}>重试预览</TextButton>
            </div>
          ) : <DetailPreview key={`${useLocal ? 'local' : 'remote'}-${revision}`} item={item} preview={preview} onRetry={retryPreview} />}
        </div>
        <div className="flex min-w-[0px] flex-col gap-[14px]">
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-[12px] gap-y-[8px]">
            {meta.map(([label, value]) => <div key={label} className="contents">
              <dt className="text-text-secondary">{label}</dt>
              <dd className="break-words text-text-primary">{value}{label === '来源' && item.sourceDeleted && source ? '（已删除）' : ''}</dd>
            </div>)}
          </dl>
          {item.displayPrompt && <div>
            <h3 className="text-font-size-14 text-text-primary">提示词</h3>
            <p className="whitespace-pre-wrap break-words">{item.displayPrompt}</p>
          </div>}
          {transcript && <div>
            <h3 className="text-font-size-14 text-text-primary">配音文稿</h3>
            <p className="whitespace-pre-wrap break-words">{transcript}</p>
          </div>}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-[8px] pt-[8px]">
        <Button variant="secondary" disabled={!available || downloading} icon={<Download size={16} />} onClick={onDownload}>下载原文件</Button>
        {item.mediaType === 'video' && <Button variant="secondary" disabled={!available || !preview?.originalUrl}
          onClick={() => setUpscalePreview(preview)}>智能超清</Button>}
        {actionButtons ? actionButtons(available) : <>
          <Button variant="secondary" disabled={!available} icon={<FolderPlus size={16} />} onClick={() => onAction('save')}>保存到我的资产</Button>
          <Button variant="secondary" disabled={!available || !kind} icon={<Box size={16} />} onClick={() => onAction('canvas')}>添加到新画布</Button>
          <Button variant="secondary" disabled={!available || !['image', 'video'].includes(item.mediaType)} icon={<ShieldCheck size={16} />} onClick={() => onAction('material')}>导入到认证素材库</Button>
          <Button variant="danger" icon={<Trash2 size={16} />} onClick={() => onAction('delete')}>删除记录</Button>
        </>}
      </div>
    </ConfirmDialog>
  );
}
