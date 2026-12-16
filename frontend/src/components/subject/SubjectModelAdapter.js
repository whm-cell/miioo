/**
 * @file SubjectModelAdapter.js
 * @structure-index
 *
 * ─── 纯数据转换 ─────────────────────────────────────────────────────
 *   normalizeSubjectImageModels  将目录模型及权威默认引用转换为生图选项  L18–L35
 *
 * ─── 依赖边界 ───────────────────────────────────────────────────────
 *   只接收接口数据并返回新数组。
 *
 * ─── 更新记录 ───────────────────────────────────────────────────────
 *   2026-10-23  仅采用服务器可用模型，目录为空时暂停提交并保留草稿。
 *   2026-12-04  使用当前有效默认引用，未提供固定尺寸时保留模型默认行为。
 *   2026-12-08  从目录元数据读取编辑能力和各操作的异步要求。
 *   2026-12-16  透传参考图输入格式。
 */

export function normalizeSubjectImageModels(items, defaultModelRef = null) {
  return items.filter(model => model.image?.runnable && model.image.parameters).map(model => {
    const parameters = model.image.parameters;
    const metadata = model.image.adaptation?.metadata?.image;
    return {
      value: model.modelRef,
      label: model.name,
      resolutions: parameters.allowedSizes ?? [],
      defaultResolution: parameters.defaultSize,
      requiresAsync: metadata?.async?.operations.includes('generate') ?? false,
      requiresEditAsync: metadata?.async?.operations.includes('edit') ?? false,
      isDefault: Boolean(defaultModelRef && model.modelRef === defaultModelRef),
      maxRefImages: parameters.maxReferenceImages ?? 0,
      ...(parameters.allowedInputImageTypes && { allowedInputImageTypes: parameters.allowedInputImageTypes }),
      supportsEdit: metadata?.modes?.includes('edit') ?? false,
    };
  });
}
