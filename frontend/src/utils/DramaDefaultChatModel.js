import { hasChatContextWindow } from '../api/config.js';

export function dramaDefaultChatModelError(model, defaultEntry, { requireContextWindow = true } = {}) {
  const missingContext = model ? !hasChatContextWindow(model)
    : defaultEntry?.unavailableReason === 'MODEL_CONTEXT_WINDOW_REQUIRED';
  if (requireContextWindow && missingContext) {
    const modelLabel = model ? `（${model.name || model.modelRef}）` : '';
    return `当前默认对话模型${modelLabel}缺少上下文窗口配置，无法用于漫剧结构化解析，请先联系管理员补全或更换默认对话模型`;
  }
  if (!model) {
    if (defaultEntry?.source === 'user') {
      return '个人默认对话模型已失效，请前往「配置 API Key」更换模型或选择「恢复跟随系统」';
    }
    if (defaultEntry?.source === 'platform') {
      return '平台默认对话模型当前不可用，请检查「配置 API Key」中的接入配置或联系管理员';
    }
    return '请先在模型配置中设置默认对话模型';
  }
  return '';
}
