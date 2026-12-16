export const WORKBENCH_IMAGE_SETTINGS = ['aspect_ratio', 'size', 'n'];
export const WORKBENCH_IMAGE_FIELDS = ['prompt', ...WORKBENCH_IMAGE_SETTINGS, 'imageAssetIds'];
const VIDEO_ENUMS = { ratio: 'ratios', resolution: 'resolutions', durationSeconds: 'durations', audioSetting: 'audioSettings' };
const VIDEO_TOGGLES = ['generateAudio', 'watermark', 'offPeak'];
const VIDEO_FIELDS = ['prompt', 'mode', 'firstFrame', 'lastFrame', 'references', 'subjects',
  ...Object.keys(VIDEO_ENUMS), ...VIDEO_TOGGLES];
const AUDIO_CONTROLS = ['speed', 'volume', 'pitch'];
const EFFECT_CONTROLS = ['pitch', 'timbre', 'intensity'];
const FRAME_FIELDS = {
  first_frame: ['firstFrame'],
  last_frame: ['lastFrame'],
  start_end: ['firstFrame', 'lastFrame'],
};
export const IMAGE_REFERENCE_BYTES = 16 * 1024 ** 2;
export const IMAGE_REFERENCE_TOTAL_BYTES = 32 * 1024 ** 2;

export const VIDEO_MODE_LABELS = {
  text_to_video: '文生视频', first_frame: '首帧', last_frame: '尾帧', start_end: '首尾帧',
  full: '全能参考', reference_subjects: '主体参考', video_ref: '视频参考', video_edit: '视频编辑',
};

function pointCount(value) { return [...value].length; }

export function workbenchDefaultModel(models, usage, defaultModelRef) {
  const model = typeof defaultModelRef === 'string' ? models.find(item => item.modelRef === defaultModelRef) : undefined;
  return model ?? (usage === 'dubbing' || usage === 'voice' ? models[0] : undefined);
}

export function imageCapabilities(model) {
  const image = model?.image;
  const parameters = image?.parameters;
  if (!parameters) return null;
  const { allowedAspectRatios, allowedSizes, defaultSize, maxN, maxReferenceImages } = parameters;
  // 画布、漫剧及图片编辑还需要协议能力。
  const metadata = image.adaptation?.metadata?.image;
  const allowOutpaintGeometry = Boolean(metadata?.geometry);
  const async = metadata?.async ?? null;
  return {
    allowedAspectRatios, allowedSizes, defaultSize, maxN, maxReferenceImages,
    ...(parameters.allowedInputImageTypes && { allowedInputImageTypes: parameters.allowedInputImageTypes }),
    operations: (metadata?.modes ?? []).filter(operation => operation !== 'outpaint' || allowOutpaintGeometry),
    allowMaskPng: metadata?.mask?.format === 'png',
    allowOutpaintGeometry,
    async,
    requiresAsync: async?.operations?.includes('generate') === true,
  };
}

export function videoModes(capability) {
  return capability?.available === true
    ? capability.modes.filter(mode => mode.supported && mode.parameters && VIDEO_MODE_LABELS[mode.mode])
    : [];
}

export function audioCapabilities(model) {
  return model?.parameters ?? null;
}

export function videoReferenceControls(mode) {
  const parameters = mode?.parameters;
  const frameFields = FRAME_FIELDS[mode?.mode] ?? [];
  const referenceMode = ['full', 'video_ref', 'video_edit', 'reference_subjects'].includes(mode?.mode);
  const image = referenceMode && parameters?.maxImages > 0;
  const video = referenceMode && parameters?.maxVideos > 0 && mode.mode !== 'reference_subjects';
  const audio = referenceMode && parameters?.maxAudios > 0 && mode.mode !== 'reference_subjects';
  return {
    frameFields, image, video, audio,
    certifiedImages: parameters?.certifiedImages === true,
    certifiedVideos: parameters?.certifiedVideos === true,
  };
}

export function imageReferenceAllowed(capabilities) {
  return capabilities?.maxReferenceImages > 0;
}

export function checkImageReferenceSizes(entries) {
  if (entries.some(item => item?.size > IMAGE_REFERENCE_BYTES)) throw new Error('每张参考图片须不超过 16 MiB');
  if (entries.reduce((sum, item) => sum + (item?.size ?? 0), 0) > IMAGE_REFERENCE_TOTAL_BYTES) {
    throw new Error('参考图片合计须不超过 32 MiB');
  }
}

export function savedImageReferenceAssetIds(values) {
  return values.imageAssetIds ?? (values.imageAssetId ? [values.imageAssetId] : []);
}

export function imageParameterIssues(spec, values, references = values.imageAssetIds ?? []) {
  if (!spec) return ['图片模型已下架或当前不可用'];
  const { aspect_ratio: ratio, size, n } = values;
  const issues = [];
  if (ratio !== undefined && !spec.allowedAspectRatios?.includes(ratio)) issues.push('当前模型不支持参数 aspect_ratio');
  if (size !== undefined && !spec.allowedSizes?.includes(size)) issues.push('当前模型不支持参数 size');
  if (n !== undefined && (!Number.isInteger(n) || n < 1 || n > spec.maxN)) {
    issues.push(`当前模型不支持参数 n（${String(n)}），请重新选择数量`);
  }
  if (!Array.isArray(references) || references.some(assetId => typeof assetId !== 'string' || !assetId)) {
    issues.push('请选择已登记的参考图');
  } else if (references.length) {
    if (new Set(references).size !== references.length) issues.push('请移除重复的参考图');
    if (!imageReferenceAllowed(spec) || references.length > spec.maxReferenceImages) issues.push('参考图数量超过当前模型上限');
  }
  return issues;
}

export function imagePayloadParameters(values, spec) {
  const issues = imageParameterIssues(spec, values);
  if (issues.length) throw new Error(issues[0]);
  if (typeof values.prompt !== 'string' || !values.prompt.trim()) throw new Error('请输入图片提示词');
  const result = pickDefined(values, WORKBENCH_IMAGE_FIELDS);
  if (spec.maxN === 1) delete result.n;
  if (!result.imageAssetIds?.length) delete result.imageAssetIds;
  return result;
}

export function videoParameterIssues(parameters, mode, media = {}) {
  if (!mode?.parameters) return ['当前视频模型不支持此模式'];
  const spec = mode.parameters;
  const controls = videoReferenceControls(mode);
  const issues = [];
  const references = parameters.references ?? [];
  const subjects = parameters.subjects ?? [];
  const frames = ['firstFrame', 'lastFrame'].filter(key => parameters[key]);
  const refs = references.map(item => item.materialId ? media[item.materialId]?.mediaType : item.mediaType ?? 'image');
  if (Object.keys(parameters).some(key => !VIDEO_FIELDS.includes(key))) {
    issues.push(...Object.keys(parameters).filter(key => !VIDEO_FIELDS.includes(key)).map(key => `当前模式不支持参数 ${key}`));
  }
  for (const [field, source] of Object.entries(VIDEO_ENUMS)) {
    const choices = field === 'durationSeconds' && (refs.length || frames.length || subjects.length) && spec.referenceDurations?.length
      ? spec.referenceDurations : spec[source];
    if (parameters[field] !== undefined && !choices?.includes(parameters[field])) issues.push(`当前模式不支持参数 ${field}`);
  }
  if (spec.requiresResolution && !parameters.resolution) issues.push('请选择视频分辨率');
  for (const field of VIDEO_TOGGLES) {
    if (parameters[field] !== undefined && spec[field] !== true) issues.push(`当前模式不支持参数 ${field}`);
  }
  if (parameters.offPeak === true && parameters.generateAudio !== true) issues.push('错峰生成需要启用原声');
  if (frames.length !== controls.frameFields.length || frames.some(field => !controls.frameFields.includes(field))) {
    issues.push(controls.frameFields.length ? '请添加此模式要求的首帧或尾帧' : '当前模式不接受首尾帧');
  }
  if (references.length && refs.some(type => type && !controls[type])) issues.push('参考媒体类型与当前模式不符');
  if (references.some(item => item.materialId && !(media[item.materialId]?.mediaType === 'video' ? controls.certifiedVideos
    : media[item.materialId]?.mediaType === 'image' ? controls.certifiedImages : false))) {
    issues.push('当前模式不支持这些认证素材，或素材类型无法确认');
  }
  if (references.length && mode.mode === 'reference_subjects') issues.push('主体参考须以主体提交');
  if (subjects.length && mode.mode !== 'reference_subjects') issues.push('当前模式不支持主体参考');
  if (mode.mode === 'reference_subjects' && !subjects.length) issues.push('请添加至少一个主体参考');
  if (subjects.some(subject => !subject.name?.trim() || new TextEncoder().encode(subject.name).length > 128)) issues.push('主体名称不能为空，且最多 128 字节');
  if (subjects.length > spec.maxSubjects || subjects.some(subject => subject.images.length > spec.maxSubjectImages)) issues.push('主体或主体参考图数量超出上限');
  const pictures = refs.filter(type => type === 'image').length + frames.length + subjects.reduce((n, item) => n + item.images.length, 0);
  const videos = refs.filter(type => type === 'video').length;
  const audio = refs.filter(type => type === 'audio').length;
  if (pictures > spec.maxImages || videos > spec.maxVideos || audio > spec.maxAudios
    || refs.length + frames.length + subjects.reduce((n, item) => n + item.images.length, 0) > spec.maxInputs) {
    issues.push('参考媒体数量超出当前模式的上限');
  }
  if ((mode.mode === 'video_ref' || mode.mode === 'video_edit') && !videos) issues.push('此模式至少需要一段参考视频');
  if (mode.mode === 'full' && !refs.length) issues.push('全能参考模式至少需要一项参考素材');
  if (spec.referenceAudioRequiresVisual && audio && !pictures && !videos) issues.push('音频参考需要同时添加参考图或参考视频');
  if (spec.maxPromptCodepoints && pointCount(parameters.prompt ?? '') > spec.maxPromptCodepoints) {
    issues.push(`视频提示词最多 ${spec.maxPromptCodepoints} 个字符`);
  }
  return issues;
}

export function videoPayloadParameters(parameters, mode, media) {
  const issues = videoParameterIssues(parameters, mode, media);
  if (issues.length) throw new Error(issues[0]);
  if (!parameters.prompt?.trim()) throw new Error('请输入视频提示词');
  return pickDefined(parameters, VIDEO_FIELDS);
}

function insideRange(value, range) {
  return range != null && Number.isFinite(value) && value >= range.min && value <= range.max;
}

export function audioParameterIssues(parameters, spec) {
  if (!spec) return ['配音模型已下架或当前不可用'];
  const issues = [];
  for (const [key, value] of Object.entries(parameters)) {
    if (value === undefined) continue;
    let allowed;
    if (AUDIO_CONTROLS.includes(key)) allowed = insideRange(value, spec[key]) && (key !== 'pitch' || Number.isInteger(value));
    else if (key === 'format') allowed = spec.formats.includes(value);
    else if (key === 'emotion') allowed = spec.emotions?.includes(value);
    else if (key === 'voiceModify') {
      const effect = spec.voiceModify;
      const format = parameters.format ?? spec.defaultFormat;
      allowed = effect?.formats.includes(format) && Object.keys(value).length > 0 && Object.entries(value).every(([name, modified]) => name === 'soundEffects'
        ? effect.soundEffects.includes(modified)
        : EFFECT_CONTROLS.includes(name) && Number.isInteger(modified) && insideRange(modified, effect[name]));
    }
    if (!allowed) issues.push(`当前配音模型不支持参数 ${key}`);
  }
  return issues;
}

export function validateAudioText(text, spec) {
  if (!text?.trim()) throw new Error('请输入配音文本');
  if (pointCount(text) > spec.textMaxCodePoints || new TextEncoder().encode(text).length > spec.textMaxBytes) {
    throw new Error(`文本超过当前模型的 ${spec.textMaxCodePoints} 字符或 ${spec.textMaxBytes} 字节限制`);
  }
  if (!spec.textMarkers?.segmentedEmotion && /\{[^{}]*\}/u.test(text)) {
    throw new Error('当前模型未开放分段情绪，请在原文本中修改 {...} 标记');
  }
  if (!spec.textMarkers?.pause && /<#|#>/.test(text)) throw new Error('当前模型不支持停顿标记');
}

export function packVideoReference(entry) {
  if (Boolean(entry.assetId) === Boolean(entry.materialId)) throw new Error('每个参考槽须选择一个已就绪资产或一个认证素材');
  if (entry.materialId) return { materialId: entry.materialId };
  return { assetId: entry.assetId, ...(entry.mediaType ? { mediaType: entry.mediaType } : {}), ...(entry.role ? { role: entry.role } : {}) };
}

export function pickDefined(input, fields) {
  return Object.fromEntries(fields.filter(key => input[key] !== undefined).map(key => [key, input[key]]));
}
