/**
 * @structure-index
 * useCanvasMediaControls L16：只读取当前节点使用的模型与路由能力，原有控件仍由节点外壳编排。
 * 2026-12-04：图片与视频无有效手选时使用目录确认的默认引用。
 */
import { useMemo } from 'react';
import { getAuthRequestSignal } from '../../api/request';
import { showGlobalToast } from '../../stores/toastStore';
import { useCreationParamsState } from '../creation/useCreationParamsState';
import { useWorkbenchModelDirectory, useWorkbenchVideoCapabilities } from '../creation/useWorkbenchModels';
import { VIDEO_MODE_LABELS, audioCapabilities, imageCapabilities, imageReferenceAllowed, videoModes, workbenchDefaultModel } from '../../utils/WorkbenchParameters';

const option = (value) => ({ value, label: value });
const CONNECTABLE_VIDEO_MODES = new Set(['text_to_video', 'first_frame', 'last_frame', 'start_end', 'full', 'video_ref', 'video_edit', 'reference_subjects']);

export function useCanvasMediaControls(nodeType, selectedModel, selectedMode, active, onModelChange, onGenerationModeChange) {
  const genType = nodeType === 'audio' ? 'dubbing' : nodeType;
  const directory = useWorkbenchModelDirectory(genType, active && nodeType !== 'text');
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
      counts: image.allowExplicitN ? Array.from({ length: image.maxN }, (_, index) => index + 1) : [],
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
    capabilities, image, videoSpec, audio, videoCapabilities,
    imageReferenceLimit: image ? imageReferenceAllowed(image, 'generate') ? image.maxReferenceImages : 0 : undefined,
    loading: directory.loading || video.loading, error: directory.error || video.error,
    retry: directory.retry, onStaleCapabilities: requestModel ? () => { void video.reload(requestModel, getAuthRequestSignal()).catch((readError) => showGlobalToast(readError.message, 'error')); } : undefined,
    onModelChange, onGenerationModeChange,
  };
}
