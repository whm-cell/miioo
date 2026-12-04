/**
 * 将 Storyboard 生成相关模型接口响应转换为统一的选择器模型。
 * 只负责字段转换和能力读取，不调用 API、Store 或 React 状态。

 * 2026-10-23：模型目录仅采用服务器可用项，失败/空目录暂停提交并保留草稿。
 * 当前定义定位：normalizeStoryboardDurationOptions L11；normalizeStoryboardModelList L17。
 */
import { getVideoModelCapabilities } from '../config/index.js';
import { normalizeVideoModelList, sortVideoModelOptions } from './videoModelAdapter';
import { getAvailableVideoReferenceModes, isSeedanceVideoModel } from './videoModelCapabilities.js';

const frameModes = ['first_frame', 'last_frame', 'start_end'];
const storyboardVideoModes = [...frameModes, 'text_to_video', 'reference_subjects', 'full'];
const valuesOf = (modes, field) => [...new Set(modes.flatMap(mode => mode.parameters[field] ?? []))];
const maxOf = (modes, field) => Math.max(0, ...modes.map(mode => mode.parameters[field] ?? 0));

function videoCapabilitiesForStoryboard(modes) {
  return {
    supported_generation_modes: modes.map(mode => mode.mode),
    generation_reference_mode_map: Object.fromEntries(modes.map(({ mode }) => [mode, mode])),
    supported_resolutions: valuesOf(modes, 'resolutions'),
    supported_durations: valuesOf(modes, 'durations').filter(duration => duration >= 4 && duration <= 15),
    supported_aspect_ratios: valuesOf(modes, 'ratios'),
    max_reference_images: maxOf(modes, 'maxImages'),
    max_reference_videos: maxOf(modes, 'maxVideos'),
    max_reference_audios: maxOf(modes, 'maxAudios'),
    max_total_attachments: maxOf(modes, 'maxInputs'),
    supports_sound_effect: modes.some(mode => mode.parameters.generateAudio),
  };
}

function normalizePlatformVideoModels(list) {
  return sortVideoModelOptions(list.flatMap(item => {
    if (!item.video?.runnable) return [];
    const modes = item.video.modes.filter(mode => mode.supported && mode.parameters && storyboardVideoModes.includes(mode.mode));
    if (!modes.length) return [];
    const capabilities = videoCapabilitiesForStoryboard(modes);
    const label = item.name || item.modelId;
    return [{
      value: item.modelRef, label, modes, capabilities,
      sourceModelIds: [item.modelRef, item.modelId],
      is_default: item.preferences?.some(preference => preference.usage === 'video' && preference.effectiveDefault),
      resolutions: capabilities.supported_resolutions,
      durationRange: normalizeStoryboardDurationOptions(capabilities.supported_durations),
      availableReferenceModes: getAvailableVideoReferenceModes(capabilities),
      supportedGenerationModes: capabilities.supported_generation_modes,
      isSeedance: isSeedanceVideoModel({ modelId: item.modelId, modelName: label }),
      routeModels: Object.fromEntries(modes.map(mode => [mode.mode, {
        modelId: item.modelRef, capabilities: videoCapabilitiesForStoryboard([mode]),
      }])),
    }];
  }));
}

export function normalizeStoryboardDurationOptions(values = []) {
  return values
    .map((duration) => String(duration).endsWith('s') ? String(duration) : `${duration}s`)
    .filter((duration, index, list) => list.indexOf(duration) === index);
}

export function normalizeStoryboardModelList(data, category) {
  const list = Array.isArray(data) ? data : (data?.items || data?.models || []);
  if (category === 'video') {
    if (list.some(item => item.modelRef)) return normalizePlatformVideoModels(list);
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
        is_default: item.sourceModelIds?.some((id) => list.find((raw) => raw.model_id === id)?.is_default),
      };
    });
  }
  return list.filter(item => item.is_enabled !== false).map((item) => {
    if (item.image?.parameters) {
      const parameters = item.image.parameters;
      const resolutions = parameters.allowedSizes ?? [];
      return { value: item.modelRef, label: item.name, resolutions, imageParameters: parameters,
        is_default: item.preferences?.some(preference => preference.usage === 'image' && preference.effectiveDefault),
        capabilities: { supported_resolutions: resolutions, max_reference_images: parameters.allowGenerateReferences ? parameters.maxReferenceImages : 0 },
      };
    }
    const modelId = item.model_id || item.id;
    const capabilities = item.capabilities || {};
    const resolutions = (capabilities.supported_resolutions?.length
      ? capabilities.supported_resolutions
      : capabilities.supported_sizes) || [];
    let durationRange = null;
    if (category === 'video') {
      const durations = capabilities.supported_durations || [];
      durationRange = durations.length > 0
        ? normalizeStoryboardDurationOptions(durations)
        : capabilities.supported_duration_range || null;
      if (!durationRange) durationRange = getVideoModelCapabilities(modelId)?.outputVideo?.durationRange || null;
    }
    return {
      value: modelId,
      label: item.name || modelId,
      capabilities,
      resolutions,
      resolutionSizeMap: capabilities.resolution_size_map || {},
      durationRange,
      is_default: item.is_default,
    };
  });
}
