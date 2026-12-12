/**
 * 将 Storyboard 生成相关模型接口响应转换为统一的选择器模型。
 * 只负责字段转换和能力读取，不调用 API、Store 或 React 状态。

 * 2026-10-23：模型目录仅采用服务器可用项，失败/空目录暂停提交并保留草稿。
 * 2026-12-04 根据调用方传入的平台默认引用标记选项，视频模式保留实际路由引用。
 * 2026-12-08 从图片目录读取参考图上限和各操作的异步要求。
 * 2026-12-12 保留同名模型的来源与真实引用，自定义视频按模式保留服务端参数。
 * 当前定义定位：storyboardVideoMainRefs L72，storyboardVideoImages L91，normalizeStoryboardDurationOptions L97，storyboardResolutionOptions L103，normalizeStoryboardModelList L112。
 */
import { getVideoModelCapabilities } from '../config/index.js';
import { normalizeVideoModelList, sortVideoModelOptions } from './videoModelAdapter';
import { getAvailableVideoReferenceModes, isSeedanceVideoModel, storyboardVideoDurations } from './videoModelCapabilities.js';
import { distinguishProviderNames } from './ProviderModelOptions.js';
import { isStoryboardSubjectReference } from './storyboardDataAdapter.js';
import { normalizeStoryboardImageReferences } from './referenceMediaAdapter.js';
import { assetRefId } from './DramaShotFields.js';

const frameModes = ['first_frame', 'last_frame', 'start_end'];
const storyboardVideoModes = [...frameModes, 'text_to_video', 'reference_subjects', 'full'];
const valuesOf = (modes, field) => [...new Set(modes.flatMap(mode => mode.parameters[field] ?? []))];
const maxOf = (modes, field) => Math.max(0, ...modes.map(mode => mode.parameters[field] ?? 0));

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
    if (custom) {
      capabilities.customModes = Object.fromEntries(modes.map(({ mode, parameters }) => [mode, parameters]));
      const { full, reference_subjects: subjects } = capabilities.customModes;
      capabilities.max_reference_images = Math.max(full?.maxImages ?? 0, subjects?.maxSubjects ?? 0);
      capabilities.max_reference_videos = full?.maxVideos ?? 0;
      capabilities.max_reference_audios = full?.maxAudios ?? 0;
    }
    return [{
      value: item.modelRef, label, modes, capabilities,
      providerName: item.providerName, modelName: label,
      sourceModelIds: custom ? [item.modelRef] : [item.modelRef, item.modelId],
      is_default: item.modelRef === defaultModelRef,
      resolutions: capabilities.supported_resolutions,
      durationRange: normalizeStoryboardDurationOptions(capabilities.supported_durations),
      availableReferenceModes: getAvailableVideoReferenceModes(capabilities),
      supportedGenerationModes: capabilities.supported_generation_modes,
      isSeedance: !custom && isSeedanceVideoModel({ modelId: item.modelId, modelName: label }),
      routeModels: Object.fromEntries(modes.map(mode => [mode.mode, {
        modelId: item.modelRef, capabilities: videoCapabilitiesForStoryboard([mode]),
      }])),
    }];
  }));
}

// 主参考列是本次镜头编辑的依据。仅有主体编号而没有定稿图时，后端不会编入视频素材。
export function storyboardVideoMainRefs(refs = [], subjectsById) {
  const subjects = new Map();
  const images = [];
  for (const ref of refs) {
    if (ref.uploading) continue;
    if (isStoryboardSubjectReference(ref)) {
      const subjectId = ref.subjectId ?? ref.subject_id ?? ref.id;
      const subject = subjectsById?.get(subjectId);
      const available = subject ? subject.primaryAssetId ?? subject.primary_asset_id ?? subject.imageUrl
        : ref.assetId ?? ref.asset_id ?? ref.url;
      if (available) subjects.set(subjectId, { ...ref, subjectId });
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
    if (list.some(item => item.modelRef)) return distinguishProviderNames(normalizePlatformVideoModels(list, defaultModelRef));
    return sortVideoModelOptions(normalizeVideoModelList(list)).map((item) => {
      const capabilities = item.capabilities || {};
      const resolutions = (capabilities.supported_resolutions?.length
        ? capabilities.supported_resolutions
        : capabilities.supported_sizes) || [];
      const durations = capabilities.supported_durations || [];
      return {
        ...item,
        resolutions,
        resolutionSizeMap: capabilities.resolution_size_map || {},
        durationRange: durations.length > 0
          ? normalizeStoryboardDurationOptions(durations)
          : capabilities.supported_duration_range || getVideoModelCapabilities(item.value)?.outputVideo?.durationRange || null,
        is_default: Boolean(defaultModelRef && item.value === defaultModelRef
          && Object.values(item.routeModels).every(route => route.modelId === defaultModelRef)),
      };
    });
  }
  return distinguishProviderNames(list.flatMap((item) => {
    if (item.modelRef) {
      if (item.image?.runnable !== true || !item.image.parameters) return [];
      const parameters = item.image.parameters;
      const resolutions = parameters.allowedSizes ?? [];
      const imageParameters = {
        allowedAspectRatios: parameters.allowedAspectRatios,
        asyncOperations: item.image.adaptation?.metadata?.image?.async?.operations ?? [],
      };
      return [{ value: item.modelRef, label: item.name || item.modelId, providerName: item.providerName, resolutions, imageParameters,
        is_default: item.modelRef === defaultModelRef,
        capabilities: { supported_resolutions: resolutions, max_reference_images: parameters.maxReferenceImages ?? 0 },
      }];
    }
    if (item.is_enabled === false) return [];
    const modelId = item.model_id || item.id;
    const capabilities = item.capabilities || {};
    const resolutions = (capabilities.supported_resolutions?.length
      ? capabilities.supported_resolutions
      : capabilities.supported_sizes) || [];
    return [{
      value: modelId,
      label: item.name || modelId,
      capabilities,
      resolutions,
      resolutionSizeMap: capabilities.resolution_size_map || {},
      durationRange: null,
      is_default: Boolean(defaultModelRef && modelId === defaultModelRef),
    }];
  }));
}
