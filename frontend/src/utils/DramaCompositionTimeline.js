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

function toApiSubtitleStyle(style) {
  if (!style) return undefined;
  const serif = style.fontFamily === 'serif' || style.fontFamily === 'Noto Serif CJK SC';
  return {
    font: style.fontFamily ? (serif ? 'serif' : 'sans') : style.font,
    fontFamily: style.fontFamily,
    alignment: style.alignment, margin: style.margin, positionX: style.x, positionY: style.y, textAlign: style.align,
    fontSize: style.fontSize, outline: style.outline, outlineOn: style.outlineOn, color: colorWithOpacity(style.color, style.textOpacity),
    outlineColor: colorWithOpacity(style.outlineColor, style.outlineOpacity),
    background: style.backgroundOn === false ? colorWithOpacity(style.background || '#000000', 0)
      : style.backgroundOn ? colorWithOpacity(style.background, style.backgroundOpacity) : undefined,
  };
}

export function readDramaSubtitleStyle(style) {
  if (!style) return undefined;
  return Object.fromEntries(Object.entries({
    font: style.font, fontFamily: style.fontFamily,
    fontSize: style.fontSize, color: rgb(style.color), textOpacity: style.color ? opacity(style.color) : undefined,
    outline: style.outline, outlineOn: style.outlineOn, outlineColor: rgb(style.outlineColor), outlineOpacity: style.outlineColor ? opacity(style.outlineColor) : undefined,
    background: rgb(style.background), backgroundOpacity: style.background ? opacity(style.background) : undefined,
    backgroundOn: style.background ? opacity(style.background) > 0 : undefined,
    alignment: style.alignment, margin: style.margin, x: style.positionX, y: style.positionY, align: style.textAlign,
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
    if (kind === 'subtitle') return { ...common, text: item.text, style: toApiSubtitleStyle(item.style) };
    return { ...common, assetId: item.clip_id, sourceStartSeconds: item.offset, speed: item.speed, volume: item.volume,
      muted: item.muted, ...(kind === 'video' && { hasAudio: item.has_audio }),
      ...(kind === 'audio' && item.useSourceEnd === true && { useSourceEnd: true }),
      ...(kind !== 'audio' && { visualTransform: toApiTransform(item.visual_transform, canvas) }) };
  });
}

export function readDramaCompositionTimeline(timeline, composition) {
  const canvas = dimensions(composition);
  return timeline.map(item => {
    if (!item.kind) return item;
    const common = { type: item.kind, track: `${prefixes[item.kind]}${item.track + 1}`,
      start: item.startSeconds, duration: item.durationSeconds, hidden: item.hidden };
    if (item.kind === 'subtitle') return { ...common, text: item.text, style: readDramaSubtitleStyle(item.style) };
    return { ...common, clip_id: item.assetId, offset: item.sourceStartSeconds, speed: item.speed, volume: item.volume,
      muted: item.muted, has_audio: item.hasAudio, visual_transform: fromApiTransform(item.visualTransform, canvas),
      ...(item.kind === 'audio' && item.useSourceEnd === true && { useSourceEnd: true }) };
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
