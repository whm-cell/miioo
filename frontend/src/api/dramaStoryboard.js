import { dramaEpisodePath, dramaId, dramaItems, dramaModelRef, dramaRevision, dramaSmartUpscaleParameters, dramaWriteVersion, readDrama, writeDrama } from './dramaRequest.js';
import { getDramaMedia } from './project.js';
import { apiGetModels, resolveEffectiveDefaultModel } from './config.js';
import { apiGetWorkbenchVideoCapabilities } from './creation.js';
import { SMART_UPSCALE_OPERATION } from '../utils/MediaEditPolicy.js';

const storyboardPath = episodeId => `${dramaEpisodePath(episodeId)}/storyboard`;
const shotPath = shotId => `/api/v1/drama-shots/${dramaId(shotId)}`;
const CANDIDATE_BATCH_SIZE = 100;
const SHOT_VIDEO_EDIT_RESOLUTIONS = ['1080p', '4k'];
const SEEDANCE_VIDEO_EDIT_MODELS = new Set([
  'doubao-seedance-2.0', 'doubao-seedance-2-0', 'doubao-seedance-2-0-260128',
  'doubao-seedance-2-0-mini-260615', 'doubao-seedance-2-0-fast', 'doubao-seedance-2-0-fast-260128',
  'doubao-seedance-2-0-fast-v1', 'doubao-seedance-2-5-260628',
]);

function videoEditResolutionSupported(modes, resolution) {
  const editing = resolution === '1080p';
  const mode = modes.find(item => item.supported && item.mode === (editing ? 'video_edit' : 'video_ref'));
  const spec = mode?.parameters;
  if (!spec || spec.maxVideos < 1 || spec.maxInputs < 1 || !spec.resolutions.some(value => value.toLowerCase() === resolution)) return false;
  if (editing) return spec.audioSettings.includes('origin');
  return spec.generateAudio && spec.ratios.length > 0 && spec.durations.some(value => value <= 15
    && (!spec.referenceDurations.length || spec.referenceDurations.includes(value)));
}

export async function apiGetDramaShotVideoEditRoutes({ signal } = {}) {
  const { items, defaults } = await apiGetModels({ category: 'video', signal });
  const capable = SHOT_VIDEO_EDIT_RESOLUTIONS.map(async resolution => {
    const models = items.filter(({ providerKind, modelId, video }) => providerKind !== 'custom' && video?.runnable
      && (resolution === '1080p' ? video.adaptation?.profile === 'happyhorse-videos'
        : video.adaptation?.profile === 'volcengine-ark-videos' && SEEDANCE_VIDEO_EDIT_MODELS.has(modelId))
      && videoEditResolutionSupported(video.modes, resolution));
    const model = resolveEffectiveDefaultModel(models, defaults, 'video').model ?? models[0];
    if (!model) return null;
    const capability = await apiGetWorkbenchVideoCapabilities(model.modelRef, { signal });
    if (!capability.available || !videoEditResolutionSupported(capability.modes, resolution)) return null;
    return { modelRef: capability.modelRef, expectedCapabilitiesVersion: capability.capabilitiesVersion };
  });
  const inspected = await Promise.allSettled(capable);
  signal?.throwIfAborted();
  const routes = {};
  const errors = {};
  inspected.forEach((result, index) => {
    const resolution = SHOT_VIDEO_EDIT_RESOLUTIONS[index];
    if (result.status === 'fulfilled') routes[resolution] = result.value;
    else errors[resolution] = result.reason.message || '暂时无法读取视频模型能力';
  });
  return { routes, errors };
}

export function apiGetDramaStoryboard(episodeId, { setId, signal } = {}) {
  const path = storyboardPath(episodeId);
  return readDrama(setId ? `${path}/versions/${dramaId(setId)}` : path, {}, signal);
}

export async function apiListDramaStoryboardVersions(episodeId, { signal } = {}) {
  return dramaItems(await readDrama(`${storyboardPath(episodeId)}/versions`, {}, signal));
}

export function apiRestoreDramaStoryboardVersion(episodeId, setId, { requestId, baseSetRevision, signal }) {
  return writeDrama(`${storyboardPath(episodeId)}/versions/${dramaId(setId)}/restore`, 'POST', {
    requestId: dramaId(requestId), baseSetRevision: dramaRevision(baseSetRevision),
  }, signal);
}

export function apiGenerateDramaStoryboard(episodeId, { requestId, modelRef, baseSetRevision, instruction, source, signal }) {
  return writeDrama(`${storyboardPath(episodeId)}/generations`, 'POST', {
    requestId: dramaId(requestId), modelRef: dramaModelRef(modelRef),
    baseSetRevision: baseSetRevision === undefined ? undefined : dramaRevision(baseSetRevision),
    instruction, source,
  }, signal);
}

export function apiReworkDramaStoryboard(episodeId, { requestId, modelRef, baseSetRevision, mode, instruction, targetShotIds, analysisTaskId, signal }) {
  return writeDrama(`${storyboardPath(episodeId)}/rework`, 'POST', {
    requestId: dramaId(requestId), modelRef: dramaModelRef(modelRef), baseSetRevision: dramaRevision(baseSetRevision),
    mode, instruction, targetShotIds: targetShotIds?.map(dramaId),
    analysisTaskId: analysisTaskId === undefined ? undefined : dramaId(analysisTaskId),
  }, signal);
}

export function apiPatchDramaShot(shotId, { requestId, baseRevision, fields, signal }) {
  return writeDrama(shotPath(shotId), 'PATCH', { ...dramaWriteVersion(baseRevision, requestId), ...fields }, signal);
}

export function apiCreateDramaShot(episodeId, { requestId, baseRevision, fields, signal }) {
  return writeDrama(`${dramaEpisodePath(episodeId)}/shots`, 'POST', {
    requestId: dramaId(requestId), baseRevision: baseRevision === undefined ? undefined : dramaRevision(baseRevision), ...fields,
  }, signal);
}

export function apiCopyDramaShot(shotId, { requestId, baseRevision, signal }) {
  return writeDrama(`${shotPath(shotId)}/copies`, 'POST', dramaWriteVersion(baseRevision, requestId), signal);
}

export function apiDeleteDramaShot(shotId, { baseRevision, signal }) {
  return writeDrama(shotPath(shotId), 'DELETE', { baseRevision: dramaRevision(baseRevision) }, signal);
}

export function apiOrderDramaShots(episodeId, { requestId, baseRevision, shotIds, signal }) {
  return writeDrama(`${storyboardPath(episodeId)}/order`, 'PUT', {
    ...dramaWriteVersion(baseRevision, requestId), shotIds: shotIds.map(dramaId),
  }, signal);
}

export function apiGenerateDramaShotMedia(shotId, type, { requestId, baseRevision, modelRef, parameters, promptOverride, expectedCapabilitiesVersion, signal }) {
  return writeDrama(`${shotPath(shotId)}/${type}-generations`, 'POST', {
    ...dramaWriteVersion(baseRevision, requestId), modelRef: dramaModelRef(modelRef), parameters, promptOverride, expectedCapabilitiesVersion,
  }, signal);
}

export function apiExtractDramaShotFrame(shotId, { requestId, baseRevision, candidateId, target, signal }) {
  return writeDrama(`${shotPath(shotId)}/frames`, 'POST', {
    ...dramaWriteVersion(baseRevision, requestId), candidateId: dramaId(candidateId), target,
  }, signal);
}

export function apiGetDramaShotFrame(shotId, jobId, { signal } = {}) {
  return readDrama(`${shotPath(shotId)}/frames/${dramaId(jobId)}`, {}, signal);
}

export function apiTrimDramaShotVideo(shotId, { requestId, baseRevision, candidateId, startSeconds, endSeconds, signal }) {
  return writeDrama(`${shotPath(shotId)}/candidate-edits`, 'POST', {
    ...dramaWriteVersion(baseRevision, requestId), candidateId: dramaId(candidateId), mode: 'trim', startSeconds, endSeconds,
  }, signal);
}

export function apiEditDramaShotVideo(shotId, {
  requestId, baseRevision, candidateId, mode, modelRef, expectedCapabilitiesVersion, region, resolution, signal,
}) {
  return writeDrama(`${shotPath(shotId)}/candidate-edits`, 'POST', {
    ...dramaWriteVersion(baseRevision, requestId), candidateId: dramaId(candidateId), mode,
    modelRef: dramaModelRef(modelRef), expectedCapabilitiesVersion, region, resolution,
  }, signal);
}

export function apiSaveDramaShotImageEdit(shotId, { requestId, baseRevision, candidateId, assetId, signal }) {
  return writeDrama(`${shotPath(shotId)}/candidate-edits`, 'POST', {
    ...dramaWriteVersion(baseRevision, requestId), candidateId: dramaId(candidateId), mode: 'uploaded', assetId: dramaId(assetId),
  }, signal);
}

export function apiGenerateDramaShotImageEdit(shotId, { requestId, baseRevision, candidateId, modelRef, operation, instruction, parameters, signal }) {
  const body = { ...dramaWriteVersion(baseRevision, requestId), candidateId: dramaId(candidateId), mode: 'model' };
  if (operation === SMART_UPSCALE_OPERATION) {
    return writeDrama(`${shotPath(shotId)}/candidate-edits`, 'POST', {
      ...body, operation, instruction, parameters: dramaSmartUpscaleParameters(parameters, modelRef),
    }, signal);
  }
  if (operation === 'outpaint') {
    if (modelRef !== undefined) throw new Error('扩图由平台选模，请省略 modelRef');
    if (!parameters?.geometry || Object.keys(parameters).some(key => key !== 'geometry')) {
      throw new Error('扩图仅接受几何参数');
    }
    return writeDrama(`${shotPath(shotId)}/candidate-edits`, 'POST', {
      ...body, operation, instruction, parameters: { geometry: parameters.geometry },
    }, signal);
  }
  const masked = parameters?.maskAssetId !== undefined;
  if (masked && (modelRef !== undefined || operation !== undefined)) throw new Error('蒙版编辑由平台选模，请省略 modelRef 和 operation');
  return writeDrama(`${shotPath(shotId)}/candidate-edits`, 'POST', {
    ...body, ...(!masked && { modelRef: dramaModelRef(modelRef), operation }), instruction, parameters,
  }, signal);
}

export function apiCreateDramaShotCandidate(shotId, { requestId, baseRevision, assetId, mediaType, source, signal }) {
  return writeDrama(`${shotPath(shotId)}/candidates`, 'POST', {
    ...dramaWriteVersion(baseRevision, requestId), assetId: dramaId(assetId), mediaType, source,
  }, signal);
}

export function apiDeleteDramaShotCandidate(shotId, candidateId, { baseRevision, signal }) {
  return writeDrama(`${shotPath(shotId)}/candidates/${dramaId(candidateId)}`, 'DELETE', { baseRevision: dramaRevision(baseRevision) }, signal);
}

export function apiSetDramaShotFinal(shotId, { requestId, baseRevision, mediaType, candidateId, signal }) {
  const version = dramaWriteVersion(baseRevision, requestId);
  return writeDrama(`${shotPath(shotId)}/final`, candidateId == null ? 'DELETE' : 'PUT', {
    ...version, mediaType, candidateId: candidateId == null ? undefined : dramaId(candidateId),
  }, signal);
}

function mediaView(id, assetId, mediaType, asset, isFinalized) {
  if (!id || !assetId) return null;
  return {
    id, assetId, asset_id: assetId, media_type: mediaType, contentType: asset?.contentType, type: asset?.contentType ?? `${mediaType}/*`,
    name: mediaType === 'video' ? '分镜视频' : mediaType === 'audio' ? '配音' : '分镜图',
    url: asset?.originalUrl ?? null,
    originalUrl: asset?.originalUrl,
    expiresIn: asset?.expiresIn,
    downloadUrl: asset?.downloadUrl,
    thumbnail_url: asset?.thumbnailUrl, poster_url: asset?.posterUrl, preview_video_url: asset?.previewVideoUrl,
    hlsUrl: asset?.hlsUrl, duration: asset?.durationSeconds,
    width: asset?.width, height: asset?.height,
    is_finalized: isFinalized,
  };
}

function toStoryboardShot(shot, media) {
  const draft = shot.creationForm;
  const audioByLine = new Map();
  for (const clip of shot.audioClips) {
    const line = shot.dialogues[clip.dialogueIndex];
    if (!line || clip.transcript !== line.text || (clip.dialogueSpeed ?? null) !== (line.speed ?? null)
      || (line.voiceRef && line.voiceRef !== clip.voiceRef)) continue;
    const voices = audioByLine.get(clip.dialogueIndex) ?? new Map();
    if (!voices.has(clip.voiceRef)) voices.set(clip.voiceRef, { ...clip, url: media.get(clip.assetId)?.originalUrl });
    audioByLine.set(clip.dialogueIndex, voices);
  }
  const referenceEntry = ({ assetId, mediaType, role }) => ({
    ...mediaView(assetId, assetId, mediaType, media.get(assetId), false), role,
  });
  const references = draft.references.map(referenceEntry);
  const refImages = references.filter(ref => ref.media_type === 'image');
  return {
    ...shot, backendId: shot.id, number: shot.shotNumber, lightShadow: shot.lighting,
    params: {
      framing: shot.framing, cameraMotion: shot.cameraMotion, angle: shot.angle,
      composition: shot.composition, duration: `${shot.durationSeconds}s`,
    },
    narration: { segments: shot.dialogues.map((line, index) => {
      const voices = audioByLine.get(index);
      const clip = voices?.get(line.voiceRef);
      return { ...line, role: line.speaker, lines: line.text,
        voiceId: line.voiceRef, audioUrl: clip?.url,
        audioAssetId: clip?.assetId, audioDuration: clip?.durationMs ? clip.durationMs / 1000 : undefined,
        audioByVoice: Object.fromEntries(voices ?? []),
      };
    }) },
    mainRefs: [...shot.subjectIds.map(subjectId => ({ id: subjectId, subjectId, type: 'subject' })),
      ...refImages.filter(ref => ref.role === '镜头参考')],
    genParams: {},
    creationDraft: draft,
    creationForm: {
      image: { prompt: draft.imagePromptOverride ?? shot.imagePrompt, promptOverride: draft.imagePromptOverride, refImages },
      video: {
        prompt: draft.videoPromptOverride ?? shot.videoPrompt, promptOverride: draft.videoPromptOverride,
        frame_prompt: draft.videoFramePrompt, framePromptOverride: draft.videoFramePrompt, refImages,
        refVideos: references.filter(ref => ref.media_type === 'video'), refAudios: references.filter(ref => ref.media_type === 'audio'),
        refFirstFrame: draft.firstFrameAssetId ? referenceEntry({ assetId: draft.firstFrameAssetId, mediaType: 'image' }) : null,
        refLastFrame: draft.lastFrameAssetId ? referenceEntry({ assetId: draft.lastFrameAssetId, mediaType: 'image' }) : null,
      },
    },
    storyboardImage: mediaView(shot.finalImageCandidateId, shot.finalImageAssetId, 'image', media.get(shot.finalImageAssetId), true),
    storyboardVideo: mediaView(shot.finalVideoCandidateId, shot.finalVideoAssetId, 'video', media.get(shot.finalVideoAssetId), true),
  };
}

function shotAssetIds(shot) {
  return [
    shot.finalImageAssetId, shot.finalVideoAssetId, ...shot.audioClips.map(clip => clip.assetId),
    shot.creationForm.firstFrameAssetId, shot.creationForm.lastFrameAssetId,
    ...shot.creationForm.references.map(reference => reference.assetId),
  ];
}

async function readCandidateBatches(shotIds, signal) {
  const ids = [...new Set(shotIds)].map(dramaId);
  const lists = new Map();
  for (let offset = 0; offset < ids.length; offset += CANDIDATE_BATCH_SIZE) {
    const batch = ids.slice(offset, offset + CANDIDATE_BATCH_SIZE);
    const { shots } = await writeDrama('/api/v1/drama-shots/candidates/batch', 'POST', { shotIds: batch }, signal);
    // 不存在或无权的镜头被省略，保留有权但 items 为空的镜头。
    for (const id of batch) if (shots[id]) lists.set(id, shots[id]);
  }
  return lists;
}

async function readCandidateLists(shotIds, signal) {
  if (shotIds.length !== 1) return readCandidateBatches(shotIds, signal);
  const [id] = shotIds;
  return new Map([[id, await readDrama(`${shotPath(id)}/candidates`, {}, signal)]]);
}

async function resolveShotMedia(projectId, shots, lists, signal) {
  const ids = shots.flatMap(shotAssetIds);
  for (const [, { items }] of lists) for (const item of items) ids.push(item.assetId);
  const media = await getDramaMedia(projectId, ids, { signal, reuse: true });
  const candidates = {};
  for (const [id, { items, finalImageCandidateId, finalVideoCandidateId }] of lists) {
    candidates[id] = items.map(item => ({
      ...mediaView(item.id, item.assetId, item.mediaType, media.get(item.assetId),
        item.id === finalImageCandidateId || item.id === finalVideoCandidateId),
      prompt: item.displayPrompt, source: item.source, taskId: item.taskId,
      createdAt: item.createdAt ?? null, generation: item.generation ?? null,
    }));
  }
  return { shots: shots.map(shot => toStoryboardShot(shot, media)), candidates };
}

export async function apiReadDramaStoryboard(projectId, episodeId, { setId, signal } = {}) {
  const { set, shots } = await apiGetDramaStoryboard(episodeId, { setId, signal });
  const result = await resolveShotMedia(projectId, shots, [], signal);
  return { set, shots: result.shots };
}

export async function apiListDramaShotCandidatesBatch(projectId, shotIds, { signal } = {}) {
  if (!Array.isArray(shotIds) || !shotIds.length) throw new Error('请提供非空的镜头编号列表');
  const lists = await readCandidateBatches(shotIds, signal);
  return (await resolveShotMedia(projectId, [], lists, signal)).candidates;
}

export async function apiListDramaShotCandidates(projectId, shotId, options) {
  const signal = options?.signal;
  const lists = await readCandidateLists([shotId], signal);
  return (await resolveShotMedia(projectId, [], lists, signal)).candidates[shotId];
}

// 镜头内容与定稿由 revision 标识，排序单独由快照决定。未变化的镜头沿用已解析的视图。
export async function apiResolveDramaStoryboardChanges(projectId, episodeId, metadata, {
  targets, previous, limit, setId, signal,
}) {
  const sameSet = previous?.set?.id === metadata.set?.id;
  const before = new Map((sameSet ? previous?.shots ?? [] : []).map(shot => [shot.id, shot]));
  const visible = new Set((sameSet ? previous?.shots ?? [] : []).slice(0, limit).map(shot => shot.id));
  const changed = shot => {
    const old = before.get(shot.id);
    return targets.has(shot.id) || !old || shot.revision !== old.revision
      || shot.finalImageCandidateId !== old.finalImageCandidateId || shot.finalVideoCandidateId !== old.finalVideoCandidateId;
  };
  const needsCandidates = (shot, index) => targets.has(shot.id) || (index < limit && (changed(shot) || !visible.has(shot.id)));
  const requested = metadata.shots.filter(needsCandidates).map(shot => shot.id);
  const lists = await readCandidateLists(requested, signal);
  // 较晚加入批次的完成回执可能晚于快照取样。候选修订领先时，只追读一次元数据再合签。
  if (metadata.shots.some(shot => lists.get(shot.id)?.revision > shot.revision)) {
    metadata = await apiGetDramaStoryboard(episodeId, { setId, signal });
    const queried = new Set(requested);
    const additions = metadata.shots.filter((shot, i) => needsCandidates(shot, i) && !queried.has(shot.id));
    for (const [id, list] of await readCandidateLists(additions.map(shot => shot.id), signal)) lists.set(id, list);
  }
  const affected = metadata.shots.filter(changed);
  const selected = metadata.shots.filter((shot, i) => needsCandidates(shot, i) && lists.has(shot.id)).map(shot => {
    const list = lists.get(shot.id);
    if (list.revision !== shot.revision) throw new Error('分镜版本已变化，等待镜头候选读回');
    return [shot.id, list];
  });
  const result = await resolveShotMedia(projectId, affected, selected, signal);
  const updates = new Map(result.shots.map(shot => [shot.id, shot]));
  const shots = metadata.shots.map(shot => {
    if (updates.has(shot.id)) return updates.get(shot.id);
    const old = before.get(shot.id);
    return old.sortOrder === shot.sortOrder ? old : { ...old, sortOrder: shot.sortOrder };
  });
  return { snapshot: { set: metadata.set, shots }, candidates: result.candidates };
}
