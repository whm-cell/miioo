import { toProviderModelOption } from '../../utils/ProviderModelOptions.js';

export function getCanvasTextModels(list) {
  return (Array.isArray(list) ? list : [])
    .filter((model) => typeof model.modelRef === 'string' && model.runnable === true)
    .map(toProviderModelOption);
}

export function getCanvasTextModelValue(models, selected, defaultModelRef) {
  // 保存裸模型 ID 的历史节点来自 OneLink。新选择始终使用唯一模型引用。
  const chosen = selected && (models.find(model => model.value === selected)
    ?? models.find(model => model.providerKind !== 'custom' && model.modelId === selected));
  return chosen?.value ?? models.find(model => model.value === defaultModelRef)?.value ?? '';
}
