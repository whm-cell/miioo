// 资产编辑的受理回执只含一个编辑结果。Mio 生成轮次的 input、index 和任务状态由另一份契约约束。
const cardStatus = new Map([
  ['queued', 'loading'], ['pending', 'loading'], ['running', 'loading'], ['unknown', 'loading'],
  ['succeeded', 'done'], ['done', 'done'], ['failed', 'error'], ['error', 'error'],
]);
const isId = value => typeof value === 'string' && value.trim().length > 0;
const isRevision = value => Number.isSafeInteger(value) && value >= 0;

// 身份先于内容校验，避免错配的查回响应改写原任务，也允许保留已确认但内容损坏的请求。
export function assertAssetEditIdentity(receipt, requestId, taskId) {
  if (!isId(requestId) || receipt?.requestId !== requestId
    || [receipt.client_request_id, receipt.turn?.requestId, receipt.turn?.client_request_id]
      .some(value => value !== undefined && value !== requestId)
    || (receipt.taskId != null && !isId(receipt.taskId))
    || (taskId && taskId !== receipt.taskId)) {
    throw new Error('资产编辑回执与原请求或任务不匹配');
  }
}

export function readAssetEditCard({ session, turn }, mediaType, mode) {
  if (!isId(session?.id) || typeof session.title !== 'string' || !isRevision(session.revision)
    || typeof session.lastAcceptedAt !== 'string' || !Number.isFinite(Date.parse(session.lastAcceptedAt))
    || !isId(turn?.id) || turn.sessionId !== session.id || !isRevision(turn.revision)
    || !Number.isSafeInteger(turn.sequence) || turn.sequence < 1
    || turn.edit_type !== mediaType + '_edit' || turn.edit_mode !== mode) {
    throw new Error('资产编辑回执缺少对应的会话和编辑轮次');
  }
  const card = Array.isArray(turn.cards) && turn.cards.length === 1 && turn.cards[0];
  const outputType = mode === 'frame_extract' ? 'image' : mediaType;
  const status = cardStatus.get(turn.state);
  if (!isId(card?.id) || card.type !== outputType || !status || card.status !== status) {
    throw new Error('资产编辑结果类型或状态异常');
  }
  return card;
}
