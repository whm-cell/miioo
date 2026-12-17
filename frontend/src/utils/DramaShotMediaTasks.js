import { apiEditDramaShotVideo, apiExtractDramaShotFrame, apiGenerateDramaShotImageEdit, apiGenerateDramaShotMedia, apiGetDramaShotFrame, apiTrimDramaShotVideo } from '../api/dramaStoryboard.js';
import { apiGetScriptTask } from '../api/subject.js';
import { dramaId, followDramaWork } from '../api/dramaRequest.js';
import { apiGetWorkbenchVideoCapabilities, workbenchErrorMessage } from '../api/creation.js';
import { OUTPAINT_SCENE, SMART_UPSCALE_OPERATION, SMART_UPSCALE_SCENE } from './MediaEditPolicy.js';
import { firstFormatIssue } from './MediaInputFormats.js';
import { assetRefId } from './DramaShotFields.js';
import { resolvePublicErrorMessage } from './ProviderModelMessages.js';
import { validateSeedance20AudioReferences } from './SeedanceAudioValidation.js';
import { resolveVideoGenerationMode, selectStoryboardVideoCapability, storyboardVideoDurations, VIDEO_REFERENCE_MODES } from './videoModelCapabilities.js';
import { hasStoryboardVideoPrompt, storyboardSpeechDurations, storyboardVideoImages, storyboardVideoInputImages, storyboardVideoMainRefs } from './storyboardModelAdapter.js';
import { addPendingTask, assertPendingTaskStorageReady, getPendingTasks, removePendingTask } from './taskPersistence.js';

const labels = { audio: '分镜配音', image: '分镜图像', video: '分镜视频', frame: '分镜选帧', 'video-trim': '分镜裁剪', 'image-edit': '分镜图片编辑', 'video-edit': '分镜视频编辑' };
const editLabels = { outpaint: '扩图', inpaint: '局部重绘', erase: '消除笔', multi_angle: '多角度', upscale: '超清', subtitle_remove: '去字幕' };
const MEDIA_POLL_OPTIONS = {
  video: { timeout: 30 * 60 * 1000, interval: 2500 },
  'video-edit': { timeout: 30 * 60 * 1000, interval: 2500 },
};

export function getDramaShotMediaTasks(projectId, episodeId, ownerId) {
  return getPendingTasks(projectId, episodeId).filter(task => task.ownerId === ownerId && task.mediaInput);
}

export async function describeDramaShotImageEdit(candidateId, mode, { routeMode, sceneKey, modelRef, parameters, localMask }) {
  const { prompt, geometry, size, async, aspect_ratio } = parameters;
  const mask = localMask ? Array.from(new Uint8Array(
    await crypto.subtle.digest('SHA-256', await localMask.arrayBuffer()),
  ), byte => byte.toString(16).padStart(2, '0')).join('') : null;
  const target = routeMode === 'scene' ? { target: `scene:${sceneKey}` } : { modelRef };
  return { candidateId, mode, ...target, prompt, size: size ?? null,
    ...(sceneKey === SMART_UPSCALE_SCENE ? { aspect_ratio: aspect_ratio ?? null } : { async: async ?? false }), mask,
    geometry: geometry ? ['left', 'top', 'right', 'bottom'].map(side => geometry[side]) : null };
}

export function isDramaShotCandidateEdit(type) {
  return type === 'image-edit' || type === 'video-edit';
}

function pendingEditMismatch({ type, mediaInput }) {
  const { editMode, mode, instruction, parameters, resolution } = mediaInput;
  const geometry = parameters?.geometry;
  const region = mediaInput.region;
  const percent = value => `${Math.round(value * 100)}%`;
  const details = [
    instruction && `“${Array.from(instruction).slice(0, 40).join('')}”`,
    geometry && `左${geometry.left}、上${geometry.top}、右${geometry.right}、下${geometry.bottom} 像素`,
    parameters?.maskAssetId && '原蒙版',
    region && `区域 ${percent(region.x)}、${percent(region.y)}、${percent(region.width)}、${percent(region.height)}`,
    (resolution ?? parameters?.size)?.toUpperCase(),
  ].filter(Boolean).join('，');
  const original = editLabels[editMode ?? mode] ?? labels[type];
  return new Error(`原${original}${details ? `（${details}）` : ''}仍待确认，请先查询原任务，再提交当前选择`);
}

// Persisted drafts contain IDs only. Match those IDs to the current view, without
// copying preview data into commands, retries or the task journal.
export function shotInputReferences(shot, draft, image, video, model, subjects) {
  const media = new Map();
  for (const form of [shot.creationForm?.image, shot.creationForm?.video, image, video]) {
    if (!form) continue;
    for (const item of [...(form.refImages ?? []), ...(form.refVideos ?? []), ...(form.refAudios ?? []),
      form.refFirstFrame, form.refLastFrame]) {
      if (item) media.set(assetRefId(item), item);
    }
  }
  const main = storyboardVideoMainRefs(shot.mainRefs, subjects, model);
  for (const ref of main.images) media.set(ref.assetId, ref);
  if (model && (draft.firstFrameAssetId || draft.lastFrameAssetId)) {
    return [draft.firstFrameAssetId, draft.lastFrameAssetId].filter(Boolean)
      .map(assetId => ({ ...media.get(assetId), assetId, mediaType: 'image' }));
  }
  return [
    ...Array.from(main.subjects.values(), item => ({ ...item, mediaType: 'image' })),
    ...(draft.references ?? []).filter(item => model || item.mediaType === 'image')
      .map(item => ({ ...media.get(item.assetId), ...item })),
  ];
}

export function dramaShotImageInput(params, projectRatio) {
  const issue = firstFormatIssue(params.inputReferences ?? [], params.imageParameters?.allowedInputImageTypes);
  if (issue) throw new Error(issue);
  return {
    modelRef: params.model,
    promptOverride: params.promptOverride || undefined,
    parameters: {
      size: params.resolution || undefined,
      aspect_ratio: params.imageParameters?.allowedAspectRatios?.includes(projectRatio) ? projectRatio : undefined,
      async: params.imageParameters?.asyncOperations?.includes('generate') ? true : undefined,
    },
  };
}

export function chooseBatchStoryboardVideoMode(shot, model, subjectsById, sound, globalVoices) {
  const draft = shot.creationDraft;
  const first = draft?.firstFrameAssetId;
  const last = draft?.lastFrameAssetId;
  const { modesByMode } = model.capabilities;
  const references = draft?.references ?? [];
  const main = storyboardVideoMainRefs(shot.mainRefs, subjectsById, model);
  const images = storyboardVideoImages(main.images, references.filter(item => item.mediaType === 'image'));
  const videoCount = references.filter(item => item.mediaType === 'video').length;
  const audioCount = references.filter(item => item.mediaType === 'audio').length;
  const input = storyboardVideoInputImages(modesByMode, [...main.subjects.values()], images, videoCount + audioCount);
  const result = resolveVideoGenerationMode({
    capabilities: model.capabilities,
    referenceMode: first || last ? VIDEO_REFERENCE_MODES.FRAME : VIDEO_REFERENCE_MODES.ALL,
    hasFirstFrame: Boolean(first), hasLastFrame: Boolean(last),
    hasPrompt: hasStoryboardVideoPrompt(shot, draft?.videoPromptOverride?.trim() || shot.videoPrompt, modesByMode, sound),
    speechDurations: storyboardSpeechDurations(shot, model, sound, globalVoices),
    hasBoundMaterial: input.images.some(item => item.materialId),
    subjectCount: input.subjectCount, imageCount: input.images.length, videoCount, audioCount,
  });
  return result.ok ? { mode: result.generationMode, automaticSpeech: result.automaticSpeech } : null;
}

export async function dramaShotVideoInput(params, projectRatio, signal) {
  const { modelRef, capabilitiesVersion, mode } = params.videoCapability ?? selectStoryboardVideoCapability(
    await apiGetWorkbenchVideoCapabilities(params.model, { signal }), params.model, params.mode, params.automaticSpeech,
  );
  const spec = mode.parameters;
  const issue = firstFormatIssue(params.inputReferences ?? [], spec.allowedInputMedia)
    || firstFormatIssue(params.audioReferences ?? [], spec.allowedInputMedia?.audio);
  if (issue) throw new Error(issue);
  const duration = Number.parseFloat(params.duration);
  if (Number.isFinite(duration) && !storyboardVideoDurations(mode).includes(duration)) {
    throw new Error('当前分镜模式不支持所选时长');
  }
  if (params.resolution && !spec.resolutions.includes(params.resolution)) throw new Error('当前分镜模式不支持所选分辨率');
  if (params.audioReferences?.length && spec.referenceAudioLimits) {
    const validation = await validateSeedance20AudioReferences(params.audioReferences, spec.referenceAudioLimits, { signal });
    signal?.throwIfAborted();
    if (!validation.ok) throw new Error(validation.message);
  }
  return { modelRef, expectedCapabilitiesVersion: capabilitiesVersion,
    promptOverride: params.promptOverride || undefined, parameters: {
      mode: mode.mode,
      durationSeconds: Number.isFinite(duration) ? duration : undefined,
      resolution: params.resolution || (spec.requiresResolution ? spec.resolutions[0] : undefined),
      ratio: spec.ratios?.includes(projectRatio) ? projectRatio : undefined,
      generateAudio: spec.generateAudio ? params.sound : undefined,
    },
  };
}

export async function finishDramaShotMediaTask({
  projectId, episodeId, ownerId, shotId, type, command, selection, recoverOriginal, readAcceptedOnly, signal, apply, onAccepted,
}) {
  let record = getDramaShotMediaTasks(projectId, episodeId, ownerId).find(task => task.shotId === shotId && task.type === type);
  if (readAcceptedOnly && !record?.mediaTaskId) return null;
  if (record && isDramaShotCandidateEdit(type) && !recoverOriginal && !readAcceptedOnly
    && (!selection || JSON.stringify(selection) !== JSON.stringify(record.mediaInput.selection))) {
    throw pendingEditMismatch(record);
  }
  if (!record) {
    if (!command) return null;
    assertPendingTaskStorageReady(projectId, ownerId);
    if (getPendingTasks(projectId, episodeId).some(task => task.ownerId === ownerId
      && (task.directorInput || task.shotId === shotId))) {
      throw new Error('当前镜头仍有任务等待确认，请先查询原任务');
    }
    const requestId = crypto.randomUUID();
    record = { episodeId, ownerId, type, shotId, taskId: requestId, mediaInput: { ...command, selection, requestId } };
    addPendingTask(projectId, record);
  }
  const { mediaInput } = record;
  const expectedAction = type === 'video-edit' ? 'shot_video' : `shot_${type.replace('-', '_')}`;
  const check = (task, id = task.id) => {
    if (task.id !== id || task.requestId !== mediaInput.requestId || task.projectId !== projectId || task.itemId !== shotId
      || task.action !== expectedAction) throw new Error(`${labels[type]}回执与原请求不符`);
    return task;
  };
  const frameTask = (frame, id = frame.jobId) => {
    const target = mediaInput.target;
    if (frame.jobId !== id || frame.target?.position !== target.position || frame.target?.timestampSeconds !== target.timestampSeconds) {
      throw new Error('分镜选帧回执与所选画面不符');
    }
    return { id, itemId: shotId, state: frame.state, errorCode: frame.errorCode,
      output: frame.candidateId ? { candidateId: frame.candidateId, assetId: frame.assetId } : null };
  };
  const read = async (id, options) => type === 'frame' ? frameTask(await apiGetDramaShotFrame(shotId, id, options), id)
    : check(await apiGetScriptTask(projectId, id, options), id);
  const submit = async () => {
    const input = { ...mediaInput, signal };
    if (type === 'frame') return frameTask(await apiExtractDramaShotFrame(shotId, input));
    if (type === 'video-trim') return check(await apiTrimDramaShotVideo(shotId, input));
    if (type === 'image-edit') return check(await apiGenerateDramaShotImageEdit(shotId, input));
    if (type === 'video-edit') return check(await apiEditDramaShotVideo(shotId, input));
    return check(await apiGenerateDramaShotMedia(shotId, type, input));
  };
  try {
    let accepted;
    if (record.mediaTaskId) {
      accepted = await read(record.mediaTaskId, { signal });
      // 会话里保留的编号可能尚未落盘，重新确认写入再放行下一镜。
      if (onAccepted) addPendingTask(projectId, record);
    } else {
      accepted = await submit();
      record = { ...record, mediaTaskId: dramaId(accepted.id) };
      addPendingTask(projectId, record);
    }
    onAccepted?.();
    const pollOptions = { label: labels[type], signal, ...MEDIA_POLL_OPTIONS[type] };
    let result;
    let failure;
    try { result = await followDramaWork(accepted, read, pollOptions); }
    catch (error) {
      if (!error.result) throw error;
      failure = error;
      result = error.result;
    }
    const hasCandidate = Array.isArray(result.output) ? result.output.some(row => row.shotId === shotId && row.candidateIds?.length)
      : Boolean(result.output?.candidateId);
    if (result.state === 'succeeded' && type !== 'audio' && !hasCandidate) {
      throw new Error('生成任务已完成，等待候选编号读回');
    }
    const view = await apply(result);
    signal?.throwIfAborted();
    if (result.state !== 'unknown') removePendingTask(projectId, record.taskId, ownerId);
    if (failure) throw failure;
    return { ...result, view, mediaInput };
  } catch (error) {
    if (!signal?.aborted && !record.mediaTaskId && error.status >= 400 && error.status < 500 && ![408, 429].includes(error.status)) {
      removePendingTask(projectId, record.taskId, ownerId);
    }
    if (error.name === 'AbortError' || typeof error.code !== 'string') throw error;
    const operation = type === 'image-edit' ? mediaInput.operation : undefined;
    const sceneKey = operation === SMART_UPSCALE_OPERATION ? SMART_UPSCALE_SCENE
      : operation === 'outpaint' ? OUTPAINT_SCENE : undefined;
    // dramaCompleted 在本地拼接的状态提示包含错误码，任务回执只读取公开说明。
    const message = error.result ? error.result.errorMessage : error.isFallbackMessage ? undefined : error.message;
    const fallback = error.state === 'unknown' ? `${labels[type]}结果待确认，请勿重复提交`
      : error.state === 'conflicted' ? `${labels[type]}期间内容已变更，请刷新后检查` : undefined;
    error.message = sceneKey || fallback
      ? resolvePublicErrorMessage({ code: error.code, message, sceneKey, fallback })
      : workbenchErrorMessage({ code: error.code, message });
    if (error.code === 'IMAGE_MODEL_NOT_FOUND') {
      const guidance = mediaInput.modelRef?.startsWith('custom:')
        ? '请在「配置 API Key」中检查对应自定义服务商的模型 ID。'
        : '可在「配置 API Key → OneLinkAI」使用「测试连接 / 发现模型」。';
      error.message = `${error.message}。${guidance}`;
    }
    throw error;
  }
}
