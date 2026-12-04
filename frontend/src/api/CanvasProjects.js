import { readCanvasResource, writeCanvasResource } from './canvas.js';

const PROJECTS = '/api/v1/canvas-projects';

function projectPath(projectId, suffix = '') {
  return `${PROJECTS}/${encodeURIComponent(projectId)}${suffix}`;
}

export function apiCreateCanvasProject({ name = '未命名项目', requestId = crypto.randomUUID(), signal } = {}) {
  return writeCanvasResource(PROJECTS, 'POST', { requestId, name }, signal);
}

export async function apiListCanvasProjects({ q, isCurrent = () => true, signal } = {}) {
  const items = [];
  let cursor;
  do {
    if (!isCurrent()) return [];
    const page = await readCanvasResource(PROJECTS, { q, limit: 100, cursor }, signal);
    items.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor);
  return items;
}

export function apiGetCanvasProject(projectId, { signal } = {}) {
  return readCanvasResource(projectPath(projectId), {}, signal);
}

export async function apiGetCanvasProjectEntry(projectId, { isCurrent = () => true, signal } = {}) {
  if (!isCurrent()) return null;
  return (await apiGetCanvasProject(projectId, { signal })).defaultCanvasId;
}

export function apiUpdateCanvasProject(projectId, { name, requestId = crypto.randomUUID(), signal }) {
  return writeCanvasResource(projectPath(projectId), 'PATCH', { requestId, name }, signal);
}

export function apiArchiveCanvasProject(projectId, { requestId = crypto.randomUUID(), signal } = {}) {
  return writeCanvasResource(projectPath(projectId), 'DELETE', { requestId }, signal);
}

export function apiCopyCanvasProject(projectId, { requestId = crypto.randomUUID(), signal } = {}) {
  return writeCanvasResource(projectPath(projectId, '/copies'), 'POST', { requestId }, signal);
}

export { apiReorderCanvasDocuments } from './canvas.js';
