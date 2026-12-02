import { apiGetPersonalLibraryFolder, apiListPersonalLibraryNodes, apiSearchPersonalLibrary } from '../../api/AssetLibrary.js';

export const MAX_LIBRARY_DEPTH = 10;
export const LIBRARY_ROOT = { folderId: null, name: '我的资产', displayDepth: 1 };
export const canCreateLibraryFolder = displayDepth => displayDepth < MAX_LIBRARY_DEPTH;
export const libraryNodeId = node => node.kind === 'folder' ? node.folderId : node.libraryItemId;
export const libraryNodeKey = node => `${node.kind}:${libraryNodeId(node)}`;

function advanceCursor(seen, cursor) {
  if (cursor && seen.has(cursor)) throw new Error('目录分页未推进，请重试');
  seen.add(cursor);
  return cursor;
}

export async function locateLibraryItem({ folderId, libraryItemId, signal, read = apiListPersonalLibraryNodes }) {
  const items = [];
  const seen = new Set();
  let cursor;
  do {
    const page = await read({ folderId, cursor, limit: 40, signal });
    signal?.throwIfAborted();
    items.push(...page.items);
    const found = page.items.some(node => node.kind === 'item' && node.libraryItemId === libraryItemId);
    if (found || !page.nextCursor) return { ...page, items, found };
    cursor = advanceCursor(seen, page.nextCursor);
  } while (cursor);
}

export function libraryDestinationStatus(kind, rows, breadcrumbs, height) {
  const target = breadcrumbs.at(-1) ?? LIBRARY_ROOT;
  const targetIds = new Set(breadcrumbs.map(folder => folder.folderId));
  if (rows.some(row => row.kind === 'folder' && targetIds.has(row.folderId))) {
    return { reason: '所选文件夹及其子目录不可作为目标', canOpen: false };
  }
  if (target.displayDepth + height > MAX_LIBRARY_DEPTH) {
    return { reason: '操作后目录将超过 10 层', canOpen: false };
  }
  if (kind === 'move' && rows.some(row => (row.kind === 'folder' ? row.parentId : row.folderId) === target.folderId)) {
    return { reason: '此处是所选条目的当前目录', canOpen: true };
  }
  return { reason: '', canOpen: true };
}

async function scanFolder(folderId, visit, { signal, read = apiListPersonalLibraryNodes }) {
  const seen = new Set();
  let cursor;
  do {
    const page = await read({ folderId, cursor, limit: 100, signal });
    signal?.throwIfAborted();
    if (visit(page.items)) return;
    cursor = advanceCursor(seen, page.nextCursor);
  } while (cursor);
}

export async function readLibrarySelectionHeight(rows, options = {}) {
  const queue = rows.filter(row => row.kind === 'folder').map(row => ({ ...row, height: 1 }));
  const seen = new Map();
  let height = 0;
  while (queue.length) {
    const group = queue.splice(0, 4);
    await Promise.all(group.map(async folder => {
      options.signal?.throwIfAborted();
      if ((seen.get(folder.folderId) ?? 0) >= folder.height) return;
      seen.set(folder.folderId, folder.height);
      if (seen.size > 500) throw new Error('所选目录包含超过 500 个文件夹，请缩小选择范围');
      height = Math.max(height, folder.height);
      if (folder.displayDepth >= MAX_LIBRARY_DEPTH) return;
      await scanFolder(folder.folderId, items => {
        const folders = items.filter(node => node.kind === 'folder');
        queue.push(...folders.map(child => ({ ...child, height: folder.height + 1 })));
        return folders.length < items.length;
      }, options);
    }));
  }
  return height;
}

const noLongerActive = error => ['FOLDER_NOT_FOUND', 'FOLDER_NOT_ACTIVE'].includes(error.code);

export async function readLatestLibraryNodes(rows, { signal, read, readFolder = apiGetPersonalLibraryFolder } = {}) {
  const latest = new Map();
  const folders = rows.filter(row => row.kind === 'folder');
  for (const row of folders) {
    try {
      const folder = await readFolder(row.folderId, { signal });
      latest.set(libraryNodeKey(row), { ...folder, kind: 'folder' });
    } catch (error) {
      if (!noLongerActive(error)) throw error;
    }
  }
  const files = rows.filter(row => row.kind === 'item');
  const pending = new Set(files.map(libraryNodeKey));
  const parents = new Set(files.map(row => row.folderId));
  const scanned = new Set();
  async function readParent(folderId, children) {
    try {
      await scanFolder(folderId, items => {
        for (const node of items) {
          if (node.kind === 'folder') children?.push(node.folderId);
          else if (pending.delete(libraryNodeKey(node))) latest.set(libraryNodeKey(node), node);
        }
        return pending.size === 0;
      }, { signal, read });
    } catch (error) {
      if (!noLongerActive(error)) throw error;
    }
  }
  const descendants = new Map();
  for (const parent of parents) {
    if (!pending.size) break;
    const children = [];
    await readParent(parent, children);
    scanned.add(parent);
    descendants.set(parent, children);
  }
  // An item may have moved and changed its name. Read the tree by ID after checking its known parent.
  const queue = [null];
  const visited = new Set();
  for (let index = 0; pending.size && index < queue.length; index++) {
    const parent = queue[index];
    if (visited.has(parent)) continue;
    visited.add(parent);
    if (scanned.has(parent)) queue.push(...descendants.get(parent));
    else await readParent(parent, queue);
  }
  return rows.map(row => latest.get(libraryNodeKey(row))).filter(Boolean);
}

export async function readLibraryPage({ folderId, q, locateId, cursor, signal }) {
  if (q) return apiSearchPersonalLibrary({ q, cursor, limit: 40, signal });
  const page = locateId && !cursor
    ? await locateLibraryItem({ folderId, libraryItemId: locateId, signal })
    : await apiListPersonalLibraryNodes({ folderId, cursor, limit: 40, signal });
  return { ...page, context: { breadcrumbs: page.breadcrumbs, displayDepth: page.displayDepth } };
}
