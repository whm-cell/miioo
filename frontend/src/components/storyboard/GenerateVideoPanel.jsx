/**
 * @file GenerateVideoPanel.jsx
 * @structure-index
 *
 * ─── 组件职责 ───────────────────────────────────────────────
 *   视频生成面板       管理模型、生成模式、提示词和参考素材表单
 *   GenerationModelField / GenerationOptionFields  参数选择纯展示组合
 *   VideoSoundToggle                         音效纯展示组合
 *   GenerationSubmitButton  底部生成动作纯展示按钮
 *   参考素材编辑       管理主体、图片、视频、音频及首尾帧输入
 *   生成结果编排       连接 VideoResultsPanel 与页面回调，维护查看弹窗状态
 *   媒体查看弹窗       负责视频详情查看和定稿状态同步
 *
 * ─── 依赖边界 ───────────────────────────────────────────────
 *   页面通过 props 注入提示词输入、资产映射和业务回调；PanelSelect 与上传槽位
 *   由本组件/ReferenceMediaEditor 直接引入，不由页面转发；
 *   页面继续持有视频生成任务、轮询、持久化和分镜写回；
 *   本组件不读取 StoryboardPage.jsx 的局部变量。
 *
 * ─── 子组件 ─────────────────────────────────────────────────
 *   VideoResultsPanel                         结果列表、上传卡片和视频结果卡片
 *   ReferenceMediaEditor                      参考主体、参考图、参考视频、参考音频和首尾帧
 *
 * ─── 更新记录 ───────────────────────────────────────────────
 *   2026-08-21  移除全能参考/首尾帧 Tab；模型下新增按模型能力动态展示的参考模式选择器，
 *               分镜视频请求复用创作页生成模式、参考模式映射与能力校验逻辑
 *   2026-08-25  分镜页仅对 Kling V3 与 Kling V3 Omni 展示全能参考、首尾帧，
 *               创作页专项能力展示不受影响
 *   2026-08-28  分镜全能参考复用 HappyHorse 动态素材能力：主体与参考图合并计数，
 *               含视频时切换 video-edit 上限，上传/资产库/生成前统一校验并保护缺失路由
 *   2026-09-02  首尾帧已有图片切换至不支持图片参考的全能参考时拦截切换，复用提醒弹窗
 *   2026-08-28  当前分镜视频仅使用全能参考与首尾帧；已下线多帧模式不再参与素材分流或生成参数
 *   2026-08-17  Seedance 真人保留 live_material 参数，虚拟人像保留 asset_ref_url 服务商引用；
 *               主体参考从主体列表补全认证身份且同步过程不丢失；全能参考显式传 generate_mode='full'
 *   2026-08-12  拆分全能参考与首尾帧提示词：fullPrompt 保留 @主体 标签绑定，
 *               framePrompt 为纯文本独立存储，首尾帧编辑不再覆盖全能参考提示词
 *   2026-08-11  首尾帧生成改传 generate_mode，避免将 start_end 误传为参考模式导致后端 400
 *   2026-08-11  手动新增空白分镜保持空提示词，不代入后端返回的默认内容，并跳过异步表单恢复覆盖
 *   2026-08-11  首尾帧提交补传 asset_id，避免后端只拿到相对 URL 时生成失败
 *   2026-08-06  参考主体以当前分镜主体参考列为权威集合，并避免关闭/卸载时旧表单快照恢复已删除主体
 *   2026-08-10  首帧支持使用上一个分镜视频尾帧：前端抽帧后上传为图片并写入首帧槽位
 *   2026-08-10  首帧支持从当前分镜图片列表中选择，弹窗由参考媒体编辑器管理
 *   2026-08-10  首尾帧模式提示词改为纯文本，并隔离普通参考图与主体绑定提交
 *   2026-08-06  保留后端时长作为初始默认值；用户修改时长后以用户值为准并同步列表，避免旧值覆盖和父子状态循环
 *   2026-08-05  修复异步表单恢复时首次空状态回写，确保参考图和提示词快照恢复后才触发持久化
 *   2026-08-05  用户编辑提示词后停止外部提示词覆盖，避免删除标签触发状态同步循环
 *   2026-08-05  页面加载补全主体标签后，同步更新已打开弹窗的提示词展示状态
 *   2026-08-05  支持从角色/场景/道具一致性字段对主体名称做唯一模糊匹配，避免普通画面描述误建立绑定
 *   2026-07-30  修复主体参考列新增资产未带入创作视频面板：当前分镜主体引用覆盖旧表单快照并按主体 ID 去重，保留其他已编辑参考素材
 *   2026-08-05  视频提示词保存时从当前 @标签重算 mentions，按 subject_id 去重，避免删除后重绑累加历史记录
 *   2026-08-03  参考主体、参考图、参考视频和参考音频分别归一化、去重，保留各自提交字段边界
 *   2026-07-15  将参考素材编辑区迁移至 ReferenceMediaEditor；本组件继续持有上传 API、模型能力限制、生成参数和页面级回调，所有依赖通过显式 props 传递
 *   2026-07-16  ReferenceMediaEditor 直接引入 StoryboardUploadSlots；本组件不再接收或转发 FrameUploadSlot / PanelUploadSlot，继续负责视频面板业务上传回调和生成参数
 *   2026-12-04  根据平台有效默认或手选模型派生选项，视频请求沿所选模型的模式路由。
 * 2026-10-30：视频模型选项保留模型标识，供图标匹配。
 * 2026-10-23：模型目录仅采用服务器可用项，失败/空目录暂停提交并保留草稿。
 * 2026-12-12  自定义模型按实际素材和服务端模式选择参数，同名模型展示服务商。面板保留同一镜头的表单、素材与预览生命周期，
 *             模式规则与参数过滤留在工具层，验证表单回读、提交及 OneLink 专项能力。
 * 2026-12-12  与批量生成共用素材及口播判定，按模式选择音频入口，带音频时提交前核对一次能力。
 * 2026-12-12  参考音频时长探测沿用能力查询的中止信号，切模或换素材时一并取消。
 * 2026-12-12  分镜视频仅按目录模型和所选模式读取路由与参考上限，保留表单、素材与提交生命周期。
 *   2026-12-15  主体参考同时保留原图和缩略图。面板仍协调表单与提交，验证重点为主体切换和素材输入。
 * 当前定义定位：stripPromptMentions L119；normalizeDurationValue L123；areReferenceGroupsEqual L127；enrichReferenceSubject L131；toReferenceValidationFile L153；GenerateVideoPanel L159；模型 L189；认证预览 L278；表单发出 L343；参考上限 L396；模式与分辨率 L419；音频检查清理 L622；生成 L624；读取音频限制 L656；时长校验 L661。
 * 2026-12-16 保留表单恢复和生成请求的统一编排，模式规则由能力工具提供。验证切换模型、首尾帧和音频复核。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import ShotViewerModal from '../ShotViewerModal';
import ConfirmDialog from '../ConfirmDialog';
import { useAvailableModels } from '../../hooks/useAvailableModels';
import ModelReadStatus from '../feedback/ModelReadStatus';
import { apiGetWorkbenchVideoCapabilities, apiUploadCreationAudio, apiUploadCreationImage, apiUploadCreationVideo, workbenchErrorMessage } from '../../api/creation';
import { apiResolveLiveMaterialPreviews } from '../../api/liveMaterials';
import { normalizeImageUrl } from '../../utils/imageUrl';
import { storyboardAssetMedia } from './StoryboardMediaSources.js';
import { normalizeStoryboardReferenceGroups, persistMaterialForm } from '../../utils/referenceMediaAdapter';
import { applySeedanceReferencePreview } from '../assets/SeedanceMaterialView';
import { showGlobalToast } from '../../stores/toastStore';
import {
  getUploadedImageId,
  getUploadedImageUrl,
  mergeStoryboardReferenceWithSubject,
} from '../../utils/storyboardReferenceAdapter';
import {
  hasStoryboardVideoPrompt,
  normalizeStoryboardDurationOptions,
  normalizeStoryboardModelList,
  storyboardPromptReferenceItems,
  storyboardResolutionOptions,
  storyboardSpeechDurations,
  storyboardVideoImages,
  storyboardVideoInputImages,
  storyboardVideoMainRefs,
} from '../../utils/storyboardModelAdapter';
import ReferenceMediaEditor from './ReferenceMediaEditor';
import VideoResultsPanel from './VideoResultsPanel';
import { mergeStoryboardMediaItems } from '../../utils/storyboardMediaDedup';
import { GenerationModelField, GenerationOptionFields, GenerationReferenceModeField } from './GenerationParamsFields';
import { VideoSoundToggle } from './VideoGenerationControls';
import GenerationSubmitButton from './GenerationSubmitButton';
import { buildVideoPromptMentions } from '../../utils/storyboardPromptBindingRepair';
import {
  VIDEO_REFERENCE_MODES,
  getAvailableVideoReferenceModes,
  getVideoReferenceModeLabel,
  resolveVideoGenerationMode, storyboardInputFormats,
  resolveVideoReferenceModeFallback,
  selectStoryboardVideoCapability,
  shouldConfirmFrameModeForAllReferenceMedia,
} from '../../utils/videoModelCapabilities';
import { resolveVideoModelRoute } from '../../utils/videoModelAdapter';
import { validateSeedance20AudioReferences } from '../../utils/SeedanceAudioValidation';
import { readMediaDuration } from '../../utils/ReadMediaDuration.js';
import { firstFormatIssue } from '../../utils/MediaInputFormats.js';
import { getReferenceLimitMessage } from '../creation/CreationFileUtils';

const FONT_MEDIUM = "'AlibabaPuHuiTi_2_65_Medium','Alibaba PuHuiTi 2.0',system-ui,sans-serif";

function stripPromptMentions(text) {
  return typeof text === 'string' ? text.replace(/@/g, '') : text;
}

function normalizeDurationValue(value) {
  return value == null || value === '' ? value : normalizeStoryboardDurationOptions([value])[0];
}

function areReferenceGroupsEqual(previous, next) {
  return JSON.stringify(previous) === JSON.stringify(next);
}

function enrichReferenceSubject(ref, chars, scenes, props) {
  const sid = ref?.subjectId || (
    ref?.type === 'char' || ref?.type === 'scene' || ref?.type === 'prop'
      ? ref?.id
      : null
  );
  if (!sid) return ref;
  const inChars = chars?.find((subject) => subject.id === sid);
  const inScenes = scenes?.find((subject) => subject.id === sid);
  const inProps = props?.find((subject) => subject.id === sid);
  const subject = inChars || inScenes || inProps;
  const type = inChars ? 'char' : inScenes ? 'scene' : inProps ? 'prop' : ref.type;
  if (!subject?.imageUrl) return { ...ref, type };
  return {
    ...mergeStoryboardReferenceWithSubject(ref, subject),
    type,
    url: normalizeImageUrl(subject.originalUrl || subject.imageUrl),
    thumbnailUrl: subject.thumbnailUrl,
    name: subject.name,
  };
}

function toReferenceValidationFile(item, type) {
  if (type === 'video') return { ...item, type: item?.type?.startsWith('video/') ? item.type : 'video/mp4' };
  if (type === 'audio') return { ...item, type: item?.type?.startsWith('audio/') ? item.type : 'audio/mpeg' };
  return { ...item, type: item?.type?.startsWith('image/') ? item.type : 'image/reference' };
}

export default function GenerateVideoPanel({
  shot,
  globalVoiceParams = {},
  isManualBlank = false,
  projectId,
  nextShot = null,
  previousFrameShortcut = null,
  currentShotImages = [],
  chars = [],
  scenes = [],
  props = [],
  onClose,
  onGenerate,
  onShowToast,
  onSettleVideo,
  generatedVideos = [],
  onSetGeneratedVideos,
  projectRatio,
  buildStoryboardPrompt,
  buildRefFromAsset,
  ModalCloseBtn,
  PanelPromptInput,
  embedded = false,
  onCandidateMedia,
  formState,
  onFormStateChange,
}) {
  const [referenceMode, setReferenceMode] = useState(() => (
    formState?.referenceMode || formState?.tab || VIDEO_REFERENCE_MODES.ALL
  ));
  const { models: availableModels, defaultModel, loading: modelsLoading, error: modelsError, retry: retryModels } = useAvailableModels('video');
  const defaultModelRef = defaultModel?.modelRef;
  const videoModels = useMemo(() => normalizeStoryboardModelList(availableModels, 'video', defaultModelRef), [availableModels, defaultModelRef]);
  const [selectedModelRef, setSelectedModelRef] = useState(() => formState?.model || '');
  const [selectedResolution, setResolution] = useState(() => formState?.resolution || '');
  const [duration, setDuration] = useState(() => formState?.duration ?? null);
  const currentVideoModel = useMemo(() => (
    videoModels.find(item => item.value === selectedModelRef)
    ?? videoModels.find(item => item.is_default)
  ), [videoModels, selectedModelRef]);
  const model = currentVideoModel?.value ?? '';
  const modesByMode = currentVideoModel?.capabilities.modesByMode;
  const custom = currentVideoModel?.providerKind === 'custom';
  const canSelectModel = !modelsLoading && !modelsError && videoModels.length > 0;
  const [sound, setSound] = useState(() => formState?.sound ?? true);
  // 提示词：仅暂存在当前弹窗的本地 state，编辑不回写分镜列表字段。
  // 全能参考与首尾帧各自持有独立提示词：fullPrompt 保留 @主体 标签绑定，
  // framePrompt 为纯文本，互不覆盖，避免首尾帧编辑剥除标签后污染全能参考绑定。
  // 关闭面板时组件卸载、本地态丢弃，下次打开按 shot 当前字段重新生成初始内容。
  // 手动新增的空白分镜保持空提示词，不代入后端返回的默认内容。
  // 点击「生成分镜视频」时才把当前模式提示词随 onGenerate 传回后端。
  const initialPrompt = isManualBlank ? '' : (formState?.prompt ?? buildStoryboardPrompt(shot));
  const [fullPrompt, setFullPrompt] = useState(initialPrompt);
  const [framePrompt, setFramePrompt] = useState(() => (
    isManualBlank ? '' : (formState?.frame_prompt ?? stripPromptMentions(initialPrompt))
  ));
  const promptRef = useRef(null);
  const fullPromptEditedRef = useRef(false);
  const framePromptEditedRef = useRef(false);
  const lastEmittedFormStateRef = useRef(null);
  const formStateHydratedRef = useRef(Array.isArray(formState?.refImages));

  const handlePromptChange = (nextPrompt) => {
    if (referenceMode === VIDEO_REFERENCE_MODES.FRAME) {
      framePromptEditedRef.current = true;
      setFramePrompt(nextPrompt);
    } else {
      fullPromptEditedRef.current = true;
      setFullPrompt(nextPrompt);
    }
  };

  // 页面加载阶段可能会在弹窗挂载后补全主体标签。弹窗不能只读取一次初始值，
  // 否则父级 formState 已经更新，编辑器仍会继续显示打开时的旧提示词。
  useEffect(() => {
    if (isManualBlank) return;
    if (fullPromptEditedRef.current) return;
    if (typeof formState?.prompt !== 'string' || formState.prompt === fullPrompt) return;
    const syncTimer = setTimeout(() => setFullPrompt(formState.prompt), 0);
    return () => clearTimeout(syncTimer);
  }, [formState?.prompt, isManualBlank, fullPrompt]);

  // 首尾帧提示词来自后端 frame_prompt；旧数据无该字段时沿用初始化回退值。
  useEffect(() => {
    if (isManualBlank) return;
    if (framePromptEditedRef.current) return;
    if (typeof formState?.frame_prompt !== 'string' || formState.frame_prompt === framePrompt) return;
    const syncTimer = setTimeout(() => setFramePrompt(formState.frame_prompt), 0);
    return () => clearTimeout(syncTimer);
  }, [formState?.frame_prompt, isManualBlank, framePrompt]);

  const shotRefs = useMemo(() => storyboardVideoMainRefs(
    shot?.mainRefs, new Map([...chars, ...scenes, ...props].map(subject => [subject.id, subject])), currentVideoModel,
  ), [currentVideoModel, shot?.mainRefs, chars, scenes, props]);
  const mainRefs = useMemo(() => {
    const subjects = [...shotRefs.subjects.values()].map(ref => enrichReferenceSubject(ref, chars, scenes, props));
    return custom ? subjects : normalizeStoryboardReferenceGroups({ subjects }).subjects;
  }, [shotRefs, chars, scenes, props, custom]);
  const [refSubjects, setRefSubjects] = useState(mainRefs);
  const previousMainRefs = useRef(mainRefs);
  const [editedImages, setRefImages] = useState(() => normalizeStoryboardReferenceGroups({ images: formState?.refImages }).images);
  const refImages = useMemo(() => storyboardVideoImages(shotRefs.images, editedImages), [shotRefs, editedImages]);
  const [refVideos, setRefVideos] = useState(() => normalizeStoryboardReferenceGroups({ videos: formState?.refVideos }).videos);
  const [refAudios, setRefAudios] = useState(() => normalizeStoryboardReferenceGroups({ audios: formState?.refAudios }).audios);
  const [refFirstFrame, setRefFirstFrame] = useState(() => formState?.refFirstFrame || null);
  const [refLastFrame, setRefLastFrame] = useState(() => formState?.refLastFrame || null);
  const [pendingReferenceModeChange, setPendingReferenceModeChange] = useState(null);
  const [loading, setLoading] = useState(false);
  const [viewerShot, setViewerShot] = useState(null);
  const [materialPreviews, setMaterialPreviews] = useState(() => new Map());
  const materialIdsKey = JSON.stringify([...new Set(
    [...refSubjects, ...refImages, ...refVideos].flatMap(item => item.materialId ? [item.materialId] : []),
  )].sort());

  useEffect(() => {
    const materialIds = JSON.parse(materialIdsKey);
    if (materialIds.length === 0) return;
    const controller = new AbortController();
    const { signal } = controller;
    void apiResolveLiveMaterialPreviews(materialIds, { signal }).then(previews => {
      if (!signal.aborted) setMaterialPreviews(previews);
    }).catch(error => {
      if (!signal.aborted && error.name !== 'AbortError') showGlobalToast('error', error.message);
    });
    return () => controller.abort();
  }, [materialIdsKey]);

  const withMaterialPreview = item => item.materialId
    ? applySeedanceReferencePreview(item, materialPreviews.get(item.materialId))
    : item;

  // 主体参考列可能在面板保持打开时被删除；下一帧校正本地列表，避免同步 effect 直接级联渲染。
  useEffect(() => {
    const syncTimer = setTimeout(() => {
      const identity = item => item.subjectId || item.materialId || item.id;
      const fromShot = new Set(previousMainRefs.current.map(identity));
      previousMainRefs.current = mainRefs;
      setRefSubjects(previous => {
        const manual = previous.filter(item => !fromShot.has(identity(item)));
        const next = [...mainRefs, ...manual];
        return areReferenceGroupsEqual(previous, next) ? previous : next;
      });
    }, 0);
    return () => clearTimeout(syncTimer);
  }, [mainRefs]);

  const videoPromptMentions = useMemo(
    () => referenceMode === VIDEO_REFERENCE_MODES.FRAME ? [] : buildVideoPromptMentions(fullPrompt, refSubjects),
    [fullPrompt, refSubjects, referenceMode],
  );

  // 父级可能先挂载面板、后收到异步恢复的创作表单。恢复完成前不能把本地
  // 初始空值回传保存；首次收到快照时一次性恢复全部字段。
  useEffect(() => {
    if (formState == null || formStateHydratedRef.current) return;
    if (!Array.isArray(formState.refImages)) return;
    const restoreTimer = setTimeout(() => {
      setReferenceMode(formState.referenceMode || formState.tab || VIDEO_REFERENCE_MODES.ALL);
      setSelectedModelRef(current => current || formState.model || '');
      setResolution(current => current || formState.resolution || '');
      setDuration(normalizeDurationValue(formState.duration ?? null));
      setSound(formState.sound ?? true);
      if (!isManualBlank && !fullPromptEditedRef.current && typeof formState.prompt === 'string') {
        setFullPrompt(formState.prompt);
      }
      if (!isManualBlank && !framePromptEditedRef.current && typeof formState.frame_prompt === 'string') {
        setFramePrompt(formState.frame_prompt);
      }
      // 表单快照只恢复参数和普通参考素材；主体集合始终从当前镜头 mainRefs 获取，
      // 防止主体参考列删除后，旧 refSubjects 把已删除图片重新带回面板。
      setRefSubjects(mainRefs);
      setRefImages(normalizeStoryboardReferenceGroups({ images: formState.refImages }).images);
      setRefVideos(normalizeStoryboardReferenceGroups({ videos: formState.refVideos }).videos);
      setRefAudios(normalizeStoryboardReferenceGroups({ audios: formState.refAudios }).audios);
      setRefFirstFrame(formState.refFirstFrame || null);
      setRefLastFrame(formState.refLastFrame || null);
      formStateHydratedRef.current = true;
    }, 0);
    return () => clearTimeout(restoreTimer);
  }, [formState, isManualBlank, mainRefs]);

  useEffect(() => {
    if (!formStateHydratedRef.current) return;
    if (!fullPromptEditedRef.current && typeof formState?.prompt === 'string' && formState.prompt !== fullPrompt) return;
    const nextState = persistMaterialForm({
      referenceMode,
      tab: referenceMode,
      model: selectedModelRef,
      resolution: selectedResolution,
      duration,
      sound,
      prompt: fullPrompt,
      promptOverride: fullPromptEditedRef.current ? (fullPrompt.trim() ? fullPrompt : null) : formState?.promptOverride,
      frame_prompt: framePrompt,
      framePromptOverride: framePromptEditedRef.current ? framePrompt : formState?.framePromptOverride,
      video_prompt_mentions: videoPromptMentions,
      refSubjects,
      refImages,
      refVideos,
      refAudios,
      refFirstFrame,
      refLastFrame,
    });
    const signature = JSON.stringify(nextState);
    if (lastEmittedFormStateRef.current === signature) return;
    lastEmittedFormStateRef.current = signature;
    onFormStateChange?.(nextState);
  }, [referenceMode, selectedModelRef, selectedResolution, duration, sound, fullPrompt, framePrompt, formState?.prompt, formState?.promptOverride,
    formState?.framePromptOverride, videoPromptMentions, refSubjects, refImages, refVideos, refAudios, refFirstFrame, refLastFrame, onFormStateChange]);

  useEffect(() => {
    const nextDuration = normalizeDurationValue(formState?.duration);
    if (!formStateHydratedRef.current || !nextDuration || nextDuration === duration) return;
    setDuration(nextDuration);
  }, [formState?.duration, duration]);

  // ── 模型能力：参考素材数量上限 ──────────────────────────────────────────────
  const baseVideoCaps = useMemo(() => currentVideoModel?.capabilities || {}, [currentVideoModel]);
  const availableReferenceModes = useMemo(
    () => currentVideoModel?.availableReferenceModes ?? getAvailableVideoReferenceModes(baseVideoCaps),
    [baseVideoCaps, currentVideoModel],
  );
  useEffect(() => {
    if (!availableReferenceModes.length) return;
    const fallbackMode = resolveVideoReferenceModeFallback(referenceMode, availableReferenceModes);
    if (!fallbackMode || fallbackMode === referenceMode) return;
    const fallbackTimer = setTimeout(() => setReferenceMode(fallbackMode), 0);
    return () => clearTimeout(fallbackTimer);
  }, [availableReferenceModes, referenceMode]);
  const { images: activeReferenceImages, subjectCount } = useMemo(() => storyboardVideoInputImages(
    modesByMode, refSubjects, refImages, refVideos.length + refAudios.length,
  ), [modesByMode, refSubjects, refImages, refVideos.length, refAudios.length]);
  const currentReferenceFiles = useMemo(() => [
    ...activeReferenceImages.map((item) => toReferenceValidationFile(item, 'image')),
    ...refVideos.map((item) => toReferenceValidationFile(item, 'video')),
    ...refAudios.map((item) => toReferenceValidationFile(item, 'audio')),
  ], [refAudios, activeReferenceImages, refVideos]);
  const maxRefImages = baseVideoCaps.max_reference_images ?? null;
  const maxRefVideos = baseVideoCaps.max_reference_videos ?? null;
  const maxRefAudios = referenceMode === VIDEO_REFERENCE_MODES.ALL ? modesByMode?.full?.maxAudios : undefined;
  const showRefVideo = maxRefVideos > 0 || refVideos.length > 0;
  const showRefAudio = maxRefAudios > 0 || refAudios.length > 0;
  const showRefImages = custom ? modesByMode.full?.maxImages > 0 || refImages.length > 0
    : maxRefImages === null || maxRefImages > 0 || refImages.length > 0;
  const showRefSubjects = refSubjects.length > 0 || (maxRefImages === null || maxRefImages > 0) && (
    baseVideoCaps.supports_reference_subjects === true ||
    (baseVideoCaps.supported_generation_modes || []).includes('full') ||
    (baseVideoCaps.supported_generation_modes || []).includes('reference_subjects')
  );
  const imageCount = activeReferenceImages.length;
  const canAddImage = maxRefImages === null || imageCount < maxRefImages;
  const imageCountLabel = maxRefImages != null ? `${imageCount}/${maxRefImages}` : null;
  const videoCountLabel = maxRefVideos != null ? `${refVideos.length}/${maxRefVideos}` : null;
  const audioCountLabel = maxRefAudios != null ? `${refAudios.length}/${maxRefAudios}` : null;

  const isFrameReference = referenceMode === VIDEO_REFERENCE_MODES.FRAME;
  const activePrompt = isFrameReference ? framePrompt : fullPrompt;
  const routeImages = isFrameReference ? [] : activeReferenceImages;
  const routeVideos = isFrameReference ? [] : refVideos;
  const routeAudios = isFrameReference ? [] : refAudios;
  const routeResult = resolveVideoGenerationMode({
    capabilities: baseVideoCaps, referenceMode,
    hasPrompt: hasStoryboardVideoPrompt(shot, activePrompt, modesByMode, sound),
    imageCount: routeImages.length, subjectCount: isFrameReference ? 0 : subjectCount,
    videoCount: routeVideos.length, audioCount: routeAudios.length,
    hasBoundMaterial: routeImages.some(item => item.materialId),
    speechDurations: storyboardSpeechDurations(shot, currentVideoModel, sound, globalVoiceParams),
    hasFirstFrame: Boolean(refFirstFrame), hasLastFrame: Boolean(refLastFrame),
  });
  const inputFormats = storyboardInputFormats(modesByMode, routeResult.generationMode, refFirstFrame, refLastFrame);
  const inputReferences = isFrameReference
    ? [refFirstFrame, refLastFrame].filter(Boolean).map(item => ({ ...item, mediaType: 'image' }))
    : [
        ...routeImages.map(item => ({ ...item, mediaType: 'image' })),
        ...routeVideos.map(item => ({ ...item, mediaType: 'video' })),
        ...routeAudios.map(item => ({ ...item, mediaType: 'audio' })),
      ];
  const formatIssue = firstFormatIssue(inputReferences, inputFormats.active);
  const canGenerate = canSelectModel && Boolean(currentVideoModel) && !formatIssue;
  const selectedModeCaps = currentVideoModel?.routeModels[routeResult.generationMode]?.capabilities;
  const availableResolutions = selectedModeCaps?.supported_resolutions ?? storyboardResolutionOptions(currentVideoModel, projectRatio);
  const resolution = availableResolutions.includes(selectedResolution) ? selectedResolution : (availableResolutions[0] ?? '');

  // 时长：优先读 supported_durations（字符串数组），兼容旧的 supported_duration_range
  const availableDurations = useMemo(() => {
    const caps = selectedModeCaps ?? currentVideoModel?.capabilities;
    // 新格式：supported_durations = ["4","5",...,"15"]
    if (caps?.supported_durations?.length > 0) {
      return caps.supported_durations.map(d => String(d).endsWith('s') ? String(d) : String(d) + 's');
    }
    // 旧格式兜底：supported_duration_range = [4, 15]
    const range = caps?.supported_duration_range;
    if (range && range.length === 2) {
      const [min, max] = range;
      return Array.from({ length: max - min + 1 }, (_, i) => `${min + i}s`);
    }
    return [];
  }, [currentVideoModel, selectedModeCaps]);

  const selectedDuration = modesByMode && !availableDurations.includes(duration)
    ? (availableDurations.includes(shot?.params?.duration) ? shot.params.duration : availableDurations[0]) : duration;

  const handleReferenceModeChange = (nextMode) => {
    if (nextMode === referenceMode) return;

    const hasFrameImage = Boolean(refFirstFrame || refLastFrame);
    const shouldBlockFrameImageSwitch = referenceMode === VIDEO_REFERENCE_MODES.FRAME
      && nextMode === VIDEO_REFERENCE_MODES.ALL
      && hasFrameImage
      && shouldConfirmFrameModeForAllReferenceMedia({
        capabilities: baseVideoCaps,
        referenceMode: VIDEO_REFERENCE_MODES.ALL,
      });

    if (shouldBlockFrameImageSwitch) {
      setPendingReferenceModeChange({ nextMode });
      return;
    }

    setReferenceMode(nextMode);
  };

  // 兜底拦截恢复态、父级写回或其他状态路径带来的非法组合，避免首尾帧图片
  // 在全能参考模式下先渲染成普通参考图，再等待生成前校验。
  useEffect(() => {
    if (referenceMode !== VIDEO_REFERENCE_MODES.ALL || (!refFirstFrame && !refLastFrame)) return;
    if (!shouldConfirmFrameModeForAllReferenceMedia({
      capabilities: baseVideoCaps,
      referenceMode: VIDEO_REFERENCE_MODES.ALL,
    })) return;

    const rollbackTimer = setTimeout(() => {
      setReferenceMode(VIDEO_REFERENCE_MODES.FRAME);
      setPendingReferenceModeChange({ nextMode: VIDEO_REFERENCE_MODES.ALL });
    }, 0);
    return () => clearTimeout(rollbackTimer);
  }, [baseVideoCaps, refFirstFrame, refLastFrame, referenceMode]);

  function validateReferenceAddition(items = [], type = 'image') {
    if (modesByMode?.full && type === 'image') {
      const input = storyboardVideoInputImages(modesByMode, refSubjects, [...refImages, ...items], false);
      return getReferenceLimitMessage(input.images.map(item => toReferenceValidationFile(item, type)), baseVideoCaps);
    }
    const additions = items.map((item) => toReferenceValidationFile(item, type));
    const candidateFiles = [...currentReferenceFiles, ...additions];
    return getReferenceLimitMessage(candidateFiles, baseVideoCaps, currentReferenceFiles);
  }

  function updateReferenceGroup(setter, group) {
    return (value) => {
      setter((previous) => {
        const current = group === 'images' ? storyboardVideoImages(shotRefs.images, previous) : previous;
        const next = typeof value === 'function' ? value(current) : value;
        const normalizedNext = normalizeStoryboardReferenceGroups({ [group]: next })[group];
        if (normalizedNext.length < current.length) return normalizedNext;
        const groups = {
          subjects: refSubjects,
          images: refImages,
          videos: refVideos,
          audios: refAudios,
          [group]: normalizedNext,
        };
        const input = storyboardVideoInputImages(modesByMode, groups.subjects, groups.images, groups.videos.length + groups.audios.length);
        const nextFiles = [
          ...input.images.map((item) => toReferenceValidationFile(item, 'image')),
          ...groups.videos.map((item) => toReferenceValidationFile(item, 'video')),
          ...groups.audios.map((item) => toReferenceValidationFile(item, 'audio')),
        ];
        const message = getReferenceLimitMessage(nextFiles, baseVideoCaps, currentReferenceFiles);
        if (message) {
          onShowToast?.(message, 'warning');
          return previous;
        }
        return normalizedNext;
      });
    };
  }

  const handleRefSubjectsChange = updateReferenceGroup(setRefSubjects, 'subjects');
  const handleRefImagesChange = updateReferenceGroup(setRefImages, 'images');
  const handleRefVideosChange = updateReferenceGroup(setRefVideos, 'videos');
  const handleRefAudiosChange = updateReferenceGroup(setRefAudios, 'audios');

  // 尚未选择时长时，先沿用镜头时长，再使用所选模型的首个时长。
  const shotDuration = shot?.params?.duration;
  useEffect(() => {
    if (availableDurations.length > 0 && !duration) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setDuration(normalizeDurationValue(shotDuration || availableDurations[0]));
    }
  }, [availableDurations, duration, shotDuration]);

  const videoReferenceItems = useMemo(() => {
    if (referenceMode === VIDEO_REFERENCE_MODES.FRAME) return [];
    return storyboardPromptReferenceItems({
      chars,
      scenes,
      props,
      refSubjects,
      refImages,
      refVideos: referenceMode === VIDEO_REFERENCE_MODES.ALL ? refVideos : [],
      refAudios: referenceMode === VIDEO_REFERENCE_MODES.ALL ? refAudios : [],
    });
  }, [chars, scenes, props, refSubjects, refImages, refVideos, refAudios, referenceMode]);

  async function handleRefMediaUpload(file, type = 'image') {
    try {
      const uploadFn = type === 'audio' ? apiUploadCreationAudio
                     : type === 'video' ? apiUploadCreationVideo
                     : apiUploadCreationImage;
      const result = await uploadFn({
        file,
        category: 'reference',
        project_id: projectId,
      });
      const uploadedUrl = normalizeImageUrl(getUploadedImageUrl(result));
      if (!uploadedUrl) throw new Error('上传接口未返回参考图地址');

      // 点击生成时按所选模式校验音频，这里先记录真实时长；
      // 读取失败不阻断上传，校验时记录为时长未知。
      let audioMeta = {};
      if (type === 'audio') {
        const duration = await readMediaDuration(file, 'audio');
        audioMeta = {
          duration: typeof duration === 'number' ? duration : undefined,
        };
      }
      // 不再自动插入提示词标签，标签由用户手动 @ 引入
      return normalizeStoryboardReferenceGroups({
        [type === 'audio' ? 'audios' : type === 'video' ? 'videos' : 'images']:
          [{ ...storyboardAssetMedia(result), id: getUploadedImageId(result), url: uploadedUrl, name: file.name, type: file.type, ...audioMeta }],
      })[type === 'audio' ? 'audios' : type === 'video' ? 'videos' : 'images'][0];
    } catch (error) {
      console.error('参考媒体上传失败:', error);
      onShowToast?.('参考图上传失败', 'error');
      throw error;
    }
  }

  async function handleUsePreviousFrameShortcut() {
    const { media, type, extract } = previousFrameShortcut || {};
    if (!media?.url) return;
    if (type === 'image') {
      const issue = firstFormatIssue([media], inputFormats.firstFrame);
      if (issue) return onShowToast?.(issue, 'warning');
      setRefFirstFrame(media);
      onShowToast?.('已使用上个分镜图', 'success');
      return;
    }
    try {
      const frame = await extract?.();
      if (!frame) return;
      const issue = firstFormatIssue([frame], inputFormats.firstFrame);
      if (issue) return onShowToast?.(issue, 'warning');
      setRefFirstFrame({ ...frame, name: '上一个分镜视频尾帧' });
      onShowToast?.('已使用上一个分镜视频尾帧', 'success');
    } catch (error) {
      console.error('[GenerateVideoPanel] 使用上一个分镜视频尾帧失败:', error);
      onShowToast?.('获取上一个分镜视频尾帧失败，请重试', 'error');
    }
  }

  const audioCheck = useRef(null);
  useEffect(() => () => audioCheck.current?.abort(), [model, referenceMode, refAudios, editedImages, refVideos, refSubjects]);

  async function handleGenerate() {
    if (loading || audioCheck.current || !canGenerate) return;
    const manualMaterials = isFrameReference ? [refFirstFrame, refLastFrame] : [...refImages, ...routeVideos];
    if (manualMaterials.some(item => item?.materialId)) {
      onShowToast?.('请从分镜主体引用使用已认证的素材。', 'warning');
      return;
    }
    if (!routeResult.ok) {
      onShowToast?.(routeResult.message, 'warning');
      return;
    }
    if (custom && !isFrameReference && refSubjects.some(item => !shotRefs.subjects.has(item.subjectId))) {
      onShowToast?.('请从当前镜头绑定参考主体', 'warning');
      return;
    }
    const referenceLimitMessage = getReferenceLimitMessage(isFrameReference ? [] : currentReferenceFiles, baseVideoCaps);
    if (referenceLimitMessage) {
      onShowToast?.(referenceLimitMessage, 'warning');
      return;
    }
    const requestRoute = resolveVideoModelRoute({
      modelOption: currentVideoModel,
      generationMode: routeResult.generationMode,
    });
    const requestModel = requestRoute?.modelId ?? model;
    setLoading(true);
    let placeholder;
    try {
      let videoCapability;
      if (routeAudios.length > 0) {
        const controller = new AbortController();
        audioCheck.current = controller;
        const capabilities = await apiGetWorkbenchVideoCapabilities(requestModel, { signal: controller.signal });
        if (controller.signal.aborted) return;
        videoCapability = selectStoryboardVideoCapability(capabilities, requestModel, routeResult.generationMode);
        const issue = firstFormatIssue(inputReferences, videoCapability.mode.parameters.allowedInputMedia);
        if (issue) return onShowToast?.(issue, 'warning');
        const validation = await validateSeedance20AudioReferences(
          routeAudios, videoCapability.mode.parameters.referenceAudioLimits, { signal: controller.signal },
        );
        if (controller.signal.aborted) return;
        if (!validation.ok) {
          onShowToast?.(validation.message, 'warning');
          return;
        }
        audioCheck.current = null;
      }
      placeholder = `pending-${Date.now()}`;
      const refImagesSnapshot = isFrameReference ? [] : refImages.map(({ url, contentType, thumbnailUrl }) => ({ url, fileUrl: url, contentType, thumbnailUrl }));
      onSetGeneratedVideos?.((prev) => [{ url: null, settled: false, id: placeholder, refImages: refImagesSnapshot }, ...prev]);
      const result = await onGenerate?.({
        model: requestModel, mode: routeResult.generationMode, resolution, duration: selectedDuration, sound,
        videoCapability, inputReferences, automaticSpeech: routeResult.automaticSpeech,
        promptOverride: !isFrameReference && fullPromptEditedRef.current ? fullPrompt : undefined,
      });
      if (!result?.url) { onSetGeneratedVideos?.(previous => previous.filter(item => item.id !== placeholder)); return; }
      onSetGeneratedVideos?.((prev) => mergeStoryboardMediaItems(
        prev.map((item) => item.id === placeholder
          ? { ...item, ...result }
          : item),
        [],
      ));
      onShowToast?.('视频生成成功', 'success');
    } catch (err) {
      if (audioCheck.current) {
        if (!audioCheck.current.signal.aborted) onShowToast?.(workbenchErrorMessage(err), 'error');
        return;
      }
      onSetGeneratedVideos?.((prev) => prev.filter((item) => item.id !== placeholder));
      const status = err?.status;
      const msg = err?.message || '';
      if (status === 502 || status === 504 || msg.includes('fetch') || msg.includes('Network')) {
        onShowToast?.('生成服务暂时不可用，请稍后重试', 'error');
      } else if (status === 429) {
        onShowToast?.('生成请求过于频繁，请稍后再试', 'error');
      } else if (status === 401 || status === 403) {
        onShowToast?.('登录已过期，请重新登录', 'error');
      } else if (status === 422) {
        onShowToast?.('生成参数有误，请检查后重试', 'error');
      } else if (status) {
        onShowToast?.(`生成失败（${status}），请稍后重试`, 'error');
      } else {
        onShowToast?.('生成失败，请检查网络连接后重试', 'error');
      }
    } finally {
      audioCheck.current = null;
      setLoading(false);
    }
  }


  const content = (
    <>
      {!embedded && <div
        style={{ position: 'fixed', inset: 0, zIndex: 900, pointerEvents: 'auto' }}
        onMouseDown={onClose}
      />}
      <div
        style={{
          position: embedded ? 'relative' : 'fixed', right: embedded ? undefined : '24px', top: embedded ? undefined : '60px', bottom: embedded ? undefined : '24px',
          width: embedded ? '100%' : '600px', height: embedded ? '100%' : undefined, zIndex: embedded ? undefined : 901,
          display: 'flex', flexDirection: 'column',
          backgroundColor: '#161616',
          borderRadius: embedded ? 0 : '12px',
          border: embedded ? 0 : '1px solid rgba(255,255,255,0.08)',
          boxShadow: embedded ? 'none' : '-10px 24px 64px rgba(0,0,0,0.60)',
          animation: embedded ? 'none' : 'slideInRight 220ms cubic-bezier(0.22,1,0.36,1) forwards',
          overflow: 'hidden',
          pointerEvents: 'auto',
        }}
        onMouseDown={(e) => e.stopPropagation()}
      >
        {!embedded && <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '20px 24px', flexShrink: 0 }}>
          <span style={{ fontSize: '16px', lineHeight: '20px', color: '#FFFFFF', fontFamily: FONT_MEDIUM, fontWeight: 500 }}>生成分镜视频</span>
          <ModalCloseBtn onClick={onClose} />
        </div>}

        {/* 内容区 */}
        <div style={{ display: 'flex', flex: 1, overflow: 'hidden' }}>
          {/* 左侧表单 */}
          <div style={{ display: 'flex', flexDirection: 'column', width: embedded ? '457px' : '419px', flexShrink: 0, padding: embedded ? '16px 16px 80px 24px' : '8px 12px 80px 24px', gap: '20px', overflowY: 'auto', boxSizing: 'border-box' }}>
            <PanelPromptInput
              ref={promptRef}
              value={referenceMode === VIDEO_REFERENCE_MODES.FRAME ? framePrompt : fullPrompt}
              onChange={handlePromptChange}
              referenceItems={videoReferenceItems}
              plainTextMode={referenceMode === VIDEO_REFERENCE_MODES.FRAME}
            />

            <ModelReadStatus loading={modelsLoading} error={modelsError} empty={!videoModels.length} onRetry={retryModels} />
            {canSelectModel && !currentVideoModel && (
              <p role="status" className="text-text-secondary text-font-size-14">请手动选择模型，或在首页 API 配置中设置默认视频模型。</p>
            )}
            <GenerationModelField
              value={modelsLoading ? '加载中...' : (currentVideoModel?.label || '请选择视频模型')}
              options={videoModels} modelId={model}
              onModelRefChange={setSelectedModelRef}
              disabled={!canSelectModel}
            />

            <GenerationReferenceModeField
              value={getVideoReferenceModeLabel(referenceMode)}
              options={availableReferenceModes.map((item) => item.label)}
              onChange={(label) => {
                const selected = availableReferenceModes.find((item) => item.label === label);
                if (selected) handleReferenceModeChange(selected.value);
              }}
              disabled={modelsLoading || availableReferenceModes.length === 0}
            />

            {formatIssue && <p role="alert" className="text-font-size-12 text-text-danger">{formatIssue}</p>}
            <ReferenceMediaEditor
              inputFormats={inputFormats}
              referenceMode={referenceMode}
              projectId={projectId}
              model={model}
              shot={shot}
              nextShot={nextShot}
              previousFrameShortcut={previousFrameShortcut}
              currentShotImages={currentShotImages}
              showRefSubjects={showRefSubjects}
              showRefImages={showRefImages}
              showRefVideo={showRefVideo}
              showRefAudio={showRefAudio}
              maxRefVideos={maxRefVideos}
              maxRefAudios={maxRefAudios}
              imageCountLabel={imageCountLabel}
              videoCountLabel={videoCountLabel}
              audioCountLabel={audioCountLabel}
              canAddImage={canAddImage}
              refSubjects={refSubjects.map(withMaterialPreview)}
              refImages={refImages.map(withMaterialPreview)}
              refVideos={refVideos.map(withMaterialPreview)}
              refAudios={refAudios}
              refFirstFrame={refFirstFrame}
              refLastFrame={refLastFrame}
              onRefSubjectsChange={handleRefSubjectsChange}
              onRefImagesChange={handleRefImagesChange}
              onRefVideosChange={handleRefVideosChange}
              onRefAudiosChange={handleRefAudiosChange}
              onRefFirstFrameChange={setRefFirstFrame}
              onRefLastFrameChange={setRefLastFrame}
              onUsePreviousFrameShortcut={handleUsePreviousFrameShortcut}
              onReferenceMediaUpload={handleRefMediaUpload}
              onValidateReferenceAdd={validateReferenceAddition}
              buildRefFromAsset={buildRefFromAsset}
              onInsertReference={(media, type) => promptRef.current?.insertMention(media.name || (type === 'video' ? '参考视频' : '参考音频'), type)}
            />

            <GenerationOptionFields
              duration={selectedDuration}
              durationOptions={availableDurations}
              resolution={resolution}
              resolutionOptions={availableResolutions}
              onDurationChange={setDuration}
              onResolutionChange={setResolution}
              showDuration
            />

            <VideoSoundToggle value={sound} onChange={setSound} />

          </div>

          {/* 右侧视频列表 */}
          {!embedded && <VideoResultsPanel
            shot={shot}
            projectId={projectId}
            generatedVideos={generatedVideos}
            onSetGeneratedVideos={onSetGeneratedVideos}
            onSettleVideo={onSettleVideo}
            onShowToast={onShowToast}
            onCandidateMedia={onCandidateMedia}
            onViewVideo={(video, index) => setViewerShot({
              videoIndex: index,
              videoUrl: video.originalUrl || video.url,
              filename: video.name,
              label: `镜头 ${String(shot?.number ?? 1).padStart(2, '0')}`,
              prompt: referenceMode === VIDEO_REFERENCE_MODES.FRAME ? framePrompt : fullPrompt,
              model,
              resolution,
              duration: undefined,
              aspectRatio: '16:9',
              finalized: video.settled,
            })}
          />}
        </div>

        {/* footer: 生成按钮 — 绝对定位于底部 */}
        <div
          style={{
            position: 'absolute',
            left: 0,
            bottom: 0,
            width: embedded ? '457px' : '419px',
            padding: '16px 24px',
            background: '#161616',
            borderBottomLeftRadius: '16px',
            display: 'flex',
            alignItems: 'center',
          }}
        >
          <GenerationSubmitButton
            loading={false}
            disabled={loading || !canGenerate}
            label="生成分镜视频"
            type="video"
            onClick={handleGenerate}
          />
        </div>
      </div>
      {viewerShot && (
        <ShotViewerModal
          shot={viewerShot}
          onClose={() => setViewerShot(null)}
          onFinalizeChange={(_shotId, newSettled) => {
            const idx = viewerShot.videoIndex;
            if (typeof idx !== 'number') return;
            onSetGeneratedVideos?.((prev) =>
              prev.map((item, i) => i === idx ? { ...item, settled: newSettled } : { ...item, settled: newSettled ? false : item.settled })
            );
            if (newSettled && viewerShot.videoUrl) onSettleVideo?.(viewerShot.videoUrl);
            // 同步弹窗内的 finalized，保证再次打开状态正确
            setViewerShot((prev) => prev ? { ...prev, finalized: newSettled } : prev);
          }}
        />
      )}
      {pendingReferenceModeChange && (
        <ConfirmDialog
          title="提醒"
          description={<>当前模型的全能参考模式暂时不支持参考图片/视频/音频素材，你可以「切换至首尾帧」继续使用当前模型，也可以「取消」并保留上次模型选项。<br />图生视频能力正在加紧接入中，敬请期待。</>}
          cancelText="取消"
          confirmText="切换至首尾帧"
          confirmVariant="orange"
          onCancel={() => setPendingReferenceModeChange(null)}
          onConfirm={() => {
            setReferenceMode(VIDEO_REFERENCE_MODES.FRAME);
            setPendingReferenceModeChange(null);
          }}
        />
      )}
    </>
  );
  return embedded ? content : createPortal(content, document.body);
}
