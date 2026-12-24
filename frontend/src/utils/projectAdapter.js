/**
 * @file projectAdapter.js
 * @structure-index 项目字段兼容和最近活动时间。排序留给取齐所有项目后的列表。
 */

export function normalizeProject(project) {
  return { ...project, cover: project.cover ?? project.cover_url };
}

export function normalizeProjectList(projects = []) {
  return (Array.isArray(projects) ? projects : []).map(normalizeProject);
}

export function projectActivityTime(project) {
  const time = Date.parse(project.lastActivityAt ?? project.updated_at);
  return Number.isFinite(time) ? time : null;
}

// 改名回执只带项目自身的更新时间，保留列表中可能更晚的生成活动。
export function projectAfterRename(project, saved) {
  const updated = saved.updated_at;
  return {
    ...project,
    name: saved.name,
    ...(saved.revision == null ? {} : { revision: saved.revision }),
    updated_at: updated,
    updatedAt: updated,
    lastActivityAt: Date.parse(updated) >= (projectActivityTime(project) ?? -Infinity)
      ? updated : project.lastActivityAt,
  };
}
