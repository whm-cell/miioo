/**
 * @file SubjectGenerationParams.js
 * @structure-index
 *   2026-12-03  将界面中所选的能力映射为 Mio 参数。服务器从主体和项目编译提示词及参考图。
 */

export function buildSubjectGenerationParams({ model, resolution, generationMode }) {
  const parameters = model.resolutions.includes(resolution) ? { size: resolution } : undefined;
  return { modelRef: model.value, generationMode, parameters };
}
