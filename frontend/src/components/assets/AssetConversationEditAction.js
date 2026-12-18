import { createMediaEditAction } from '../creation/CreationMediaEditAction.js';

// 两种列表的 item.id 都不是素材编号，必须把列表身份与实际资产同时提交。
export function createAssetConversationEditAction({ ownerId, transport, capture, onChange, onResume, storage, wait }) {
  const edit = createMediaEditAction({ ownerId, transport, onChange, onResume, storage, wait });
  return (item, resourceType, options) => {
    if (!item.id || !['generation_history', 'library_item'].includes(resourceType)) {
      return Promise.reject(new Error('缺少可编辑的资产来源身份'));
    }
    const source = resourceType === 'generation_history'
      ? { type: resourceType, historyId: item.id, assetId: item.asset_id }
      : { type: resourceType, itemId: item.id, assetId: item.asset_id };
    const ticket = capture();
    const request = edit({ source, mediaType: item.media_type, options, isCurrent: ticket.isCurrent });
    request.then(ticket.release, ticket.release);
    return request;
  };
}
