/**
 * @structure-index
 * useCanvasMediaControls L23：读取节点模型、路由能力与图片编辑场景，控件由节点外壳编排。
 * 2026-12-04：图片与视频无有效手选时使用目录确认的默认引用。
 * 2026-12-08：图片数量与参考图上限使用当前目录的参数。
 * 2026-12-09：图片目录提供重绘、消除笔和智能超清的开放状态与档位。
 * 2026-12-10：图片目录增加扩图场景。
 * 2026-12-11：向工具栏和编辑入口透传图片目录场景、原因和来源 L76。
 * 2026-12-18：音频节点透传 TTS 模型的服务商卡片标识。官方音色已指定型号时禁止回退首项。
 * 2026-12-12：提供同名选项的服务商名称，忽略已取消的视频能力刷新。
 * 2026-12-16：透传输入格式。2026-12-12：按当前视频模式向连线校验传递附件总数和音频伴随要求 L58。
 */
import { useMemo } from 'react';
import { workbenchErrorMessage } from '../../api/creation.js';
import { showGlobalToast } from '../../stores/toastStore';
import { useCreationParamsState } from '../creation/useCreationParamsState';
import { useWorkbenchModelDirectory, useWorkbenchVideoCapabilities } from '../creation/useWorkbenchModels';
import { VIDEO_MODE_LABELS, audioCapabilities, imageCapabilities, videoModes, workbenchDefaultModel } from '../../utils/WorkbenchParameters';

const option = (value) => ({ value, label: value });
const CONNECTABLE_VIDEO_MODES = new Set(['text_to_video', 'first_frame', 'last_frame', 'start_end', 'full', 'video_ref', 'video_edit', 'reference_subjects']);

export function useCanvasMediaControls(nodeType, selectedModel, selectedMode, active, onModelChange, onGenerationModeChange, voiceModelRef) {
  const genType = nodeType === 'audio' ? 'dubbing' : nodeType;
  const directory = useWorkbenchModelDirectory(genType, active && nodeType !== 'text');
  const requested = selectedModel || (nodeType === 'audio' ? voiceModelRef : undefined);
  const selected = requested && (directory.models.find(row => row.modelRef === requested)
    ?? directory.models.find(row => row.modelId === selectedModel
      && selectedModel && row.providerKind !== 'custom' && !(nodeType === 'audio' && row.providerId)));
  const item = nodeType === 'audio' && requested ? selected
    : selected || workbenchDefaultModel(directory.models, genType, directory.defaultModel?.modelRef);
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
      durations: (videoSpec.durations ?? []).filter(duration => mode === 'text_to_video'
        || !videoSpec.referenceDurations?.length || videoSpec.referenceDurations.includes(duration)),
      refModes: modes.map((entry) => ({ value: entry.mode, label: VIDEO_MODE_LABELS[entry.mode] })), defaults: { refMode: mode },
    };
    return null;
  }, [image, videoSpec, modes, mode]);
  const values = useCreationParamsState({ genType, creationParams });
  const capabilities = nodeType === 'video' ? video.capability : nodeType === 'image' ? image : audio;
  // Existing canvas edge previews consume limits; the execution receives the full versioned capability.
  const videoCapabilities = useMemo(() => videoSpec && ({
    selectedGenerationMode: mode, allowedInputMedia: videoSpec.allowedInputMedia,
    max_reference_images: videoSpec.maxImages, max_reference_videos: videoSpec.maxVideos,
    max_reference_audios: videoSpec.maxAudios, max_total_attachments: videoSpec.maxInputs,
    referenceAudioRequiresVisual: videoSpec.referenceAudioRequiresVisual === true,
    certifiedImages: videoSpec.certifiedImages, certifiedVideos: videoSpec.certifiedVideos,
    generation_mode_limits: { [mode]: {
      max_reference_images: videoSpec.maxImages, max_reference_videos: videoSpec.maxVideos,
      max_reference_audios: videoSpec.maxAudios, max_total_references: videoSpec.maxInputs,
    } },
  }), [mode, videoSpec]);
  return {
    ...values, refMode: mode ?? '', creationParams,
    model: requestModel, requestModel, modelId: item?.modelId,
    ...(nodeType === 'audio' && { providerId: item?.providerId }),
    options: directory.models.map(model => ({
      value: model.modelRef, label: model.name || model.modelId, providerName: model.providerName,
    })),
    capabilities, imageEditScenes: nodeType === 'image' ? directory.scenes : undefined,
    videoSpec, audio, videoCapabilities,
    allowedInputFormats: image?.allowedInputImageTypes ?? videoSpec?.allowedInputMedia,
    imageReferenceLimit: image?.maxReferenceImages,
    loading: directory.loading || video.loading, error: directory.error || video.error,
    retry: directory.retry,
    onStaleCapabilities: requestModel ? () => {
      void video.reload(requestModel).catch(error => {
        if (error.name !== 'AbortError') showGlobalToast(workbenchErrorMessage(error), 'error');
      });
    } : undefined,
    onModelChange, onGenerationModeChange,
  };
}
