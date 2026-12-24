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
    if (inputs.some(i => i.sourceId === source)) return n;
    const slot = (inputs.at(-1)?.slot ?? -1) + 1;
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

export function clipSources(nodes, node) {
  const byId = new Map(nodes.map(n => [n.id, n]));
  return (node.data.referenceInputs || []).flatMap(input => {
    const source = byId.get(input.sourceId);
    if (!source) return [];
    const { asset, content, label } = source.data;
    const type = source.type === 'text' ? 'subtitle' : source.type;
    const key = type === 'subtitle' ? textKey(content) : asset?.asset_id || asset?.liveMaterialAssetId;
    const width = asset?.width || asset?.metadata?.width;
    const height = asset?.height || asset?.metadata?.height;
    return [{ ...input, type, key: key || null, name: label, asset, content,
      ratio: width > 0 && height > 0 ? `${width}:${height}` : asset?.ratio,
      duration: type === 'image' ? 3 : Number(asset?.duration || asset?.metadata?.duration) || 3 }];
  });
}

export function clipSegment(source, project) {
  const { sourceId, type, duration } = source;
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
      ...segment, assetId: source.key, name: source.name, sourceUrl: asset.url,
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

export function timedSegments(segments, settings = {}, compact = new Set()) {
  const cursors = new Map();
  return segments.map(s => {
    const cursor = cursors.get(s.track) || 0;
    const start = compact.has(s.track) && settings[s.track]?.excludeGaps ? cursor : Math.max(cursor, Number(s.start) || 0);
    cursors.set(s.track, start + s.duration);
    return s.start === start ? s : { ...s, start };
  });
}

function reconcile(nodes, n) {
  const sources = clipSources(nodes, n);
  const old = n.data.clip || { segments: [], sources: [], trackSettings: { V1: { excludeGaps: true }, A1: {}, S1: {} } };
  const keys = sources.map(({ sourceId, key }) => ({ sourceId, key }));
  const ratio = old.aspectRatio || sources.find(s => s.key && ['video','image'].includes(s.type) && s.ratio)?.ratio;
  if (n.data.clip && ratio === old.aspectRatio && keys.length === (n.data.referenceInputs || []).length &&
    keys.length === old.sources.length && keys.every((k,i) => k.sourceId === old.sources[i].sourceId && k.key === old.sources[i].key)) return n;
  const segments = timedSegments(old.segments);
  const affected = new Set();
  const current = new Map(sources.map(s => [s.sourceId, s]));
  const before = new Map(old.sources.map(s => [s.sourceId, s.key]));
  const replaced = new Set();
  const earliest = new Map();
  for (const s of segments) {
    if (!earliest.has(s.sourceId) || earliest.get(s.sourceId).start > s.start) earliest.set(s.sourceId,s);
  }
  const next = segments.flatMap(s => {
    if (!s.sourceId) return [s];
    const src = current.get(s.sourceId);
    if (src && before.get(s.sourceId) === src.key) return [s];
    if (!src?.key || src.type === 'subtitle' || earliest.get(s.sourceId) !== s) {
      affected.add(s.track);
      return [];
    }
    replaced.add(src.sourceId);
    return [{ ...clipSegment(src, old), track:s.track, start: s.start }];
  });
  for (const src of sources) {
    if (!src.manual && src.key && !before.get(src.sourceId) && src.type !== 'subtitle' && !replaced.has(src.sourceId)) next.push(clipSegment(src, old));
  }
  for (const id of replaced) affected.delete(earliest.get(id).track);
  const clip = { ...old, aspectRatio: ratio, sources: keys, segments: timedSegments(next, old.trackSettings, affected) };
  return { ...n, data: { ...n.data, clip, referenceInputs: (n.data.referenceInputs || []).filter(i => current.has(i.sourceId)) } };
}

export function syncClips(nodes) {
  if (!nodes.some(n => n.type === 'clip')) return nodes;
  return nodes.map(n => n.type === 'clip' ? reconcile(nodes,n) : n);
}
