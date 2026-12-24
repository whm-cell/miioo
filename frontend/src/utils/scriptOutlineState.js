// 设定和主体名册是 JSON。忽略对象键序，保留数组顺序和字段值。
function sameContent(left, right) {
  if (left === right) return true;
  if (!left || !right || typeof left !== 'object' || typeof right !== 'object') return false;
  if (Array.isArray(left) !== Array.isArray(right)) return false;
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length
    && keys.every(key => Object.hasOwn(right, key) && sameContent(left[key], right[key]));
}

export function hasUnpublishedStructureChanges(structure) {
  const published = structure?.publishedData;
  if (!published) return false;
  // reopen 也递增 revision。优先比较原始数据，避免展示补值和正式分集状态干扰。
  const draft = structure.data ?? structure;
  if (!sameContent(draft.scriptDesign, published.scriptDesign) || !sameContent(draft.subjects, published.subjects)) return true;
  const items = draft.items ?? draft.episodes ?? [];
  const previous = published.items ?? published.episodes ?? [];
  return items.length !== previous.length || items.some((item, index) => {
    const prior = previous[index];
    return (item.itemId ?? item.id) !== (prior.itemId ?? prior.id)
      || item.title !== prior.title
      || (item.summary ?? item.synopsis) !== (prior.summary ?? prior.synopsis)
      || (item.text ?? item.content) !== (prior.text ?? prior.content);
  });
}

export function hasExtractedEpisodeStatus(episodes) {
  return Array.isArray(episodes) && episodes.some(episode =>
    ['extracted', 'storyboarded', 'editing', 'edited'].includes(episode?.status));
}

export function deriveScriptOutlineActionState({
  outlineType, stage, structure, hasExtractedSubjects, hasPendingExtractionFailure, isExtracting, isEditingOutline,
}) {
  if (outlineType === 'storyboard') return { kind: 'storyboard' };
  if (isExtracting) return { kind: 'extracting', hideEpisodeActions: true };
  const changed = hasUnpublishedStructureChanges(structure);
  if (changed && stage === 'structured') return { kind: 'modified', hideEpisodeActions: false };
  if (changed && stage === 'dialogue') return { kind: 'dialogue_modified', hideEpisodeActions: false };
  if (hasExtractedSubjects && !hasPendingExtractionFailure && !changed) {
    return isEditingOutline
      ? { kind: 'editing_clean', hideEpisodeActions: false }
      : { kind: 'locked', hideEpisodeActions: true };
  }
  return { kind: 'initial', hideEpisodeActions: false, isRetry: Boolean(hasExtractedSubjects) };
}
