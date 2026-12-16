/** 画布视频直连素材与能力校验。
 * 2026-11-09：参考上限区分「能力未加载」与「真实 0」；未知期间不标红、不拦截，回填后按真实值判定。
 * 2026-12-12：连线和参考素材校验读取当前模式的总上限及音频伴随要求。
 * 2026-12-12：视频参考和编辑模式要求至少一条视频，数量上限由当前能力决定。
 */
import { referenceFormatIssue } from '../../utils/MediaInputFormats.js';
import { setCanvasSelection } from './CanvasGroups.js';

const TYPES = ['text', 'image', 'video', 'audio'];
const MEDIA_TYPES = ['image', 'video', 'audio'];
const TYPE_LABELS = { image: '图片', video: '视频', audio: '音频' };
const find = (nodes, id) => nodes.find((node) => node.id === id);
// 未声明能力返回 undefined（未知），与「模型真实上限为 0」区分开；未知不参与溢出比较。
const limit = (value) => Number.isInteger(value) && value >= 0 ? value : undefined;

function getCanvasVideoLimits(capabilities = {}, mode) {
  const limits = {
    image: limit(capabilities.max_reference_images),
    video: limit(capabilities.max_reference_videos),
    audio: limit(capabilities.max_reference_audios),
  };
  if (['text_to_video', 'first_frame', 'last_frame', 'start_end'].includes(mode)) {
    limits.image = ['first_frame', 'last_frame'].includes(mode) ? 1 : mode === 'start_end' ? 2 : 0;
    limits.video = 0;
    limits.audio = 0;
  }
  return limits;
}

function getCanvasVideoMediaRule(capabilities = {}, mode) {
  return {
    limits: getCanvasVideoLimits(capabilities, mode),
    totalLimit: limit(capabilities.max_total_attachments),
    requiredImages: ['first_frame', 'last_frame'].includes(mode) ? 1 : mode === 'start_end' ? 2 : 0,
    requiredVideos: ['video_ref', 'video_edit'].includes(mode) ? 1 : 0,
    audioNeedsCompanion: capabilities.referenceAudioRequiresVisual === true,
  };
}

function countCanvasVideoMedia(types, rule) {
  const counts = { image: 0, video: 0, audio: 0 };
  let total = 0;
  let overflowType = '';
  for (const type of types) {
    if (!MEDIA_TYPES.includes(type)) continue;
    counts[type] += 1;
    total += 1;
    // limits[type] 为 undefined 表示能力未加载；与未知数值比较恒为 false，不判定溢出。
    if (!overflowType && counts[type] > rule.limits[type]) overflowType = type;
  }
  return { counts, total, overflowType };
}

export function validateCanvasVideoMedia(types, capabilities, _model, mode, { final = false } = {}) {
  const rule = getCanvasVideoMediaRule(capabilities, mode);
  const status = countCanvasVideoMedia(types, rule);
  if (status.overflowType) {
    const type = status.overflowType;
    const max = rule.limits[type];
    return { allowed: false, message: max === 0
      ? `当前参考模式不支持${TYPE_LABELS[type]}素材`
      : `当前参考模式最多支持${max}${type === 'image' ? '张' : '条'}${TYPE_LABELS[type]}素材` };
  }
  if (status.total > rule.totalLimit) return { allowed: false, message: '参考素材总数超出当前模型上限' };
  if (final && rule.requiredImages && status.counts.image !== rule.requiredImages) {
    return { allowed: false, message: `当前参考模式需要${rule.requiredImages}张图片素材` };
  }
  if (final && status.counts.video < rule.requiredVideos) {
    return { allowed: false, message: `当前参考模式需要${rule.requiredVideos}条视频素材` };
  }
  if (final && rule.audioNeedsCompanion && status.counts.audio > 0
    && status.counts.image + status.counts.video === 0) {
    return { allowed: false, message: '音频参考需要同时添加参考图或参考视频' };
  }
  return { allowed: true, message: '' };
}

export function validateCanvasVideoReferenceAddition(nodes, targetId, asset) {
  const target = find(nodes, targetId);
  if (target?.type !== 'video' || !MEDIA_TYPES.includes(asset?.asset_type)) return { allowed: false, message: '请选择有效的参考素材' };
  const issue = referenceFormatIssue(asset, target.data.videoCapabilities?.allowedInputMedia);
  if (issue) return { allowed: false, message: issue };
  const existingTypes = getCanvasVideoSourceIds(target).map((id) => {
    const source = find(nodes, id);
    return source?.data.asset?.asset_type || source?.type;
  }).filter((type) => MEDIA_TYPES.includes(type));
  return validateVideoAddition(existingTypes, asset.asset_type, target.data.videoCapabilities, target.data.generationMode);
}

// 新增只检查候选类型及总名额，不因其他类型已有超限而拒绝。
function validateVideoAddition(types, type, capabilities, mode) {
  const rule = getCanvasVideoMediaRule(capabilities, mode);
  const count = types.filter((existing) => existing === type).length;
  // 上限未知（undefined）时不拦截新增，等能力回填后由溢出判定兜底。
  if (count >= rule.limits[type]) return { allowed: false, message: rule.limits[type] === 0
    ? `当前参考模式不支持${TYPE_LABELS[type]}素材`
    : `当前参考模式最多支持${rule.limits[type]}${type === 'image' ? '张' : '条'}${TYPE_LABELS[type]}素材` };
  if (types.length >= rule.totalLimit) return { allowed: false, message: '参考素材总数已达到当前模型上限' };
  return { allowed: true, message: '' };
}

export function getCanvasVideoSourceIds(target) {
  return [...new Set([
    ...(target?.data.videoSourceIds || []),
    ...(target?.data.textSourceIds || []),
    ...(target?.data.referenceInputs ?? []).toSorted((a, b) => a.slot - b.slot).map((input) => input.sourceId),
  ])].filter((id) => id !== target?.id);
}

export function isCanvasVideoConnection(nodes, connection) {
  const source = find(nodes, connection.source);
  const target = find(nodes, connection.target);
  return TYPES.includes(source?.type) && target?.type === 'video' && source.id !== target.id
    && (!connection.sourceHandle || connection.sourceHandle === `${source.type}-output`)
    && (!connection.targetHandle || connection.targetHandle === 'video-input');
}

export function getCanvasVideoReferenceStatus(nodes, targetId, capabilities, sourceIds) {
  const target = find(nodes, targetId);
  const caps = capabilities || target?.data.videoCapabilities || {};
  const mode = caps.selectedGenerationMode || target?.data.generationMode;
  const rule = getCanvasVideoMediaRule(caps, mode);
  const counts = { image: 0, video: 0, audio: 0 };
  const mediaSourceIds = [];
  const overflowSourceIds = [];
  for (const id of sourceIds || getCanvasVideoSourceIds(target)) {
    const source = find(nodes, id);
    const type = source?.data.asset?.asset_type || source?.type;
    if (!Object.hasOwn(counts, type)) continue;
    mediaSourceIds.push(id);
    counts[type] += 1;
    // 能力未加载时 limits[type] 为 undefined，比较恒为 false，不标记溢出。
    if (counts[type] > rule.limits[type] || mediaSourceIds.length > rule.totalLimit
      || referenceFormatIssue(source.data.asset, caps.allowedInputMedia, type)) overflowSourceIds.push(id);
  }
  return { mediaSourceIds, overflowSourceIds, canGenerate: overflowSourceIds.length === 0 };
}

export function canConnectCanvasVideo(nodes, connection, capabilities) {
  if (!isCanvasVideoConnection(nodes, connection)) return false;
  const target = find(nodes, connection.target);
  const source = find(nodes, connection.source);
  if (source.type === 'text' || getCanvasVideoSourceIds(target).includes(source.id)) return true;
  const caps = capabilities || target.data.videoCapabilities || {};
  const types = getCanvasVideoSourceIds(target).map((id) => {
    const item = find(nodes, id);
    return item?.data.asset?.asset_type || item?.type;
  }).filter((type) => MEDIA_TYPES.includes(type));
  return validateVideoAddition(types, source.data.asset?.asset_type || source.type, caps,
    caps.selectedGenerationMode || target.data.generationMode).allowed;
}

export function connectCanvasVideo(nodes, connection, capabilities, { retainInvalid = false } = {}) {
  if (!isCanvasVideoConnection(nodes, connection)
    || (!retainInvalid && !canConnectCanvasVideo(nodes, connection, capabilities))) return nodes;
  return setCanvasSelection(nodes.map((node) => node.id === connection.target ? {
    ...node, data: { ...node.data, videoSourceIds: [...new Set([...getCanvasVideoSourceIds(node), connection.source])], persistenceState: 'draft' },
  } : node), [connection.target], true);
}

export function disconnectCanvasVideo(nodes, targetId, sourceId) {
  return nodes.map((node) => node.id === targetId ? { ...node, data: { ...node.data,
    videoSourceIds: (node.data.videoSourceIds || []).filter((id) => id !== sourceId),
    textSourceIds: (node.data.textSourceIds || []).filter((id) => id !== sourceId),
    referenceInputs: (node.data.referenceInputs || []).filter((input) => input.sourceId !== sourceId),
  } } : node);
}

export function getCanvasVideoEdges(nodes) {
  return nodes.filter((node) => node.type === 'video').flatMap((target) => {
    const status = getCanvasVideoReferenceStatus(nodes, target.id);
    return getCanvasVideoSourceIds(target).filter((id) => TYPES.includes(find(nodes, id)?.type)).map((id) => {
      const overflow = status.overflowSourceIds.includes(id);
      return { id: `video-material:${id}:${target.id}`, source: id, target: target.id,
        sourceHandle: `${find(nodes, id).type}-output`, targetHandle: 'video-input', data: { overflow },
        className: overflow ? 'canvas-edge--overflow' : undefined,
        style: { stroke: overflow ? 'var(--color-text-danger)' : 'var(--color-stroke-accent)', strokeWidth: 2 } };
    });
  });
}
