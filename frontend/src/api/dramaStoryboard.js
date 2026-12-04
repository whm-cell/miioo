import { dramaEpisodePath, dramaId, dramaItems, dramaModelRef, dramaRevision, dramaWriteVersion, readDrama, writeDrama } from './dramaRequest.js';
import { getDramaMedia } from './project.js';

const storyboardPath = episodeId => `${dramaEpisodePath(episodeId)}/storyboard`;
const shotPath = shotId => `/api/v1/drama-shots/${dramaId(shotId)}`;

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

export function apiSaveDramaShotImageEdit(shotId, { requestId, baseRevision, candidateId, assetId, signal }) {
  return writeDrama(`${shotPath(shotId)}/candidate-edits`, 'POST', {
    ...dramaWriteVersion(baseRevision, requestId), candidateId: dramaId(candidateId), mode: 'uploaded', assetId: dramaId(assetId),
  }, signal);
}

export function apiGenerateDramaShotImageEdit(shotId, { requestId, baseRevision, candidateId, modelRef, operation, instruction, parameters, signal }) {
  return writeDrama(`${shotPath(shotId)}/candidate-edits`, 'POST', {
    ...dramaWriteVersion(baseRevision, requestId), candidateId: dramaId(candidateId), mode: 'model',
    modelRef: dramaModelRef(modelRef), operation, instruction, parameters,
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

function resolveStoryboardMedia(projectId, assetIds, signal) {
  return getDramaMedia(projectId, [...new Set(assetIds.filter(Boolean))], { signal });
}

function mediaView(id, assetId, mediaType, asset, isFinalized) {
  if (!id || !assetId) return null;
  return {
    id, assetId, asset_id: assetId, media_type: mediaType, type: asset?.contentType ?? `${mediaType}/*`,
    name: mediaType === 'video' ? '分镜视频' : mediaType === 'audio' ? '配音' : '分镜图',
    url: asset?.originalUrl ?? null,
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

export async function apiReadDramaStoryboard(projectId, episodeId, { setId, signal } = {}) {
  const { set, shots } = await apiGetDramaStoryboard(episodeId, { setId, signal });
  const media = await resolveStoryboardMedia(projectId, shots.flatMap(shot => [
    shot.finalImageAssetId, shot.finalVideoAssetId, ...shot.audioClips.map(clip => clip.assetId),
    shot.creationForm.firstFrameAssetId, shot.creationForm.lastFrameAssetId,
    ...shot.creationForm.references.map(reference => reference.assetId),
  ]), signal);
  return { set, shots: shots.map(shot => toStoryboardShot(shot, media)) };
}

export async function apiListDramaShotCandidates(projectId, shotId, { signal } = {}) {
  const { finalImageCandidateId, finalVideoCandidateId, items } = await readDrama(`${shotPath(shotId)}/candidates`, {}, signal);
  const media = await resolveStoryboardMedia(projectId, items.map(item => item.assetId), signal);
  return items.map(item => ({
    ...mediaView(item.id, item.assetId, item.mediaType, media.get(item.assetId),
      item.id === finalImageCandidateId || item.id === finalVideoCandidateId),
    prompt: item.displayPrompt, source: item.source, taskId: item.taskId,
  }));
}
