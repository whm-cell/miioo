/**
 * @file SubjectGenerationParams.js
 * @structure-index
 *   buildSubjectGenerationParams  组装主体生图参数  L12–L17
 *   buildSubjectEditParams  组装候选图模型编辑参数  L19–L27
 *
 * 更新记录
 *   2026-12-03  将界面中所选的能力映射为 Mio 参数。服务器从主体和项目编译提示词及参考图。
 *   2026-12-07  按目录能力为生图和候选图编辑设置异步参数。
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
    ...(model.requiresAsync ? { parameters: { async: true } } : {}),
  };
}
