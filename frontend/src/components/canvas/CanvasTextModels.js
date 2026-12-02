export function getCanvasTextModels(list) {
  return (Array.isArray(list) ? list : [])
    .filter((model) => typeof model.modelRef === 'string' && model.runnable === true)
    .map((model) => ({ value: model.modelRef, modelId: model.modelId, label: model.name ?? model.modelId ?? model.modelRef,
      isDefault: model.preferences?.some((entry) => entry.usage === 'chat' && entry.isDefault && entry.enabled) }));
}

export function getCanvasTextModelValue(models, selected) {
  return models.find((model) => model.value === selected || model.modelId === selected)?.value
    ?? models.find((model) => model.isDefault)?.value ?? models[0]?.value ?? '';
}
