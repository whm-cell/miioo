import { apiReadEditedImage, normalizeEditedImage } from './ImageEdit.js';
import { uploadWorkbenchMedia } from './WorkbenchUpload.js';
import { apiAddSubjectImageFromAsset } from './subject.js';
import { apiCreateStoryboardMediaCandidate } from './storyboard.js';

export async function prepareImageEditDestination(scope) {
  const [kind, projectId, targetId] = (scope ?? '').split(':');
  if (['subject', 'storyboard'].includes(kind)) {
    if (!projectId || !targetId || [projectId, targetId].some(id => ['undefined', 'null'].includes(id))) {
      throw new Error('缺少原图片的项目或候选列表归属，尚未提交编辑');
    }
    return { kind, project_id: projectId, targetId };
  }
  if (!['creation', 'workbench'].includes(kind)) throw new Error('当前列表未连接云端编辑保存');
  return { kind };
}

export async function uploadImageEditFile(file, { sourceAssetId, editMode, signal } = {}) {
  if (!sourceAssetId || /^(local[-_:]|blob:)/.test(sourceAssetId)) throw new Error('缺少真实源资产编号');
  if (!['crop', 'flip'].includes(editMode)) throw new Error('不支持的图片编辑保存类型');
  const asset = await uploadWorkbenchMedia(file, { filename: 'image-edit.png', contentType: 'image/png', signal });
  const image = { id: asset.assetId, asset_id: asset.assetId, edit_type: 'image_edit', edit_mode: editMode, source_asset_id: sourceAssetId };
  return image;
}

export async function bindImageEditResult(image, destination, { signal } = {}) {
  const resolved = image.original_url || image.originalUrl ? image : {
    ...await apiReadEditedImage(image.asset_id ?? image.assetId ?? image.id, { signal }), ...image,
  };
  const normalized = normalizeEditedImage(resolved);
  if (destination.kind === 'subject') {
    await apiAddSubjectImageFromAsset(destination.project_id, destination.targetId, normalized.creationAssetId);
  } else if (destination.kind === 'storyboard') {
    try {
      await apiCreateStoryboardMediaCandidate(destination.project_id, destination.targetId, {
        media_type: 'image', asset_id: normalized.creationAssetId, source: 'asset-library',
        metadata: { edit_type: image.edit_type, edit_mode: image.edit_mode, source_asset_id: image.source_asset_id },
      });
    } catch (error) {
      if (error.name === 'AbortError') throw error;
      throw new Error('原件已登记，分镜候选绑定失败。请核对分镜候选的资产编号接入。', { cause: error });
    }
  }
  return normalized;
}
