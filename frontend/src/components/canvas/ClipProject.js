import { readMediaDuration } from '../../utils/ReadMediaDuration.js';

export const CLIP_DURATION_ERROR = '上游素材缺少有效总时长，无法更新剪辑片段，请替换有效素材或断开连线';

// 本地文件和已授权的远程地址共用同一次元数据读取。仅有视频尺寸不能确定时间线窗口。
export async function readClipMediaMetadata(input, type, signal) {
  let size;
  const duration = await readMediaDuration(input, type, {
    signal, onVideoSize(width, height) { size = { width, height }; },
  });
  return duration === null ? null : { ...size, duration_ms: duration * 1000 };
}

export function canLinkClip(nodes, { source, target }) {
  return nodes.some(n => n.id === target && n.type === 'clip') &&
    nodes.some(n => n.id === source && ['text','image','video','audio'].includes(n.type));
}

export function linkClip(nodes, connection, manual = false) {
  if (!canLinkClip(nodes, connection)) return nodes;
  const { source, target } = connection;
  return nodes.map(n => {
    if (n.id !== target) return n;
    const inputs = n.data.referenceInputs || [];
    const occupied = new Set();
    for (const input of inputs) {
      if (input.sourceId === source) return n;
      occupied.add(input.slot);
    }
    let slot = 0;
    while (occupied.has(slot)) slot += 1;
    return { ...n, data: { ...n.data, referenceInputs: [...inputs, { sourceId: source, slot, manual }] } };
  });
}

// 与画布文档采用相同的 UTF-16 码元顺序，版本摘要不含原文。
function textKey(text) {
  if (!text) return null;
  let hash = 0xcbf29ce484222325n;
  for (let i = 0; i < text.length; i++) {
    hash = BigInt.asUintN(64, (hash ^ BigInt(text.charCodeAt(i))) * 0x100000001b3n);
  }
  return hash.toString(16).padStart(16, '0');
}

function sourceRatio(asset) {
  let w = Number(asset?.width ?? asset?.metadata?.width);
  let h = Number(asset?.height ?? asset?.metadata?.height);
  if (!(w > 0 && h > 0) && typeof asset?.ratio === 'string') [w,h] = asset.ratio.split(':').map(Number);
  if (![w,h].every(side => Number.isSafeInteger(side) && side > 0)) return null;
  let a = w, b = h;
  while (b) [a,b] = [b,a % b];
  return `${w/a}:${h/a}`;
}

// 推断只约束默认画幅，不丢弃原始素材尺寸，也不覆盖已选画幅。
function initialClipRatio(sources, resolution = '1080p') {
  const short = { '720p': 720, '1080p': 1080, '4k': 2160 }[resolution];
  for (const { key, type, ratio } of sources) {
    if (!key || !ratio || (type !== 'video' && type !== 'image')) continue;
    const [w, h] = ratio.split(':').map(Number);
    const long = Math.round(short * Math.max(w, h) / Math.min(w, h) / 2) * 2;
    if (long <= 8192 && w <= 999999 && h <= 999999) return ratio;
  }
}

function mediaDuration(asset) {
  const ms = Number(asset?.duration_ms ?? asset?.metadata?.duration_ms);
  if (Number.isFinite(ms) && ms > 0) return ms / 1000;
  const seconds = Number(asset?.duration ?? asset?.metadata?.duration);
  return Number.isFinite(seconds) && seconds > 0 ? seconds : null;
}

function failedProbe(asset, key) {
  const error = asset.clipMetadataError;
  return error?.key === key && error.url === asset.url;
}

function sourceInfo(source) {
  const { asset, content, label } = source.data;
  const type = source.type === 'text' ? 'subtitle' : source.type;
  const key = type === 'subtitle' ? textKey(content) : asset?.asset_id || asset?.liveMaterialAssetId || null;
  const duration = type === 'image' ? 3 : mediaDuration(asset);
  const needsDuration = Boolean(key && (type === 'video' || type === 'audio') && duration === null);
  const metadataError = needsDuration && (failedProbe(asset, key)
    || (!asset.url && ['missing', 'forbidden', 'unavailable'].includes(asset.availability)));
  const pending = needsDuration && !metadataError;
  return { type, key, name: label, asset, content, ratio: sourceRatio(asset), duration, pending, metadataError };
}

export function clipSources(nodes, node) {
  const byId = new Map(nodes.map(n => [n.id,n]));
  return node.data.referenceInputs.map(input => ({ ...input, ...sourceInfo(byId.get(input.sourceId)) }));
}

// 旧窗口只能配合旧资产写盘。多个来源同时换版时，优先报告已确定的失败。
export function clipReplacementState(nodes, clipId) {
  const clips = nodes.filter(n => n.type === 'clip' && (!clipId || n.id === clipId));
  if (!clips.length) return null;
  const byId = new Map(nodes.map(n => [n.id, n]));
  let state = null;
  for (const clip of clips) {
    for (const { sourceId, key } of clip.data.clip.sources) {
      const source = byId.get(sourceId);
      if (!key || source.type === 'text') continue;
      const { asset } = source.data;
      if (key === (asset?.asset_id || asset?.liveMaterialAssetId)) continue;
      if (!sourceInfo(source).pending) return 'failed';
      state = 'pending';
    }
  }
  return state;
}

export function hasPendingClipReplacement(nodes) {
  return clipReplacementState(nodes) === 'pending';
}

export function missingClipMetadata(nodes) {
  const ids = new Set();
  for (const n of nodes) {
    if (n.type === 'clip') for (const input of n.data.referenceInputs) ids.add(input.sourceId);
  }
  if (!ids.size) return [];
  return nodes.filter(n => {
    if (!ids.has(n.id) || !n.data.asset?.url) return false;
    const info = sourceInfo(n);
    if (!info.key || failedProbe(info.asset, info.key)) return false;
    return info.pending || ((n.type === 'image' || n.type === 'video') && !info.ratio);
  });
}

export function clipSegment(source, project) {
  const { sourceId, type, duration } = source;
  if (!duration) throw new Error('正在读取素材时长，请稍后再试');
  const lane = type === 'audio' ? 'A' : 'V';
  return { id: crypto.randomUUID(), sourceId, type, duration, offset: 0, speed: 1,
    track: project.mainTracks?.[lane] || `${lane}1` };
}

// 工程只保存剪辑参数。编辑器的媒体信息一律取自当前画布来源。
export function hydrateClipSegments(segments, sources) {
  const byId = new Map(sources.map(source => [source.sourceId, source]));
  return segments.map(segment => {
    if (segment.type === 'subtitle') return { ...segment, name: segment.text };
    const source = byId.get(segment.sourceId);
    const { asset } = source;
    return {
      ...segment, assetId:asset.asset_id, liveMaterialAssetId:asset.liveMaterialAssetId,
      name:source.name, sourceUrl:asset.url, originalUrl:asset.originalUrl,
      thumbnailUrl: asset.thumbnailUrl || asset.thumbnail_url || (segment.type === 'image' ? asset.url : null),
      posterUrl: asset.posterUrl || asset.poster_url,
      sourceDuration: segment.type === 'image' ? null : source.duration,
      sourceAspectRatio: source.ratio || null,
    };
  });
}

function pick(value, fields) {
  return Object.fromEntries(fields.filter(field => value[field] !== undefined).map(field => [field, value[field]]));
}

export function serializeClipSegment(segment) {
  const saved = pick(segment, ['id', 'sourceId', 'type', 'track', 'start', 'duration', 'offset', 'hidden', 'muted']);
  if (segment.type === 'subtitle') {
    if (segment.sourceId === undefined) saved.sourceId = null;
    saved.text = segment.text;
    if (segment.style) saved.style = pick(segment.style, ['fontFamily', 'fontSize', 'color', 'outlineColor',
      'outline', 'outlineOn', 'textOpacity', 'outlineOpacity', 'background', 'backgroundOpacity', 'backgroundOn', 'align', 'x', 'y']);
    return saved;
  }
  if (segment.speed !== undefined) saved.speed = segment.speed;
  if (segment.type === 'audio') return { ...saved, ...pick(segment, ['volume', 'useSourceEnd']) };
  if (segment.type === 'video') Object.assign(saved, pick(segment, ['volume', 'hasAudio']));
  if (segment.visualTransform) {
    saved.visualTransform = pick(segment.visualTransform, ['version', 'mode', 'center_x', 'center_y', 'width', 'height']);
  }
  return saved;
}

export function serializeClipProject(project) {
  const saved = pick(project, ['aspectRatio', 'resolution']);
  if (project.mainTracks) saved.mainTracks = pick(project.mainTracks, ['V', 'A', 'S']);
  if (project.trackSettings) {
    saved.trackSettings = Object.fromEntries(Object.entries(project.trackSettings).map(([track, settings]) =>
      [track, pick(settings, ['hidden', 'volume', 'excludeGaps', 'locked', 'isMain'])]));
  }
  saved.sources = project.sources.map(({ sourceId, key }) => ({ sourceId, key }));
  saved.segments = project.segments.map(serializeClipSegment);
  return saved;
}

// 片段数组保留编辑顺序，排布以同轨起点为准。没有起点的新素材串在末尾。
export function timedSegments(segments) {
  const cursors = new Map();
  const starts = new Map();
  for (const s of [...segments].sort((a,b) => (a.start ?? Infinity) - (b.start ?? Infinity))) {
    const start = Math.max(cursors.get(s.track) ?? 0, s.start ?? 0);
    starts.set(s, start);
    cursors.set(s.track, start + s.duration);
  }
  return segments.map(s => s.start === starts.get(s) ? s : { ...s, start:starts.get(s) });
}

function reconcile(byId, views, n) {
  const inputs = (n.data.referenceInputs || []).filter(input => byId.has(input.sourceId));
  const sources = inputs.map(input => {
    if (!views.has(input.sourceId)) views.set(input.sourceId, sourceInfo(byId.get(input.sourceId)));
    return { ...input, ...views.get(input.sourceId) };
  });
  const old = n.data.clip || { segments: [], sources: [], trackSettings: { V1: { excludeGaps: true }, A1: {}, S1: {} } };
  const before = new Map(old.sources.map(s => [s.sourceId, s.key]));
  const current = new Map(sources.map(s => [s.sourceId, s]));
  const earliest = new Map();
  for (const s of old.segments) {
    if (!earliest.has(s.sourceId) || earliest.get(s.sourceId).start > s.start) earliest.set(s.sourceId,s);
  }
  const blocked = new Set();
  const append = [];
  const keys = sources.map(src => {
    const { sourceId, type, key, pending, metadataError } = src;
    const previous = before.get(sourceId);
    // 换版尚未探明时长时保留旧时间线和旧版本，不能误认新素材已应用。
    if ((pending || metadataError) && earliest.has(sourceId)) return { sourceId, key:previous };
    if (!src.manual && !previous && key && type !== 'subtitle') {
      const lane = type === 'audio' ? 'A' : 'V';
      if (metadataError) return { sourceId, key: null };
      if (pending) blocked.add(lane);
      if (blocked.has(lane)) return { sourceId, key:null };
      append.push(clipSegment(src, old));
    }
    return { sourceId, key };
  });
  const ratio = old.aspectRatio || initialClipRatio(sources, old.resolution);
  if (n.data.clip && ratio === old.aspectRatio && inputs.length === n.data.referenceInputs?.length &&
    keys.length === old.sources.length && keys.every((k,i) => k.sourceId === old.sources[i].sourceId && k.key === old.sources[i].key)) return n;

  const removed = [];
  let next = old.segments.flatMap(s => {
    if (!s.sourceId) return [s];
    const src = current.get(s.sourceId);
    if (src && (src.pending || src.metadataError || before.get(s.sourceId) === src.key)) return [s];
    if (!src?.key || src.type === 'subtitle' || earliest.get(s.sourceId) !== s) {
      if (!src && old.trackSettings?.[s.track]?.excludeGaps) removed.push(s);
      return [];
    }
    const replacement = clipSegment(src, old);
    if (replacement.track[0] === s.track[0]) replacement.track = s.track;
    return [{ ...replacement, start:s.start }];
  });
  // 仅扣除本次断线删掉的区间，保留原有空隙和其他轨道的位置。
  for (const gap of removed.sort((a,b) => b.start - a.start)) {
    next = next.map(s => s.track === gap.track && s.start >= gap.start + gap.duration
      ? { ...s, start:s.start - gap.duration } : s);
  }
  const clip = { ...old, aspectRatio:ratio, sources:keys, segments:timedSegments([...next,...append]) };
  return { ...n, data: { ...n.data, clip, referenceInputs:inputs } };
}

export function syncClips(nodes) {
  if (!nodes.some(n => n.type === 'clip')) return nodes;
  const byId = new Map(nodes.map(n => [n.id,n]));
  const views = new Map();
  return nodes.map(n => n.type === 'clip' ? reconcile(byId, views, n) : n);
}
