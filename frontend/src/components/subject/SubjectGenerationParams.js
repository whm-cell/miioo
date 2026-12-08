/**
 * @file SubjectGenerationParams.js
 * @structure-index
 *   buildSubjectGenerationParams  组装主体生图参数  L13–L18
 *   buildSubjectEditParams  组装候选图模型编辑参数  L20–L28
 *
 * 更新记录
 *   2026-12-03  将界面中所选的能力映射为 Mio 参数。服务器从主体和项目编译提示词及参考图。
 *   2026-12-07  按目录能力为生图和候选图编辑设置异步参数。
 *   2026-12-08  生图和候选图编辑分别匹配各自的异步操作。
 */

export function buildSubjectGenerationParams({ model, resolution, generationMode }) {
  const parameters = {};
  if (model.resolutions.includes(resolution)) parameters.size = resolution;
  if (model.requiresAsync === true) parameters.async = true;
  return { modelRef: model.value, generationMode, parameters: Object.keys(parameters).length ? parameters : undefined };
}

export function buildSubjectEditParams({ model, candidateId, instruction }) {
  return {
    candidateId,
    mode: 'model',
    modelRef: model.value,
    instruction,
    ...(model.requiresEditAsync === true ? { parameters: { async: true } } : {}),
  };
}
