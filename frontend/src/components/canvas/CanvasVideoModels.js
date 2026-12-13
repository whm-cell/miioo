// 仅格式化显示文本，不改变选择器回调和请求中的时长原值。
export function formatCanvasVideoDuration(value) {
  const label = String(value ?? '');
  return /^\d+(?:\.\d+)?$/.test(label) ? `${label}s` : label;
}
