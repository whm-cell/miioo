import { refreshDraftReference } from '../../api/WorkbenchReferences.js';
import { apiGetAudioVoice } from '../../api/voices.js';
import { isAudioFile, isVideoFile } from './CreationFileUtils.js';

function legacyReference(value, slot) {
  if (!value) return [];
  const materialId = value.materialId;
  const assetId = materialId ? undefined : value.assetId ?? value.asset_id;
  const file = value instanceof Blob && !assetId && !materialId ? value : undefined;
  return [{
    _uid: value._uid ?? crypto.randomUUID(), name: value.name ?? '旧草稿素材', slot, file, assetId, materialId,
    mediaType: value.mediaType ?? value.assetType ?? (isVideoFile(value) ? 'video' : isAudioFile(value) ? 'audio' : 'image'),
    contentType: value.type, size: value.size,
    ...(assetId || materialId || file ? {} : { available: false }),
  }];
}

export function migrateWorkbenchDraft(draft, type, readLegacyAudioText) {
  if (Array.isArray(draft.references) || draft.parameters) return draft;
  const references = [
    ...(draft.files ?? []).flatMap(file => legacyReference(file)),
    ...legacyReference(draft.firstFrameFile, 'firstFrame'),
    ...legacyReference(draft.lastFrameFile, 'lastFrame'),
  ];
  let parameters = {};
  if (type === 'image') {
    parameters = { aspect_ratio: draft.ratio, size: draft.resolution, n: draft.count == null ? undefined : Number.parseInt(draft.count, 10) };
  } else if (type === 'video') {
    const mode = draft.refMode === 'frame'
      ? draft.firstFrameFile && draft.lastFrameFile ? 'start_end' : draft.lastFrameFile ? 'last_frame' : 'first_frame'
      : draft.refMode === 'all' ? references.length ? 'full' : 'text_to_video' : draft.refMode;
    parameters = { mode, ratio: draft.videoRatio, resolution: draft.videoResolution, generateAudio: draft.soundEnabled,
      durationSeconds: draft.videoDuration == null ? undefined : Number.parseInt(draft.videoDuration, 10) };
  }
  const oldEffects = draft.dubbingEffects;
  const hasEffects = Boolean(oldEffects?.selectedEffects?.length || Object.values(oldEffects?.toneValues ?? {}).some(Boolean));
  return {
    prompt: type === 'dubbing' && draft.promptHTML ? readLegacyAudioText(draft.promptHTML) : draft.prompt,
    voiceRef: draft.selectedVoiceId || undefined, references, parameters,
    ...(type === 'dubbing' && hasEffects ? { unavailable: '旧版草稿有当前配音能力需要重新设置的效果，请确认清除旧参数后选择参数' } : {}),
  };
}

export async function resolveWorkbenchDraft(draft, { signal, readReference = refreshDraftReference, readVoice = apiGetAudioVoice } = {}) {
  const references = await Promise.all((draft.references ?? []).map(async reference => {
    try { return { ...await readReference(reference, { signal }), readError: '' }; }
    catch (error) {
      if (signal?.aborted || error.name === 'AbortError') throw error;
      return { ...reference, available: false, readError: error.message };
    }
  }));
  let voice;
  if (draft.voiceRef) {
    try { voice = await readVoice(draft.voiceRef, { signal }); }
    catch (error) {
      if (signal?.aborted || error.name === 'AbortError') throw error;
      voice = { voiceRef: draft.voiceRef, generationAvailable: false, readError: error.status === 404 ? '' : error.message };
    }
  }
  signal?.throwIfAborted();
  return { ...draft, references, voice };
}
