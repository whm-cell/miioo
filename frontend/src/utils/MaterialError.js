import { resolvePublicErrorMessage } from './ProviderModelMessages.js';

export function getMaterialFailureMessage(material) {
  const state = material.state ?? material.status;
  if (state !== 'failed' && state !== 'rejected') return null;
  const fallback = state === 'rejected' ? '素材审核未通过，请更换清晰合规素材' : '素材处理失败，请重新上传';
  return resolvePublicErrorMessage({ code: material.errorCode, message: material.errorMessage, fallback });
}
