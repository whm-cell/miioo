import { useState } from 'react';
import { uploadCanvasAsset } from '../../api/canvasAssets';
import { getAuthSessionGeneration } from '../../api/request';
import { getCanvasPermanentAssetId, isCanvasOutputProtected } from './CanvasAssets';
import { canvasImageEditCard } from './CanvasImageEdits';
import { getCanvasOperationLocks } from './CanvasOperationGuards';

const LOCAL_EDITS = new Set(['裁剪', '翻转']);

async function uploadMask(mask, signal) {
  if (!mask.startsWith('data:image/png;base64,')) throw new Error('蒙版必须是本地 PNG');
  const response = await fetch(mask, { signal });
  const file = new File([await response.blob()], '图片蒙版.png', { type: 'image/png' });
  return (await uploadCanvasAsset(file, 'image', { signal })).assetId;
}

function editParameters(sourceAssetId, options, asset, capabilities) {
  const parameters = { imageAssetId: sourceAssetId };
  if (options.mode === 'erase') parameters.prompt = '移除蒙版选区内的对象并自然填补背景，保留其他区域';
  else if (options.mode === 'upscale') {
    parameters.prompt = '在不改变画面内容的情况下提高画面清晰度和细节';
    if (options.target_resolution !== undefined) parameters.size = options.target_resolution;
  } else if (options.prompt?.trim()) parameters.prompt = options.prompt;
  if (capabilities.requiresAsync) parameters.async = true;
  if (options.mode === 'outpaint') {
    const { left_expansion_ratio, right_expansion_ratio, up_expansion_ratio, down_expansion_ratio } = options.expandOptions;
    const { width, height } = options.sourceSize ?? asset;
    parameters.geometry = {
      left: Math.round(left_expansion_ratio * width), right: Math.round(right_expansion_ratio * width),
      top: Math.round(up_expansion_ratio * height), bottom: Math.round(down_expansion_ratio * height),
    };
  }
  return parameters;
}

export function useCanvasImageEdits({ nodes, canvasId, cancelPendingClicks, start }) {
  const [editor, setEditor] = useState(null);
  const open = (nodeId, mode, model) => {
    const node = nodes.find((item) => item.id === nodeId);
    const asset = node?.data.asset;
    const sourceAssetId = getCanvasPermanentAssetId(asset);
    const expectedResultId = node?.data.canvasNodeState?.currentResultId;
    const capabilities = model?.spec;
    const localEdit = LOCAL_EDITS.has(mode);
    if (node?.type !== 'image' || !asset?.url || !sourceAssetId || !expectedResultId || isCanvasOutputProtected(node)
      || getCanvasOperationLocks(nodes).upstreamProtected.has(nodeId)) return;
    if (!localEdit && (!model?.modelRef || !capabilities?.operations?.includes(mode === '扩图' ? 'outpaint' : 'edit'))) return;
    cancelPendingClicks();
    const onSave = {
      async submitCanvas(options) {
        if (!localEdit && options.mode === 'upscale' && options.target_resolution !== undefined
          && !capabilities.allowedSizes?.includes(options.target_resolution)) {
          throw new Error('当前图片模型不支持所选分辨率，请更换模型或分辨率。');
        }
        const result = await start(nodeId, null, {
          expectedResultId, wait: true, prepare: async (signal) => {
            if (localEdit) {
              if (options.file?.type !== 'image/png') throw new Error('裁剪或翻转结果必须是 PNG');
              const output = await uploadCanvasAsset(options.file, 'image', { signal });
              return { operation: 'image.transform', parameters: { sourceAssetId, assetId: output.assetId } };
            }
            const parameters = editParameters(sourceAssetId, options, asset, capabilities);
            if (options.mask) parameters.maskAssetId = await uploadMask(options.mask, signal);
            return { operation: options.mode === 'outpaint' ? 'image.outpaint' : 'image.edit', modelRef: model.modelRef, parameters };
          },
        });
        const id = result.outputs[0]?.assetId;
        const view = result.target?.data.resultAssetViews?.[id];
        if (!view?.url) throw new Error('编辑已完成，请在节点历史中查看结果');
        return { id, imageUrl: view.url, originalUrl: view.originalUrl ?? view.url };
      },
    };
    setEditor({ canvasId, session: getAuthSessionGeneration(), mode, card: canvasImageEditCard(asset), onSave });
  };
  return { editor: editor?.canvasId === canvasId && editor.session === getAuthSessionGeneration() ? editor : null,
    open, close: () => setEditor(null) };
}
