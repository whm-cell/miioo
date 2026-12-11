export function toProviderModelOption(model) {
  return {
    value: model.modelRef,
    modelId: model.modelId,
    label: model.name ?? model.modelId ?? model.modelRef,
    providerId: model.providerId,
    providerName: model.providerName,
    providerKind: model.providerKind,
  };
}

export function groupProviderModelOptions(options) {
  if (!options.some(option => option.providerKind === 'custom')) return options;
  const groups = new Map();
  for (const option of options) {
    let group = groups.get(option.providerId);
    if (!group) {
      group = { id: option.providerId, label: option.providerName, options: [] };
      groups.set(option.providerId, group);
    }
    group.options.push(option);
  }
  return [...groups.values()];
}
