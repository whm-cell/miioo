import { useState } from 'react';
import { uploadCanvasAsset } from '../../api/canvasAssets';
import { getAuthSessionGeneration } from '../../api/request';
import { checkSmartUpscaleSize, closestImageAspectRatio, EDIT_MODE_LABELS, OUTPAINT_DEFAULT_PROMPT,
  OUTPAINT_SCENE, outpaintGeometry, SMART_UPSCALE_SCENE } from '../../utils/MediaEditPolicy';
import { IMAGE_EDIT_SCENES, isUnsupportedScene } from '../../utils/ProviderModelMessages';
import { showUnsupportedScene } from '../image-edit/ImageSceneActions';
import { getCanvasPermanentAssetId, isCanvasOutputProtected } from './CanvasAssets';
import { canvasImageEditCard } from './CanvasImageEdits';
import { getCanvasOperationLocks } from './CanvasOperationGuards';

const LOCAL_EDITS = new Set(['crop', 'flip']);

async function uploadMask(mask, signal) {
  if (typeof mask !== 'string' || !mask.startsWith('data:image/png;base64,')) throw new Error('蒙版必须是本地 PNG');
  const response = await fetch(mask, { signal });
  const file = new File([await response.blob()], '图片蒙版.png', { type: 'image/png' });
  return (await uploadCanvasAsset(file, 'image', { signal })).assetId;
}

export function useCanvasImageEdits({ nodes, canvasId, cancelPendingClicks, start }) {
  const [editor, setEditor] = useState(null);
  const open = (nodeId, mode, imageEditScenes) => {
    const node = nodes.find((item) => item.id === nodeId);
    const asset = node?.data.asset;
    if (node?.type !== 'image' || !asset?.url) return;
    const editMode = Object.keys(EDIT_MODE_LABELS).find((key) => EDIT_MODE_LABELS[key] === mode);
    const localEdit = LOCAL_EDITS.has(editMode);
    const scene = imageEditScenes?.[IMAGE_EDIT_SCENES[editMode]];
    if (!localEdit && scene?.available !== true) {
      if (scene?.available === false && isUnsupportedScene(scene.reason)) showUnsupportedScene();
      return;
    }
    const sourceAssetId = getCanvasPermanentAssetId(asset);
    const expectedResultId = node.data.canvasNodeState?.currentResultId;
    const needsMask = editMode === 'inpaint' || editMode === 'erase';
    const upscaling = editMode === 'upscale';
    if (!sourceAssetId || !expectedResultId || isCanvasOutputProtected(node)
      || getCanvasOperationLocks(nodes).upstreamProtected.has(nodeId)) return;
    cancelPendingClicks();
    const onSave = {
      async submitCanvas(options) {
        if (!localEdit && options?.mode !== editMode) throw new Error('请重新打开对应的图片编辑工具');
        if (upscaling) checkSmartUpscaleSize(options.target_resolution, scene.supportedSizes);
        if (needsMask && !options.mask) throw new Error('缺少有效的 PNG 编辑蒙版');
        const geometry = editMode === 'outpaint' ? outpaintGeometry(options.sourceSize ?? asset, options) : undefined;
        const result = await start(nodeId, null, {
          expectedResultId, wait: true, prepare: async (signal) => {
            if (localEdit) {
              if (options.file?.type !== 'image/png') throw new Error('裁剪或翻转结果必须是 PNG');
              const output = await uploadCanvasAsset(options.file, 'image', { signal });
              return { operation: 'image.transform', parameters: { sourceAssetId, assetId: output.assetId } };
            }
            if (needsMask) {
              const prompt = editMode === 'erase' ? '移除蒙版选区内的对象并自然填补背景，保留其他区域' : options.prompt;
              const maskAssetId = await uploadMask(options.mask, signal);
              return { operation: 'image.edit', parameters: { imageAssetId: sourceAssetId, prompt, maskAssetId } };
            }
            if (upscaling) {
              const aspectRatio = closestImageAspectRatio(options.sourceSize ?? asset);
              return { operation: SMART_UPSCALE_SCENE, parameters: {
                imageAssetId: sourceAssetId, prompt: '在不改变画面内容的情况下提高画面清晰度和细节',
                size: options.target_resolution, ...(aspectRatio && { aspectRatio }),
              } };
            }
            return { operation: OUTPAINT_SCENE, parameters: {
              imageAssetId: sourceAssetId, prompt: options.prompt?.trim() ? options.prompt : OUTPAINT_DEFAULT_PROMPT, geometry,
            } };
          },
        });
        const id = result.outputs[0]?.assetId;
        const view = result.target?.data.resultAssetViews?.[id];
        if (!view?.url) throw new Error('编辑已完成，请在节点历史中查看结果');
        return { id, imageUrl: view.url, originalUrl: view.originalUrl ?? view.url };
      },
    };
    setEditor({ canvasId, session: getAuthSessionGeneration(), mode, card: canvasImageEditCard(asset), onSave, imageEditScenes });
  };
  return { editor: editor?.canvasId === canvasId && editor.session === getAuthSessionGeneration() ? editor : null,
    open, close: () => setEditor(null) };
}
