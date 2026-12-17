import { getSubjectImagePromptAssetId, readSubjectImagePrompt } from './SubjectImagePrompt';

/** 库导入只持有文件身份，文件详情没有可靠的创作输入。编辑结果仍可展示自己的提示词。 */
export default function useSubjectImagePrompt(image, open) {
  if (!open || !image) return '';
  if (image.detailSource !== 'edited' && (image.detailSource === 'asset-library' || getSubjectImagePromptAssetId(image))) return '';
  return readSubjectImagePrompt(image);
}
