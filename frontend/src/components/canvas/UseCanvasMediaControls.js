/**
 * @structure-index
 * useCanvasMediaControls L21：读取节点模型、路由能力与图片编辑场景，控件由节点外壳编排。
 * 2026-12-04：图片与视频无有效手选时使用目录确认的默认引用。
 * 2026-12-08：图片数量与参考图上限使用当前目录的参数。
 * 2026-12-09：从同一次图片目录读取局部重绘场景可用状态 L24。
 * 2026-12-09：读取智能超清场景 L25，向外传递可用状态和支持档位 L67–L68。
 * 2026-12-10：从现有目录读取平台扩图可用状态 L26，供工具栏和编辑入口使用。
 */
import { useMemo } from 'react';
import { getAuthRequestSignal } from '../../api/request';
import { showGlobalToast } from '../../stores/toastStore';
import { useCreationParamsState } from '../creation/useCreationParamsState';
import { useWorkbenchModelDirectory, useWorkbenchVideoCapabilities } from '../creation/useWorkbenchModels';
import { OUTPAINT_SCENE, SMART_UPSCALE_SCENE } from '../../utils/MediaEditPolicy';
import { VIDEO_MODE_LABELS, audioCapabilities, imageCapabilities, videoModes, workbenchDefaultModel } from '../../utils/WorkbenchParameters';

const option = (value) => ({ value, label: value });
const CONNECTABLE_VIDEO_MODES = new Set(['text_to_video', 'first_frame', 'last_frame', 'start_end', 'full', 'video_ref', 'video_edit', 'reference_subjects']);

export function useCanvasMediaControls(nodeType, selectedModel, selectedMode, active, onModelChange, onGenerationModeChange) {
  const genType = nodeType === 'audio' ? 'dubbing' : nodeType;
  const directory = useWorkbenchModelDirectory(genType, active && nodeType !== 'text');
  const inpaintAvailable = nodeType === 'image' && directory.scenes?.['image.inpaint']?.available === true;
  const upscaleScene = nodeType === 'image' ? directory.scenes?.[SMART_UPSCALE_SCENE] : undefined;
  const outpaintAvailable = nodeType === 'image' && directory.scenes?.[OUTPAINT_SCENE]?.available === true;
  const selected = selectedModel && directory.models.find(row => row.modelRef === selectedModel || row.modelId === selectedModel);
  const item = selected || workbenchDefaultModel(directory.models, genType, directory.defaultModel?.modelRef);
  const requestModel = item?.modelRef;
  const video = useWorkbenchVideoCapabilities(nodeType === 'video' ? requestModel : null);
  const image = useMemo(() => nodeType === 'image' ? imageCapabilities(item) : null, [nodeType, item]);
  const modes = useMemo(() => videoModes(video.capability).filter((entry) => CONNECTABLE_VIDEO_MODES.has(entry.mode)), [video.capability]);
  const activeMode = modes.find((entry) => entry.mode === selectedMode) ?? modes[0];
  const videoSpec = activeMode?.parameters;
  const mode = activeMode?.mode;
  const audio = nodeType === 'audio' ? audioCapabilities(item) : null;
  const creationParams = useMemo(() => {
    if (image) return {
      ratios: (image.allowedAspectRatios ?? []).map(option), resolutions: image.allowedSizes ?? [],
      counts: Array.from({ length: image.maxN }, (_, index) => index + 1),
      defaults: { resolution: image.defaultSize ?? undefined },
    };
    if (videoSpec) return {
      ratios: (videoSpec.ratios ?? []).map(option), resolutions: videoSpec.resolutions ?? [],
      durations: [...new Set([...(videoSpec.durations ?? []), ...(videoSpec.referenceDurations ?? [])])],
      refModes: modes.map((entry) => ({ value: entry.mode, label: VIDEO_MODE_LABELS[entry.mode] })), defaults: { refMode: mode },
    };
    return null;
  }, [image, videoSpec, modes, mode]);
  const values = useCreationParamsState({ genType, creationParams });
  const capabilities = nodeType === 'video' ? video.capability : nodeType === 'image' ? image : audio;
  // Existing canvas edge previews consume limits; the execution receives the full versioned capability.
  const videoCapabilities = useMemo(() => videoSpec && ({
    selectedGenerationMode: mode,
    max_reference_images: videoSpec.maxImages, max_reference_videos: videoSpec.maxVideos,
    max_reference_audios: videoSpec.maxAudios, max_inputs: videoSpec.maxInputs,
    certifiedImages: videoSpec.certifiedImages, certifiedVideos: videoSpec.certifiedVideos,
    generation_mode_limits: { [mode]: {
      max_reference_images: videoSpec.maxImages, max_reference_videos: videoSpec.maxVideos,
      max_reference_audios: videoSpec.maxAudios, max_total_references: videoSpec.maxInputs,
    } },
  }), [mode, videoSpec]);
  return {
    ...values, refMode: mode ?? '', creationParams,
    model: requestModel, requestModel, modelId: item?.modelId,
    options: directory.models.map((model) => ({ value: model.modelRef, label: model.name ?? model.modelId ?? model.modelRef })),
    capabilities, image, inpaintAvailable, outpaintAvailable, upscaleAvailable: upscaleScene?.available === true,
    upscaleSizes: upscaleScene?.supportedSizes, videoSpec, audio, videoCapabilities,
    imageReferenceLimit: image?.maxReferenceImages,
    loading: directory.loading || video.loading, error: directory.error || video.error,
    retry: directory.retry, onStaleCapabilities: requestModel ? () => { void video.reload(requestModel, getAuthRequestSignal()).catch((readError) => showGlobalToast(readError.message, 'error')); } : undefined,
    onModelChange, onGenerationModeChange,
  };
}
