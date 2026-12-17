import { mediaPreviewMode } from '../../utils/MediaInputFormats.js';
import { materialFailureMessage } from './SeedanceMaterialView.js';

export const RECYCLE_RETENTION_DAYS = 30;
export const ASSET_SELECTION_LIMIT = 200;

export const ASSET_MEDIA_TYPE_LABELS = { image: '图片', video: '视频', audio: '音频' };

const assetTime = new Intl.DateTimeFormat('zh-CN', {
  dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Shanghai',
});

export function formatAssetTime(value) {
  return value && Number.isFinite(Date.parse(value)) ? assetTime.format(new Date(value)) : '时间未知';
}

export function formatAssetBytes(value) {
  if (!Number.isFinite(value)) return '—';
  if (value < 1024) return `${value} B`;
  const index = Math.min(3, Math.floor(Math.log(value) / Math.log(1024)));
  const size = (value / (1024 ** index)).toLocaleString('zh-CN', { maximumFractionDigits: 1 });
  return `${size} ${['B', 'KiB', 'MiB', 'GiB'][index]}`;
}

export function formatAssetPath(path) {
  return path?.map(folder => folder.name).join(' / ') || '我的资产';
}

export function assetCardPreviewUrl(mediaType, preview) {
  if (mediaType === 'image') {
    if (mediaPreviewMode(preview?.contentType) === 'direct-image') return preview.thumbnailUrl ?? preview.originalUrl;
    return preview?.thumbnailUrl;
  }
  if (mediaType === 'video') return preview?.posterUrl;
}

export function assetSourceLabel(source) {
  if (source?.name) return source.name;
  if (source?.canvasTitle) return source.canvasTitle;
  if (source?.projectName) return source.projectName;
  if (source?.shotNumber != null) return `分镜 ${source.shotNumber}`;
  if (source?.source === 'workbench') return '创作工作台';
  return '';
}

export function historyDownloadSource({ historyId }) {
  return { kind: 'generation_history', historyId };
}

const MATERIAL_STATE_MESSAGES = {
  active: '已导入认证素材库',
  processing: '素材已登记，正在审核',
  registering: '素材正在登记，请在认证素材库查看进度',
  unknown: '素材登记结果待核对',
  deleting: '素材正在删除',
  deleted: '素材已删除',
};

export function materialImportReceipt(material) {
  const { state, errorCode } = material;
  return {
    message: materialFailureMessage(material) || MATERIAL_STATE_MESSAGES[state] || '素材状态待核对',
    errorCode,
    accepted: ['active', 'processing', 'registering'].includes(state),
  };
}

export function restoredAssetMessage({ kind, actualParentId, actualPath, actualName, renamed, fallbackToRoot }) {
  if (kind === 'history') return `「${actualName}」已恢复到生成历史`;
  const destination = actualParentId === null ? '我的资产' : formatAssetPath(actualPath);
  if (fallbackToRoot) return `已恢复到我的资产根目录${renamed ? '并自动重命名为' : '，名称为'}「${actualName}」`;
  return `已恢复到「${destination}」${renamed ? '，自动重命名为' : '，名称为'}「${actualName}」`;
}
