import { enrichMainRefs, isBackendStoryboardId, isStoryboardSubjectReference } from './storyboardDataAdapter.js';
import { buildVideoPromptMentions } from './storyboardPromptBindingRepair.js';

const mainReferenceRole = '镜头参考';
const SUBJECT_MENTION_PATTERN = /@\[([^[\]\r\n]+)\]/g;
const sameValue = (left, right) => JSON.stringify(left) === JSON.stringify(right);

function lookupDramaSubject(subjects, id) {
  if (!subjects || !id) return undefined;
  return subjects.get(id) ?? subjects.get(id.toLowerCase());
}

export function buildDramaSubjectMap(subjects = []) {
  const map = new Map();
  for (const subject of subjects) {
    if (!subject?.id) continue;
    map.set(subject.id, subject);
    const lower = String(subject.id).toLowerCase();
    if (lower !== subject.id && !map.has(lower)) map.set(lower, subject);
  }
  return map;
}

export function parseDramaSubjectMentions(text, subjects) {
  const source = String(text ?? '');
  if (!source) return [];
  const segments = [];
  const pushText = (chunk) => {
    if (!chunk) return;
    const last = segments[segments.length - 1];
    if (last?.kind === 'text') last.text += chunk;
    else segments.push({ kind: 'text', text: chunk });
  };
  let cursor = 0;
  for (const match of source.matchAll(SUBJECT_MENTION_PATTERN)) {
    const start = match.index;
    if (start > cursor) pushText(source.slice(cursor, start));
    const subject = lookupDramaSubject(subjects, match[1]);
    if (subject?.name) {
      segments.push({
        kind: 'mention',
        id: subject.id,
        name: subject.name,
        type: subject.type || 'char',
      });
    } else {
      pushText(match[0]);
    }
    cursor = start + match[0].length;
  }
  if (cursor < source.length) pushText(source.slice(cursor));
  return segments;
}

export function parsePanelPromptMentions(text, referenceItems = []) {
  const source = String(text ?? '');
  if (!source) return [];
  const byName = new Map();
  for (const item of referenceItems) {
    const name = String(item?.name ?? '').trim();
    if (!name || byName.has(name)) continue;
    byName.set(name, item);
  }
  const names = [...byName.keys()].sort((left, right) => right.length - left.length);
  if (names.length === 0) return [{ kind: 'text', text: source }];
  const pattern = new RegExp(
    `@(${names.map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})(?![A-Za-z0-9_])`,
    'g',
  );
  const segments = [];
  let cursor = 0;
  for (const match of source.matchAll(pattern)) {
    const start = match.index;
    if (start > cursor) segments.push({ kind: 'text', text: source.slice(cursor, start) });
    const name = match[1];
    const matched = byName.get(name);
    segments.push({ kind: 'mention', name, type: matched?._type ?? 'image' });
    cursor = start + match[0].length;
  }
  if (cursor < source.length) segments.push({ kind: 'text', text: source.slice(cursor) });
  return segments;
}

export function findActiveMentionQuery(textBeforeCaret) {
  const source = String(textBeforeCaret ?? '');
  const atIndex = source.lastIndexOf('@');
  if (atIndex === -1) return null;
  const query = source.slice(atIndex + 1);
  if (/[\s[\]]/.test(query)) return null;
  return { start: atIndex, query };
}

export function serializeSubjectMentionEditor(root) {
  const parts = [];
  const walk = (node) => {
    if (!node) return;
    if (node.nodeType === 3) {
      parts.push(node.textContent ?? '');
      return;
    }
    if (node.nodeType !== 1) return;
    const subjectId = node.dataset?.subjectId;
    if (subjectId) {
      parts.push(`@[${subjectId}]`);
      return;
    }
    const tag = String(node.tagName || '').toUpperCase();
    if (tag === 'BR') {
      parts.push('\n');
      return;
    }
    const isBlock = tag === 'DIV' || tag === 'P';
    if (isBlock && parts.length > 0) parts.push('\n');
    const children = Array.from(node.childNodes ?? []);
    for (const child of children) {
      if (isBlock && children.length === 1 && child.nodeType === 1 && String(child.tagName || '').toUpperCase() === 'BR') {
        continue;
      }
      walk(child);
    }
  };
  for (const child of Array.from(root?.childNodes ?? [])) walk(child);
  return parts.join('').replace(/\r\n?/g, '\n');
}

export function syncShotSubjectMainRefs(shot, subjectIds, subjects = []) {
  if (!shot || !Array.isArray(subjectIds)) return shot;
  const currentSubjectIds = (shot.mainRefs ?? [])
    .filter(isStoryboardSubjectReference)
    .map(ref => ref.subjectId ?? ref.subject_id ?? ref.id);
  if (sameValue(currentSubjectIds, subjectIds)) return shot;
  const byId = buildDramaSubjectMap(subjects);
  const nonSubjectRefs = (shot.mainRefs ?? []).filter(ref => !isStoryboardSubjectReference(ref));
  const nextSubjectRefs = subjectIds.map(subjectId => {
    const subject = lookupDramaSubject(byId, subjectId);
    return subject
      ? { id: subjectId, subjectId, type: subject.type || 'subject', name: subject.name }
      : { id: subjectId, subjectId, type: 'subject' };
  });
  return enrichMainRefs({ ...shot, mainRefs: [...nextSubjectRefs, ...nonSubjectRefs] }, subjects);
}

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
  return prompt.replace(new RegExp(`(${tokens.join('|')})(?![A-Za-z0-9_])`, 'g'),
    token => `@[${mentions.get(token)}]`);
}

export function showDramaPrompt(prompt, subjects) {
  return prompt?.replace(SUBJECT_MENTION_PATTERN, (original, id) => {
    const subject = lookupDramaSubject(subjects, id);
    return subject?.name ? `@${subject.name}` : original;
  });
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
