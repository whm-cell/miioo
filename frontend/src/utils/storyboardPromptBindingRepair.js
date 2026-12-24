/**
 * @file storyboardPromptBindingRepair.js
 *
 * 分镜视频提示词主体绑定工具。
 * 只负责根据当前提示词和主体参考数据计算绑定结果，不执行请求或 React 状态写回。
 */

function backendSubjectType(type) {
  if (type === 'char' || type === 'character') return 'character';
  if (type === 'scene') return 'scene';
  if (type === 'prop' || type === 'object') return 'prop';
  return type || 'character';
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function getSubjectId(subject) {
  return subject?.subjectId || subject?.subject_id || subject?.id;
}

function addMention(mentions, seen, subject) {
  const subjectId = getSubjectId(subject);
  if (!subjectId || seen.has(String(subjectId))) return;
  seen.add(String(subjectId));
  mentions.push({
    subject_id: subjectId,
    subject_type: backendSubjectType(subject.type || subject.subjectType || subject.subject_type),
    name: subject.name,
    display: `@${subject.name}`,
    display_text: `@${subject.name}`,
  });
}

/**
 * 根据当前提示词生成去重后的 video_prompt_mentions。
 * 只绑定有显式 @ 标签且名称唯一的主体，保留删除后展平的普通文本。
 */
export function buildVideoPromptMentions(prompt, subjects) {
  const items = Array.isArray(subjects) ? subjects : [];
  const byName = new Map();
  items.forEach((subject) => {
    const name = String(subject?.name || '').trim();
    if (!name) return;
    const list = byName.get(name) || [];
    list.push(subject);
    byName.set(name, list);
  });

  const names = [...byName.keys()].sort((a, b) => b.length - a.length);
  if (!prompt || names.length === 0) return [];
  const pattern = new RegExp(`@(${names.map(escapeRegExp).join('|')})(?![A-Za-z0-9_])`, 'g');
  const mentions = [];
  const seen = new Set();
  let match;
  while ((match = pattern.exec(prompt)) !== null) {
    const candidates = byName.get(match[1]) || [];
    if (candidates.length === 1) addMention(mentions, seen, candidates[0]);
  }

  return mentions;
}
