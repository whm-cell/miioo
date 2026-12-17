import { getProviderModelMessage, resolvePublicErrorMessage } from './ProviderModelMessages.js';

// 子项只读自己的失败说明。任务级说明可补齐缺失原因，冲突与待确认状态不能复用旧说明。
export function getDramaTaskError(task, fallback, item) {
  const state = item?.status ?? task.state;
  if (state === 'conflicted') return getProviderModelMessage('REVISION_CONFLICT', fallback);
  if (state !== 'failed') return null;
  const itemMessage = item?.errorMessage?.trim();
  if (itemMessage && itemMessage !== item.errorCode) return itemMessage;
  // 批量任务的顶层原因为首个失败项的快照，不能借给其他失败项。
  const first = item && Array.isArray(task.output) && task.output.find(result => result.status === 'failed');
  const belongsToOther = Boolean(first && first !== item);
  const taskMessage = task.state === 'failed' && !belongsToOther ? task.errorMessage?.trim() : null;
  return resolvePublicErrorMessage({
    code: item?.errorCode ?? (belongsToOther ? null : task.errorCode),
    message: taskMessage !== task.errorCode ? taskMessage : null,
    fallback,
  });
}
