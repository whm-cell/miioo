const kinds = { V: 'video', A: 'audio', S: 'subtitle' };
const prefixes = { video: 'V', audio: 'A', subtitle: 'S', image: 'V' };
const shortEdge = { '720p': 720, '1080p': 1080, '4k': 2160 };

function dimensions({ aspectRatio, resolution }) {
  const [w, h] = ({ '9:16': [9, 16], '1:1': [1, 1] })[aspectRatio] ?? [16, 9];
  const scale = (shortEdge[resolution] ?? 1080) / Math.min(w, h);
  return [Math.round(w * scale / 2) * 2, Math.round(h * scale / 2) * 2];
}

function toApiTransform(transform, [width, height]) {
  if (!transform) return undefined;
  const prior = transform.mioTransform;
  if (transform.mode === 'manual') return { fit: 'manual', scale: prior?.scale ?? 1, rotation: prior?.rotation ?? 0,
    x: (transform.center_x - 0.5) * width, y: (transform.center_y - 0.5) * height,
    width: transform.width * width, height: transform.height * height };
  return prior ?? { fit: transform.mode === 'cover' ? 'cover' : 'contain', x: 0, y: 0, scale: 1, rotation: 0 };
}

function fromApiTransform(transform, [width, height]) {
  if (!transform) return undefined;
  if (transform.fit === 'manual') return { version: 1, mode: 'manual',
    center_x: 0.5 + transform.x / width, center_y: 0.5 + transform.y / height,
    width: transform.width / width, height: transform.height / height, mioTransform: transform };
  return { version: 1, mode: transform.fit === 'cover' ? 'cover' : 'legacy_contain', mioTransform: transform };
}

function colorWithOpacity(color, opacity) {
  if (!/^#[\da-f]{6}$/i.test(color)) return undefined;
  if (opacity === undefined || opacity === 100) return color;
  return `${color}${Math.round(opacity * 255 / 100).toString(16).padStart(2, '0')}`;
}

function rgb(color) { return color?.slice(0, 7); }
function opacity(color) { return color?.length === 9 ? Math.round(Number.parseInt(color.slice(7), 16) * 100 / 255) : 100; }

function toApiSubtitleStyle(style, height) {
  if (!style) return undefined;
  const position = style.y ?? 90;
  const alignment = position < 33 ? 'top' : position > 66 ? 'bottom' : 'middle';
  const margin = alignment === 'middle' ? undefined : Math.min(500, height * (alignment === 'top' ? position : 100 - position) / 100);
  return { font: style.fontFamily === 'serif' ? 'serif' : 'sans', alignment, margin,
    fontSize: style.fontSize, outline: style.outline, color: colorWithOpacity(style.color, style.textOpacity),
    outlineColor: colorWithOpacity(style.outlineColor, style.outlineOpacity),
    background: style.backgroundOn ? colorWithOpacity(style.background, style.backgroundOpacity) : undefined };
}

function fromApiSubtitleStyle(style, height) {
  if (!style) return undefined;
  const distance = style.margin == null ? 10 : style.margin / height * 100;
  return Object.fromEntries(Object.entries({
    fontFamily: style.font === 'serif' ? 'serif' : 'sans-serif', fontSize: style.fontSize, color: rgb(style.color),
    outline: style.outline, textOpacity: opacity(style.color), outlineColor: rgb(style.outlineColor), outlineOpacity: opacity(style.outlineColor),
    background: rgb(style.background), backgroundOpacity: opacity(style.background), backgroundOn: Boolean(style.background),
    y: style.alignment === 'top' ? distance : style.alignment === 'middle' ? 50 : 100 - distance,
  }).filter(([, value]) => value !== undefined));
}

function trackIndex(track) {
  const index = Number(track?.slice(1)) - 1;
  return index >= 0 && index <= 5 ? index : 0;
}

export function serializeDramaCompositionTimeline(timeline, composition) {
  const canvas = dimensions(composition);
  return timeline.map(item => {
    const kind = item.type;
    const common = { kind, track: trackIndex(item.track), startSeconds: item.start, durationSeconds: item.duration, hidden: item.hidden };
    if (kind === 'subtitle') return { ...common, text: item.text, style: toApiSubtitleStyle(item.style, canvas[1]) };
    return { ...common, assetId: item.clip_id, sourceStartSeconds: item.offset, speed: item.speed, volume: item.volume,
      muted: item.muted, ...(kind === 'video' && { hasAudio: item.has_audio }),
      ...(kind !== 'audio' && { visualTransform: toApiTransform(item.visual_transform, canvas) }) };
  });
}

export function readDramaCompositionTimeline(timeline, composition) {
  const canvas = dimensions(composition);
  return timeline.map(item => {
    if (!item.kind) return item;
    const common = { type: item.kind, track: `${prefixes[item.kind]}${item.track + 1}`,
      start: item.startSeconds, duration: item.durationSeconds, hidden: item.hidden };
    if (item.kind === 'subtitle') return { ...common, text: item.text,
      style: item.style || composition.subtitleStyle ? fromApiSubtitleStyle({ ...composition.subtitleStyle, ...item.style }, canvas[1]) : undefined };
    return { ...common, clip_id: item.assetId, offset: item.sourceStartSeconds, speed: item.speed, volume: item.volume,
      muted: item.muted, has_audio: item.hasAudio, visual_transform: fromApiTransform(item.visualTransform, canvas) };
  });
}

export function serializeDramaCompositionTracks(settings) {
  return Object.entries(settings).map(([track, value]) => ({ kind: kinds[track[0]], index: trackIndex(track),
    hidden: value.hidden, locked: value.locked, volume: value.volume, isMain: value.isMain, excludeGaps: value.excludeGaps }));
}

export function readDramaCompositionTracks(tracks) {
  return Array.isArray(tracks) ? Object.fromEntries(tracks.map(({ kind, index, ...settings }) => [
    `${prefixes[kind]}${index + 1}`, settings,
  ])) : tracks;
}
