// 名称只影响菜单顺序，提交时按当前模式读取目录中的实际路由。
const VIDEO_MODEL_SORT_PRIORITY = Object.freeze([
  'seedance',
  'kling',
  'happyhorse',
  'vidu',
  'veo',
]);

function getVideoModelSortPriority(option) {
  const searchableText = [option.value, option.label].join(' ').toLowerCase();
  const matchedPriority = VIDEO_MODEL_SORT_PRIORITY.findIndex((keyword) => (
    searchableText.includes(keyword)
  ));

  return matchedPriority === -1 ? VIDEO_MODEL_SORT_PRIORITY.length : matchedPriority;
}

export function sortVideoModelOptions(options = []) {
  return options
    .map((option, originalIndex) => ({
      option,
      originalIndex,
      priority: getVideoModelSortPriority(option),
    }))
    .sort((first, second) => first.priority - second.priority || first.originalIndex - second.originalIndex)
    .map(({ option }) => option);
}

export function resolveVideoModelRoute({ modelOption, generationMode } = {}) {
  return modelOption?.routeModels?.[generationMode] || null;
}
