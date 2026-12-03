/**
 * @file projectAdapter.js
 * @structure-index
 *
 * 漫剧项目按创建时间倒序展示。
 */

export function normalizeProjectList(projects = []) {
  return [...projects].sort((a, b) => {
    const timeA = new Date(a.createdAt || 0).getTime();
    const timeB = new Date(b.createdAt || 0).getTime();
    return timeB - timeA;
  });
}
