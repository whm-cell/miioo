const HISTORY_TYPES = new Set(['image', 'video', 'audio']);
const SHANGHAI_TIME_ZONE = 'Asia/Shanghai';

function text(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : '';
}

export function filterCanvasGenerationSources(canvases, currentCanvasId, projectId) {
  return canvases.filter((item) => item.id === currentCanvasId || (!item.archivedAt && item.projectId === projectId));
}

export function getCanvasGenerationImportAsset(asset) {
  return asset?.availability === 'ready' && HISTORY_TYPES.has(asset.asset_type) ? asset : null;
}

export function normalizeCanvasGenerationRecord(item, preview = item.preview) {
  const { historyId, assetId, displayName, displayPrompt, completedAt, transcript } = item;
  const type = HISTORY_TYPES.has(item.mediaType) ? item.mediaType : '';
  const ready = item.available === true && Boolean(assetId);
  const media = ready ? preview : null;
  const asset = {
    asset_id: assetId, assetId, asset_type: type, media_type: type, name: displayName, prompt: displayPrompt,
    availability: ready ? 'ready' : 'unavailable', transcript,
    originalUrl: media?.originalUrl, url: media?.originalUrl, previewUrl: media?.previewVideoUrl ?? media?.thumbnailUrl ?? media?.originalUrl,
    preview_url: media?.previewVideoUrl ?? media?.thumbnailUrl ?? media?.originalUrl,
    poster_url: media?.posterUrl, posterUrl: media?.posterUrl, thumbnail_url: media?.thumbnailUrl,
    downloadUrl: media?.downloadUrl, hlsUrl: media?.hlsUrl,
    width: media?.width, height: media?.height, durationSeconds: media?.durationSeconds,
    createdAt: completedAt,
  };
  return { historyId, type, assetId, ready, completedAt, asset, raw: item, availabilityLabel: ready ? '' : '素材不可用' };
}

export function mergeCanvasHistoryPreview(record, entry) {
  if (!entry?.available || entry.assetId !== record.assetId) throw new Error('历史素材当前不可用');
  return normalizeCanvasGenerationRecord(record.raw, { ...record.raw.preview, ...entry });
}

export function canvasGenerationRecordKey(record) {
  if (record?.historyId) return `history:${record.historyId}`;
  if (record?.assetId) return `asset:${record.assetId}`;
  return '';
}

export function isCanvasGenerationRecordReady(record) {
  return Boolean(record?.type && record.assetId && record.ready);
}

export function mergeCanvasGenerationRecords(...pages) {
  const records = new Map();
  for (const page of pages) {
    for (const raw of Array.isArray(page) ? page : []) {
      const record = raw.asset ? raw : normalizeCanvasGenerationRecord(raw);
      const key = canvasGenerationRecordKey(record);
      if (key) records.set(key, record);
    }
  }
  return sortCanvasGenerationRecords([...records.values()]);
}

export function sortCanvasGenerationRecords(records = []) {
  return [...records].sort((left, right) => {
    const leftTime = left.completedAt ?? '';
    const rightTime = right.completedAt ?? '';
    return rightTime.localeCompare(leftTime);
  });
}

function shanghaiParts(value) {
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) return null;
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: SHANGHAI_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  return Object.fromEntries(parts.filter((part) => part.type !== 'literal').map((part) => [part.type, part.value]));
}

function dateKey(value) {
  const parts = shanghaiParts(value);
  return parts ? `${parts.year}-${parts.month}-${parts.day}` : '';
}

export function shanghaiDayLabel(value, now = new Date()) {
  const key = dateKey(value);
  if (!key) return '未知时间';
  if (key === dateKey(now)) return '今天';
  if (key === dateKey(new Date(now.getTime() - 24 * 60 * 60 * 1000))) return '昨天';
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: SHANGHAI_TIME_ZONE,
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  }).format(new Date(value));
}

export function groupCanvasGenerationRecords(records = [], now = new Date()) {
  const groups = new Map();
  for (const record of sortCanvasGenerationRecords(records)) {
    const day = record.completedAt ? shanghaiDayLabel(record.completedAt, now) : '未知时间';
    if (!groups.has(day)) groups.set(day, []);
    groups.get(day).push(record);
  }
  return [...groups.entries()];
}

export function canvasGenerationFilename(record, filenameOverride) {
  const type = record?.type || 'file';
  const fallbackExtension = { image: 'png', video: 'mp4', audio: 'mp3' }[type] || 'bin';
  const fallbackName = `${({ image: '图片', video: '视频', audio: '音频' })[type] || '素材'}-${record?.assetId || record?.historyId || 'download'}`;
  const name = text(filenameOverride) || text(record?.asset?.name) || text(record?.asset?.file_name) || text(record?.asset?.filename) || fallbackName;
  return /\.[a-z0-9]{2,5}$/i.test(name) ? name : `${name}.${fallbackExtension}`;
}
