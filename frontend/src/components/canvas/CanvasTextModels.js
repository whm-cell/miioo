export function getCanvasTextModels(list) {
  return (Array.isArray(list) ? list : [])
    .filter((model) => typeof model.modelRef === 'string' && model.runnable === true)
    .map((model) => ({ value: model.modelRef, modelId: model.modelId, label: model.name ?? model.modelId ?? model.modelRef }));
}

export function getCanvasTextModelValue(models, selected, defaultModelRef) {
  const chosen = selected && models.find(model => model.value === selected || model.modelId === selected);
  return chosen?.value ?? models.find(model => model.value === defaultModelRef)?.value ?? '';
}
