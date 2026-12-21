import { formatEastEightDateTime } from '../../utils/formatTime.js';
// Empty slots keep their existing disabled layout and never carry a project ID.
export const HOME_OFFICIAL_EXAMPLES = [
  { id: 'official-canvas', slot: 'canvas', kind: 'canvas', name: '官方示例画布', official: true },
  { id: 'official-storyboard', slot: 'drama', kind: 'storyboard', name: '官方示例故事板', official: true },
];

export function homeExampleCards(slots) {
  return HOME_OFFICIAL_EXAMPLES.map(placeholder => {
    const card = slots[placeholder.slot];
    return card === null ? placeholder : {
      ...placeholder, name: card.title, cover: card.coverUrl, revision: card.revision,
    };
  });
}

export function projectEditedTime(project) {
  const value = formatEastEightDateTime(project.lastActivityAt ?? project.updated_at);
  return value === '未知' ? null : value;
}
export function selectHomeCards(projects, examples = HOME_OFFICIAL_EXAMPLES) {
  const unique = new Map();
  for (const project of projects) {
    if (project?.id == null || project.is_official || project.is_template) continue;
    unique.set(String(project.id), { ...project, kind: project.project_type === 'canvas' ? 'canvas' : 'storyboard', cover: project.cover ?? project.cover_url });
  }
  const sorted = [...unique.values()].sort((a, b) => (projectEditedTime(b) || '').localeCompare(projectEditedTime(a) || '') || String(a.id).localeCompare(String(b.id)));
  const compact = sorted.length > 2;
  return { compact, cards: compact ? sorted.slice(0, 3) : [...sorted, ...examples].slice(0, 2) };
}
