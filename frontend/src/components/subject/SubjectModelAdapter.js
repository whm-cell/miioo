/**
 * @file SubjectModelAdapter.js
 * @structure-index
 *
 * ─── 纯数据转换 ─────────────────────────────────────────────────────
 *   normalizeSubjectImageModels  将图片模型接口响应转换为主体编辑面板模型结构
 *
 * ─── 依赖边界 ───────────────────────────────────────────────────────
 *   只接收接口数据并返回新数组；不引用 React、页面、API、Store 或 Toast。

 * 2026-10-23：模型目录仅采用服务器可用项，失败/空目录暂停提交并保留草稿。
 * 当前定义定位：normalizeSubjectImageModels L15。
 */

export function normalizeSubjectImageModels(items) {
  return items.filter(model => model.image?.runnable && model.image.parameters).map(model => {
    const parameters = model.image.parameters;
    return {
      value: model.modelRef,
      label: model.name,
      resolutions: parameters.allowedSizes,
      defaultResolution: parameters.defaultSize,
      isDefault: model.image.effectiveDefault,
      maxRefImages: parameters.allowGenerateReferences ? parameters.maxReferenceImages : 0,
      supportsEdit: parameters.supportedOperations.includes('edit'),
    };
  });
}
