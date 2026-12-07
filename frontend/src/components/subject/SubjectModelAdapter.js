/**
 * @file SubjectModelAdapter.js
 * @structure-index
 *
 * ─── 纯数据转换 ─────────────────────────────────────────────────────
 *   normalizeSubjectImageModels  将目录模型及权威默认引用转换为生图选项  L17–L31
 *
 * ─── 依赖边界 ───────────────────────────────────────────────────────
 *   只接收接口数据并返回新数组。
 *
 * ─── 更新记录 ───────────────────────────────────────────────────────
 *   2026-10-23  仅采用服务器可用模型，目录为空时暂停提交并保留草稿。
 *   2026-12-04  使用当前有效默认引用，未提供固定尺寸时保留模型默认行为。
 *   2026-12-07  从服务器目录读取图片模型的异步要求。
 */

export function normalizeSubjectImageModels(items, defaultModelRef = null) {
  return items.filter(model => model.image?.runnable && model.image.parameters).map(model => {
    const parameters = model.image.parameters;
    return {
      value: model.modelRef,
      label: model.name,
      resolutions: parameters.allowedSizes ?? [],
      defaultResolution: parameters.defaultSize,
      requiresAsync: Boolean(parameters.requiresAsync),
      isDefault: Boolean(defaultModelRef && model.modelRef === defaultModelRef),
      maxRefImages: parameters.allowGenerateReferences ? parameters.maxReferenceImages : 0,
      supportsEdit: parameters.supportedOperations.includes('edit'),
    };
  });
}
