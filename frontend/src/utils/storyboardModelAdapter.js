/**
 * 将 Storyboard 生成相关模型接口响应转换为统一的选择器模型。
 * 只负责字段转换和能力读取，不调用 API、Store 或 React 状态。
 *
 * 2026-10-23：模型目录仅采用服务器可用项，失败/空目录暂停提交并保留草稿。
 * 2026-12-04 根据调用方传入的平台默认引用标记选项，视频模式保留实际路由引用。
 * 2026-12-08 从图片目录读取参考图上限和各操作的异步要求。
 * 2026-12-12 保留同名模型的来源与真实引用，自定义视频按模式保留服务端参数。
 * 2026-12-12 单镜与批量按模式保留两类模型参数，展示名与上游型号不参与选模。
 * 2026-12-12 仅从带 modelRef 的 Mio 目录项生成图片和视频选项。
 * 当前定义定位：storyboardVideoMainRefs L87，storyboardVideoImages L113，storyboardVideoInputImages L169，storyboardSpeechDurations L181，hasStoryboardVideoPrompt L190，normalizeStoryboardDurationOptions L200，storyboardResolutionOptions L206，normalizeStoryboardModelList L215。
 * 2026-12-16 mainReferenceFormats L76 按选中模型计算主参考列的图片限制。
 */
import { sortVideoModelOptions } from './videoModelAdapter.js';
import { getAvailableVideoReferenceModes, storyboardVideoDurations } from './videoModelCapabilities.js';
import { distinguishProviderNames } from './ProviderModelOptions.js';
import { isStoryboardSubjectReference } from './storyboardDataAdapter.js';
import { normalizeStoryboardImageReferences } from './referenceMediaAdapter.js';
import { assetRefId } from './DramaShotFields.js';

const frameModes = ['first_frame', 'last_frame', 'start_end'];
const storyboardVideoModes = [...frameModes, 'text_to_video', 'reference_subjects', 'full'];
const valuesOf = (modes, field) => [...new Set(modes.flatMap(mode => mode.parameters[field] ?? []))];
function maxOf(modes, field) {
  const limits = modes.map(mode => mode.parameters[field]).filter(Number.isFinite);
  return limits.length ? Math.max(...limits) : undefined;
}

function videoCapabilitiesForStoryboard(modes) {
  return {
    supported_generation_modes: modes.map(mode => mode.mode),
    generation_reference_mode_map: Object.fromEntries(modes.map(({ mode }) => [mode, mode])),
    supported_resolutions: valuesOf(modes, 'resolutions'),
    supported_durations: [...new Set(modes.flatMap(storyboardVideoDurations))],
    supported_aspect_ratios: valuesOf(modes, 'ratios'),
    max_reference_images: maxOf(modes, 'maxImages'),
    max_reference_videos: maxOf(modes, 'maxVideos'),
    max_reference_audios: maxOf(modes, 'maxAudios'),
    max_total_attachments: maxOf(modes, 'maxInputs'),
    supports_sound_effect: modes.some(mode => mode.parameters.generateAudio),
  };
}

function normalizePlatformVideoModels(list, defaultModelRef) {
  return sortVideoModelOptions(list.flatMap(item => {
    if (!item.modelRef || item.video?.runnable !== true) return [];
    const modes = item.video.modes.filter(mode => mode.supported && mode.parameters && storyboardVideoModes.includes(mode.mode));
    if (!modes.length) return [];
    const capabilities = videoCapabilitiesForStoryboard(modes);
    const label = item.name || item.modelId;
    const custom = item.providerKind === 'custom';
    capabilities.modesByMode = Object.fromEntries(modes.map(({ mode, parameters }) => [mode, parameters]));
    const { full, reference_subjects: subjects } = capabilities.modesByMode;
    if (custom) {
      capabilities.max_reference_images = full && subjects ? Math.max(full.maxImages, subjects.maxSubjects)
        : full?.maxImages ?? subjects?.maxSubjects;
      capabilities.max_reference_videos = full?.maxVideos;
      capabilities.max_reference_audios = full?.maxAudios;
    }
    return [{
      value: item.modelRef, rawModelId: item.modelId, providerKind: item.providerKind, label, modes, capabilities,
      providerName: item.providerName,
      is_default: item.modelRef === defaultModelRef,
      resolutions: capabilities.supported_resolutions,
      durationRange: normalizeStoryboardDurationOptions(capabilities.supported_durations),
      availableReferenceModes: getAvailableVideoReferenceModes(capabilities),
      supportedGenerationModes: capabilities.supported_generation_modes,
      routeModels: Object.fromEntries(modes.map(mode => [mode.mode, {
        modelId: item.modelRef, capabilities: videoCapabilitiesForStoryboard([mode]),
      }])),
    }];
  }));
}

// 主参考列添加普通图片，视频由纯文本或主体模式转入全能参考。
export function mainReferenceFormats(tab, imageForm, videoForm, images, videos) {
  if (tab === 'image' || (!tab && imageForm?.model && !videoForm?.model)) {
    const item = images.models.find(model => model.modelRef === imageForm?.model) ?? images.defaultModel;
    return item?.image?.parameters?.allowedInputImageTypes;
  }
  const video = videos?.find(item => item.value === videoForm?.model) ?? videos?.find(item => item.is_default);
  const modes = video?.capabilities.modesByMode;
  return (modes?.full ?? modes?.text_to_video ?? modes?.reference_subjects)?.allowedInputMedia?.image;
}

// 后端只编入定稿图或已绑定的认证角色，单独的主体编号不能作为视觉素材。
export function storyboardVideoMainRefs(refs = [], subjectsById, model) {
  const allowBoundMaterial = model?.providerKind === 'onelink' && model.capabilities.modesByMode.full?.maxImages > 0;
  const subjects = new Map();
  const images = [];
  for (const ref of refs) {
    if (ref.uploading) continue;
    if (isStoryboardSubjectReference(ref) || ref.materialId) {
      const subjectId = ref.subjectId ?? ref.subject_id ?? ref.id ?? ref.materialId;
      const subject = subjectsById?.get(subjectId);
      const materialId = subject ? subject.materialId : ref.materialId;
      if (allowBoundMaterial && materialId) {
        subjects.set(subjectId, { ...ref, subjectId, materialId, name: subject?.name ?? ref.name });
        continue;
      }
      const assetId = subject ? subject.primaryAssetId ?? subject.primary_asset_id : ref.assetId ?? ref.asset_id;
      if (assetId || (subject ? subject.imageUrl : !ref.materialId && ref.url)) {
        subjects.set(subjectId, { ...ref, subjectId, assetId, materialId: undefined, contentType: subject?.contentType ?? ref.contentType });
      }
    } else {
      const assetId = assetRefId(ref);
      if (assetId) images.push({ ...ref, assetId, role: '镜头参考' });
    }
  }
  return { subjects, images };
}

export function storyboardVideoImages(mainImages, images = []) {
  // 旧表单中的镜头参考可能已被删掉，仅合并面板单独添加的图片。
  const manual = images.filter(item => item.role !== '镜头参考').map(item => ({ ...item, assetId: assetRefId(item) }));
  return normalizeStoryboardImageReferences({ subjects: mainImages, images: manual });
}

function fallbackReferenceImageName(item) {
  return item?.name
    || (item?.url ? item.url.split('/').pop()?.split('?')[0]?.replace(/\.[^.]+$/, '') || '参考图' : '参考图');
}

export function storyboardPromptReferenceItems({
  chars = [],
  scenes = [],
  props = [],
  refSubjects = [],
  refImages = [],
  refVideos = [],
  refAudios = [],
} = {}) {
  const items = [];
  const seenSubjectIds = new Set();
  for (const [list, type] of [[chars, 'char'], [scenes, 'scene'], [props, 'prop']]) {
    for (const subject of list) {
      if (!subject?.id || !subject?.name || seenSubjectIds.has(subject.id)) continue;
      seenSubjectIds.add(subject.id);
      items.push({ id: subject.id, name: subject.name, _type: type });
    }
  }
  const seenNonSubjectKeys = new Set();
  const pushImage = (item) => {
    if (!item) return;
    const subjectId = item.subjectId ?? item.subject_id;
    if ((subjectId && seenSubjectIds.has(subjectId)) || (item.id && seenSubjectIds.has(item.id))) return;
    const rawType = item._type || item.type;
    if (rawType === 'char' || rawType === 'scene' || rawType === 'prop') {
      if (item.id) seenSubjectIds.add(item.id);
      items.push({ id: item.id, name: item.name || '参考主体', _type: rawType });
      return;
    }
    const key = item.assetId ?? item.asset_id ?? item.id ?? item.url;
    if (key && seenNonSubjectKeys.has(key)) return;
    if (key) seenNonSubjectKeys.add(key);
    items.push({ id: item.id ?? key, name: fallbackReferenceImageName(item), _type: 'image' });
  };
  refSubjects.forEach(pushImage);
  refImages.forEach(pushImage);
  refVideos.forEach((video) => {
    if (video) items.push({ id: video.id, name: video.name || '参考视频', _type: 'video' });
  });
  refAudios.forEach((audio) => {
    if (audio) items.push({ id: audio.id, name: audio.name || '参考音频', _type: 'audio' });
  });
  return items;
}

export function storyboardVideoInputImages(modes, subjects, images, hasOtherMedia) {
  // 先按素材来源判断是否只提交主体。同一张图一旦被手工引用，仍需走 full。
  if (modes?.reference_subjects && !images.length && !hasOtherMedia) {
    return { images: subjects, subjectCount: subjects.length };
  }
  const all = [...subjects, ...images];
  if (!modes?.full) return { images: all, subjectCount: 0 };
  // full 仅在校验和计数时合并相同资产，保留原表单中的主体和手工图片。
  const unique = new Map(all.map(item => [assetRefId(item) ?? item, item]));
  return { images: [...unique.values()], subjectCount: 0 };
}

export function storyboardSpeechDurations(shot, model, sound, globalVoices) {
  if (model?.providerKind !== 'onelink' || sound === false) return [];
  return (shot.narration?.segments ?? []).flatMap(line => {
    const voiceRef = line.voiceRef ?? globalVoices?.[line.subjectId ?? line.subject_id ?? line.role]?.voice_id;
    const clip = line.audioByVoice?.[voiceRef];
    return line.role?.trim() && line.lines?.trim() && clip?.assetId ? [clip.durationMs] : [];
  });
}

export function hasStoryboardVideoPrompt(shot, prompt, modesByMode, sound) {
  if (prompt?.trim()) return true;
  if (!modesByMode) return false;
  // 只检查后端实际编入提示词的镜头正文。默认机位、时长和编辑前的字段不能代替输入。
  if ([shot.description, shot.lightShadow, shot.ambientSound, shot.shotGoal, shot.emotionalTone,
    shot.bgmMood, ...(shot.soundEffects ?? [])].some(value => value?.trim())) return true;
  const generateAudio = modesByMode.text_to_video?.generateAudio ? sound : undefined;
  return generateAudio !== false && Boolean(shot.narration?.segments?.some(line => line.role?.trim() && line.lines?.trim()));
}

export function normalizeStoryboardDurationOptions(values = []) {
  return values
    .map((duration) => String(duration).endsWith('s') ? String(duration) : `${duration}s`)
    .filter((duration, index, list) => list.indexOf(duration) === index);
}

export function storyboardResolutionOptions(model, projectRatio) {
  const resolutions = model?.resolutions ?? [];
  if (!projectRatio || !model?.resolutionSizeMap) return resolutions;
  return resolutions.filter(resolution => {
    const ratios = Object.keys(model.resolutionSizeMap[resolution] ?? {});
    return ratios.length === 0 || ratios.includes(projectRatio);
  });
}

export function normalizeStoryboardModelList(data, category, defaultModelRef) {
  const list = Array.isArray(data) ? data : (data?.items || data?.models || []);
  if (category === 'video') {
    return distinguishProviderNames(normalizePlatformVideoModels(list, defaultModelRef));
  }
  return distinguishProviderNames(list.flatMap((item) => {
    if (!item.modelRef || item.image?.runnable !== true || !item.image.parameters) return [];
    const parameters = item.image.parameters;
    const resolutions = parameters.allowedSizes ?? [];
    const imageParameters = {
      allowedAspectRatios: parameters.allowedAspectRatios,
      ...(parameters.allowedInputImageTypes && { allowedInputImageTypes: parameters.allowedInputImageTypes }),
      asyncOperations: item.image.adaptation?.metadata?.image?.async?.operations ?? [],
    };
    return [{ value: item.modelRef, label: item.name || item.modelId, providerName: item.providerName, resolutions, imageParameters,
      is_default: item.modelRef === defaultModelRef,
      capabilities: { supported_resolutions: resolutions, max_reference_images: parameters.maxReferenceImages ?? 0 },
    }];
  }));
}
