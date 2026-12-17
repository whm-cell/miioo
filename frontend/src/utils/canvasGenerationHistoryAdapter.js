const HISTORY_TYPES = new Set(['image', 'video', 'audio']);
const SHANGHAI_TIME_ZONE = 'Asia/Shanghai';

function text(value) {
  return typeof value === 'string' ? value.trim() : '';
}

export function getCanvasGenerationImportAsset(asset) {
  return asset?.availability === 'ready' && HISTORY_TYPES.has(asset.asset_type) ? asset : null;
}

export function filterCanvasGenerationSources(canvases = [], currentCanvasId, projectId) {
  const currentId = text(currentCanvasId);
  const currentProjectId = text(projectId);
  return canvases.filter((item) => {
    const itemId = String(item?.id || '');
    const status = text(item?.status).toLowerCase();
    const isCurrent = itemId === currentId;
    if (status !== 'active' && !(isCurrent && !status)) return false;
    return isCurrent
      || Boolean(currentProjectId && String(item?.project_id || '') === currentProjectId);
  });
}

function normalizedDate(value) {
  const raw = text(value);
  if (!raw) return null;
  const timestamp = new Date(raw).getTime();
  return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : null;
}

// 保留原始 Mio 条目。展示与导入字段只写入视图，重签时仍使用原历史身份与快照。
export function normalizeCanvasGenerationRecord(item) {
  const type = item?.mediaType;
  const historyId = text(item?.historyId);
  const assetId = text(item?.assetId);
  const ready = item?.available;
  const preview = ready ? item.preview : null;
  const original = text(preview?.originalUrl);
  if (!HISTORY_TYPES.has(type) || !historyId || !assetId || typeof ready !== 'boolean' || (ready && !original)) {
    throw new Error('生成历史响应无效');
  }

  const availability = ready ? 'ready' : 'unavailable';
  const completedAt = normalizedDate(item.completedAt);
  return {
    historyId, assetId, type, ready, availability, completedAt,
    availabilityLabel: ready ? '' : '素材暂不可用',
    asset: {
      id: assetId, asset_id: assetId, asset_type: type, media_type: type, availability,
      sourceSnapshot: item.sourceSnapshot,
      prompt: type === 'audio' ? item.transcript || item.displayPrompt : item.displayPrompt,
      transcript: item.transcript,
      createdAt: completedAt,
      ...(ready && {
        name: text(item.displayName) || undefined,
        url: original,
        original_url: original,
        preview_url: type === 'video' ? text(preview.previewVideoUrl) || original : original,
        thumbnail_url: preview.thumbnailUrl,
        poster_url: preview.posterUrl,
        download_url: preview.downloadUrl,
        durationSeconds: preview.durationSeconds,
        expiresAt: Date.now() + (preview.expiresIn ?? 0) * 1000,
      }),
    },
    raw: item,
  };
}

// 重签只能替换原件预览，不能复活不可用条目或串到其他输出。
export function mergeValidatedCanvasGenerationDetail(record, detail) {
  if (!record?.ready || detail?.available !== true || detail.assetId !== record.assetId
    || text(detail.contentType).split('/')[0] !== record.type || !text(detail.originalUrl)) return null;
  return normalizeCanvasGenerationRecord({ ...record.raw, preview: detail });
}

export function canvasGenerationRecordKey(record) {
  return `history:${record.historyId}`;
}

export function isCanvasGenerationRecordReady(record) {
  return Boolean(record?.type && record.assetId && record.ready);
}

export function mergeCanvasGenerationRecords(...pages) {
  const parsed = pages.map(page => {
    if (!Array.isArray(page)) throw new Error('画布生成历史分页无效');
    return page.map(normalizeCanvasGenerationRecord);
  });
  return mergeValidatedCanvasGenerationPages(...parsed);
}

// 合并已校验的页时保留已有签名的截止时间，只有真实的新响应才能刷新它。
export function mergeValidatedCanvasGenerationPages(...pages) {
  const records = new Map();
  for (const page of pages) {
    for (const record of page) records.set(record.historyId, record);
  }
  // completedAt 已统一为 UTC ISO 字符串，缺失的时间排在末尾。
  return [...records.values()].sort((left, right) =>
    (right.completedAt ?? '').localeCompare(left.completedAt ?? '') || right.historyId.localeCompare(left.historyId));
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
  for (const record of records) {
    const day = record.completedAt ? shanghaiDayLabel(record.completedAt, now) : '未知时间';
    if (!groups.has(day)) groups.set(day, []);
    groups.get(day).push(record);
  }
  return [...groups.entries()];
}

export function canvasGenerationFilename({ type, assetId, asset }) {
  const extension = { image: 'png', video: 'mp4', audio: 'mp3' }[type];
  const label = { image: '图片', video: '视频', audio: '音频' }[type];
  const name = asset.name || `${label}-${assetId}`;
  return /\.[a-z0-9]{2,5}$/i.test(name) ? name : `${name}.${extension}`;
}
