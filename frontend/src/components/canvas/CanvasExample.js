// 预览只使用公开节点属性和当前选中的输出。连线由 readCanvasDocument 从 businessBindings 还原。
export function restoreExampleNode(node, state, media) {
  const { modelName, model, ...data } = node.data;
  const displayModel = [modelName, model].find(value => typeof value === 'string' && value.trim()
    && !/(?:custom:|onelink:model:|[<>]|[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})/i.test(value));
  const output = state?.outputs?.find(item => item.resultId === state.currentResultId);
  const transcript = node.type === 'audio' ? output?.transcript : undefined;
  const file = media.get(output?.assetId ?? data.assetId);
  const asset = file?.url ? {
    asset_id: file.id, asset_type: file.type, url: file.url, preview_url: file.url,
    original_url: file.url, thumbnail_url: file.thumbnailUrl, poster_url: file.posterUrl,
    ...(transcript && { transcript }),
  } : null;
  return { ...node, draggable: false, connectable: false, data: {
    ...data, asset,
    ...(displayModel && { modelName: displayModel }),
    ...(transcript && !data.prompt?.trim() && { prompt: transcript }),
    ...(output?.text != null && { content: output.text }),
  } };
}
