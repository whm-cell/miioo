import {
  apiCopyPersonalLibraryNodes, apiDeletePersonalLibraryNodes, apiMovePersonalLibraryNodes,
  apiRenamePersonalLibraryFolder, apiRenamePersonalLibraryItem,
} from '../../api/AssetLibrary.js';
import { libraryNodeId, readLatestLibraryNodes } from './PersonalLibraryBrowse.js';

export function personalLibraryVersionedNode(node) {
  if (!Number.isSafeInteger(node.revision) || node.revision < 1) throw new Error('条目版本无效，请刷新目录后重试');
  return node.kind === 'folder'
    ? { kind: 'folder', folderId: node.folderId, baseRevision: node.revision }
    : { kind: 'item', libraryItemId: node.libraryItemId, baseRevision: node.revision };
}

export function personalLibraryDownloadSource(node) {
  return node.kind === 'folder'
    ? { kind: 'folder', folderId: node.folderId }
    : { kind: 'item', libraryItemId: node.libraryItemId };
}

export function libraryMaterialBlockReason(node, available) {
  if (node.kind !== 'item' || !['image', 'video'].includes(node.mediaType)) return '仅支持图片和视频';
  if (!available) return '原件不可用';
  const isImage = node.mediaType === 'image';
  const types = isImage ? ['image/jpeg', 'image/png', 'image/webp'] : ['video/mp4', 'video/quicktime'];
  if (node.contentType && !types.includes(node.contentType.toLowerCase())) return '该文件格式不受支持';
  const limit = isImage ? 20 : 50;
  if (node.size > limit * 1024 ** 2) return `文件超过认证素材 ${limit} MiB 上限`;
  return '';
}

const TREE_ACTIONS = { move: apiMovePersonalLibraryNodes, copy: apiCopyPersonalLibraryNodes, delete: apiDeletePersonalLibraryNodes };

export async function changePersonalLibraryNodes(kind, rows, { name, requestId, targetFolderId, signal }) {
  const items = rows.map(personalLibraryVersionedNode);
  if (kind === 'rename') {
    const node = rows[0];
    const rename = node.kind === 'folder' ? apiRenamePersonalLibraryFolder : apiRenamePersonalLibraryItem;
    return rename(libraryNodeId(node), { name, baseRevision: items[0].baseRevision, signal });
  }
  return TREE_ACTIONS[kind]({ items, requestId, targetFolderId, signal });
}

export async function submitPersonalLibraryChange(kind, rows, options) {
  try {
    return await changePersonalLibraryNodes(kind, rows, options);
  } catch (error) {
    if (error.status !== 409) throw error;
    if (error.code === 'FOLDER_NAME_CONFLICT') {
      throw Object.assign(error, { message: '目标目录已有同名文件夹，请更改名称或选择其他位置。' });
    }
    if (error.code !== 'REVISION_CONFLICT') throw error;
    try {
      error.latestRows = await readLatestLibraryNodes(rows, options);
      error.message = error.latestRows.length === rows.length
        ? '所选条目已被修改，已读取最新版本。请核对后重新确认。'
        : '所选条目已被修改，部分条目已不在个人库中。请刷新后重新选择。';
    } catch (readError) {
      error.message = '所选条目已被修改，最新版本读取失败。请刷新后重新选择。';
      error.latestError = readError;
    }
    throw error;
  }
}

export function libraryCopyReceipt({ folders, items }, targetFolderId) {
  return [
    ...folders.filter(folder => folder.parentId === targetFolderId).map(folder => ({
      id: `folder:${folder.folderId}`, name: folder.name,
    })),
    ...items.filter(item => item.folderId === targetFolderId).map(item => ({
      id: `item:${item.libraryItemId}`, name: item.name,
    })),
  ];
}
