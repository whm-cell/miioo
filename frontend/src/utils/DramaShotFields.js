import { isBackendStoryboardId, isStoryboardSubjectReference } from './storyboardDataAdapter.js';
import { buildVideoPromptMentions } from './storyboardPromptBindingRepair.js';

const mainReferenceRole = '镜头参考';
const sameValue = (left, right) => JSON.stringify(left) === JSON.stringify(right);

function dialogueInput(segments) {
  return segments.filter(line => line.role?.trim() && line.lines?.trim()).map(line => ({
    speaker: line.role, text: line.lines,
    ...(line.subjectId ?? line.subject_id ? { subjectId: line.subjectId ?? line.subject_id } : {}),
    ...(line.voiceRef ? { voiceRef: line.voiceRef } : {}),
    ...(line.speed == null ? {} : { speed: line.speed }),
    ...(line.emotion == null ? {} : { emotion: line.emotion }),
  }));
}

export function dramaShotFieldChanges(previous, next) {
  const values = {
    description: next.description,
    lighting: next.lightShadow,
    ambientSound: next.ambientSound,
    framing: next.params.framing,
    cameraMotion: next.params.cameraMotion,
    angle: next.params.angle,
    composition: next.params.composition,
    durationSeconds: Number.parseFloat(next.params.duration),
    dialogues: dialogueInput(next.narration.segments),
    subjectIds: [...new Set(next.mainRefs.filter(isStoryboardSubjectReference).map(ref => ref.subjectId ?? ref.subject_id ?? ref.id))],
  };
  if (!previous) return { shotNumber: next.number, ...values };
  const before = dramaShotFieldChanges(null, previous);
  return Object.fromEntries(Object.entries(values).filter(([key, value]) => !sameValue(value, before[key])));
}

export function assetRefId(ref) {
  const id = ref?.assetId ?? ref?.asset_id ?? ref?.id;
  return isBackendStoryboardId(id) ? id : null;
}

function referencesFor(items, mediaType, role) {
  return (items ?? []).flatMap(item => {
    const assetId = assetRefId(item);
    if (!assetId || item.uploading || isStoryboardSubjectReference(item)) return [];
    return [{ assetId, mediaType, ...(role || item.role ? { role: role || item.role } : {}) }];
  });
}

function replaceReferences(previous, incoming, replacement) {
  const next = new Map(incoming.map(item => [`${item.mediaType}:${item.assetId}`, item]));
  const refs = [];
  for (const original of previous) {
    const key = `${original.mediaType}:${original.assetId}`;
    const updated = next.get(key);
    if (!replacement(original)) refs.push(original);
    else if (updated) refs.push(updated);
    next.delete(key);
  }
  return [...refs, ...next.values()];
}

export function writeDramaPrompt(prompt, subjects) {
  if (prompt == null) return prompt;
  const mentions = new Map(buildVideoPromptMentions(prompt, subjects).map(({ display, subject_id }) => [display, subject_id]));
  if (!mentions.size) return prompt;
  const tokens = [...mentions.keys()].sort((left, right) => right.length - left.length)
    .map(token => token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return prompt.replace(new RegExp(`(${tokens.join('|')})(?![\\u4e00-\\u9fffA-Za-z0-9_])`, 'g'),
    token => `@[${mentions.get(token)}]`);
}

export function showDramaPrompt(prompt, subjects) {
  return prompt?.replace(/@\[([^\]]+)\]/g, (original, id) => subjects.has(id) ? `@${subjects.get(id).name}` : original);
}

export function dramaCreationChanges(previous, { image, video, panel, mainRefs, subjects }) {
  const draft = { ...previous };
  if (image?.promptOverride !== undefined) draft.imagePromptOverride = writeDramaPrompt(image.promptOverride, subjects);
  if (video?.promptOverride !== undefined) draft.videoPromptOverride = writeDramaPrompt(video.promptOverride, subjects);
  if (video?.framePromptOverride !== undefined) draft.videoFramePrompt = video.framePromptOverride;
  if (panel === 'image') {
    draft.references = replaceReferences(draft.references, referencesFor(image.refImages, 'image'),
      item => item.mediaType === 'image' && item.role !== mainReferenceRole);
  }
  if (panel === 'video') {
    draft.firstFrameAssetId = assetRefId(video.refFirstFrame);
    draft.lastFrameAssetId = assetRefId(video.refLastFrame);
    const refs = [...referencesFor(video.refImages, 'image'), ...referencesFor(video.refVideos, 'video'), ...referencesFor(video.refAudios, 'audio')];
    draft.references = replaceReferences(draft.references, refs, item => item.role !== mainReferenceRole);
  }
  if (mainRefs) {
    draft.references = replaceReferences(draft.references, referencesFor(mainRefs, 'image', mainReferenceRole),
      item => item.role === mainReferenceRole);
  }
  return sameValue(previous, draft) ? {} : { creationForm: draft };
}
