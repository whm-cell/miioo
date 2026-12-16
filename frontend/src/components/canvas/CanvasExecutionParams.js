import { referenceFormatIssue } from '../../utils/MediaInputFormats.js';
import { getCanvasAudioAuthoredText } from './CanvasTextAudio.js';
import { getCanvasDirectUpstreamIds } from './CanvasOperationGuards.js';
import { getCanvasVideoSourceIds } from './CanvasVideoGeneration.js';

const hasText = (value) => typeof value === 'string' && value.trim().length > 0;
const values = (entries) => Object.fromEntries(Object.entries(entries).filter(([, value]) => value !== undefined));

function canvasVideoSubjects(node, media) {
  const images = new Map(media.filter(item => item.type === 'image').map(item => [item.id, item.data]));
  const subjects = getCanvasVideoSourceIds(node).flatMap(id => {
    const data = images.get(id);
    if (!data) return [];
    const result = data.canvasPendingResult?.at(-1)?.value ?? data.canvasNodeState?.currentResult ?? data.documentMedia;
    return result?.assetId ? [{ name: data.label?.trim() || '参考主体', images: [{ assetId: result.assetId }] }] : [];
  });
  // 保留所有原名，避免给重名项加的序号抢占后续节点已有的名字。
  const reserved = new Set(subjects.map(subject => subject.name));
  const seen = new Set();
  const encoder = new TextEncoder();
  for (const subject of subjects) {
    const { name } = subject;
    if (encoder.encode(name).length > 128) throw new Error('参考主体名称最多 128 字节，请缩短图片节点名称');
    if (!seen.has(name)) {
      seen.add(name);
      continue;
    }
    let index = 2;
    do {
      const suffix = ` ${index++}`;
      const { read } = encoder.encodeInto(name, new Uint8Array(128 - suffix.length));
      subject.name = name.slice(0, read).trimEnd() + suffix;
    } while (reserved.has(subject.name));
    reserved.add(subject.name);
  }
  return subjects;
}

function validateInputFormats(upstream, allowed) {
  for (const source of upstream) {
    if (source.type === 'text') continue;
    const issue = referenceFormatIssue(source.data.asset ?? {}, allowed, source.type);
    if (issue) throw new Error(issue);
  }
}

export function buildCanvasExecution(node, nodes, { prompt, model, params = {}, capabilities } = {}) {
  const type = node.type;
  const sources = new Set(getCanvasDirectUpstreamIds(node));
  const upstream = nodes.filter((item) => sources.has(item.id));
  const hasUpstreamText = upstream.some((item) => item.type === 'text' && hasText(item.data.content));
  const authored = type === 'audio' ? getCanvasAudioAuthoredText(node, prompt) : prompt;
  const instruction = hasText(authored) ? authored : undefined;
  if (!instruction && !hasUpstreamText) throw new Error(type === 'audio' ? '请输入台词或连接有结果的上游文本' : '请输入提示词或连接有结果的上游文本');
  if (type !== 'text' && !model) throw new Error('请选择可用模型');
  if (type === 'text') return { operation: 'text.generate', modelRef: model || undefined, parameters: values({ prompt: instruction }) };
  if (type === 'image') {
    const spec = capabilities;
    if (!spec) throw new Error('请选择可用的图片模型');
    validateInputFormats(upstream, spec.allowedInputImageTypes);
    const { count } = params;
    // 单张路由可能不接受显式 n，原生图片任务省略时默认生成一张。
    const n = spec.maxN > 1 && Number.isInteger(count) && count >= 1 && count <= spec.maxN ? count : undefined;
    return { operation: 'image.generate', modelRef: model, parameters: values({
      prompt: instruction,
      n,
      size: spec.allowedSizes?.includes(params.resolution) ? params.resolution : undefined,
      aspectRatio: spec.allowedAspectRatios?.includes(params.ratio) ? params.ratio : undefined,
      async: spec.requiresAsync ? true : undefined,
    }) };
  }
  if (type === 'video') {
    const mode = params.refMode;
    const spec = capabilities?.modes?.find((entry) => entry.mode === mode && entry.supported)?.parameters;
    if (!spec || !capabilities.capabilitiesVersion) throw new Error('请先确认当前模型及视频模式');
    validateInputFormats(upstream, spec.allowedInputMedia);
    const duration = Number(params.duration);
    const media = upstream.filter((item) => item.type !== 'text');
    const durationAllowed = spec.durations?.includes(duration)
      && (!media.length || !spec.referenceDurations?.length || spec.referenceDurations.includes(duration));
    const certs = media.filter((item) => item.data.asset?.materialId);
    if (certs.some((item) => item.type === 'image' ? !spec.certifiedImages : !spec.certifiedVideos)) throw new Error('当前视频模式不支持已连接的认证素材');
    if (media.length && mode === 'text_to_video') throw new Error('文生视频模式不接受媒体连线，请切换模式或移除媒体连线');
    if (media.length > spec.maxInputs) throw new Error('参考素材总数超出当前模型上限');
    if (spec.referenceAudioRequiresVisual && media.length && media.every(item => item.type === 'audio')) {
      throw new Error('音频参考需要同时添加参考图或参考视频');
    }
    const subjects = mode === 'reference_subjects' ? canvasVideoSubjects(node, media) : undefined;
    if (spec.requiresResolution && !spec.resolutions?.includes(params.resolution)) throw new Error('请选择当前模式支持的视频分辨率');
    return {
      operation: 'video.generate', modelRef: model, expectedCapabilitiesVersion: capabilities.capabilitiesVersion,
      parameters: values({
        prompt: instruction, mode, subjects,
        ratio: spec.ratios?.includes(params.ratio) ? params.ratio : undefined,
        resolution: spec.resolutions?.includes(params.resolution) ? params.resolution : undefined,
        durationSeconds: durationAllowed ? duration : undefined,
        generateAudio: spec.generateAudio ? params.soundEnabled : undefined,
      }),
    };
  }
  if (!params.voiceRef) throw new Error('请选择可用配音音色');
  const range = (field, value) => {
    const spec = capabilities?.[field];
    return spec && Number.isFinite(value) && value >= spec.min && value <= spec.max ? value : undefined;
  };
  const options = values({ speed: range('speed', params.speed), pitch: range('pitch', params.pitch),
    volume: range('volume', params.volume),
  });
  return { operation: 'audio.generate', modelRef: model,
    parameters: values({ voiceRef: params.voiceRef, text: instruction, parameters: Object.keys(options).length ? options : undefined }),
  };
}

export function buildCanvasVideoEdit(options, targetNodeId) {
  return options.mode === 'frame_extract'
    ? { operation: 'video.extract_frame', parameters: { timestampSeconds: options.timestamp, targetNodeId } }
    : { operation: 'video.trim', parameters: { startSeconds: options.start_time, endSeconds: options.end_time, targetNodeId } };
}
