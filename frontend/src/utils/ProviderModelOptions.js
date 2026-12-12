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

export function distinguishProviderNames(options) {
  const counts = new Map();
  for (const { label } of options) counts.set(label, (counts.get(label) ?? 0) + 1);
  return options.map(option => counts.get(option.label) > 1 && option.providerName
    ? { ...option, label: `${option.label}（${option.providerName}）` }
    : option);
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
