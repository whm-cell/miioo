import { useMemo } from 'react';
import { showGlobalToast } from '../stores/toastStore';
import { useAssetAsyncScope } from './useAssetAsyncScope';
import { creationConversationTransport } from '../api/CreationConversationHttp';
import { createAssetConversationEditAction } from '../components/assets/AssetConversationEditAction';
import { publishAssetChange } from '../utils/assetManagementEvents';

export default function useHistoryMediaEdits({ enabled, item, resourceType, ownerId }) {
  const { id, asset_id, media_type } = item;
  const capture = useAssetAsyncScope(JSON.stringify([ownerId, resourceType, id, asset_id]));
  // 忙时可以关闭详情。重新打开同一张卡片仍共用上传和请求，避免蒙版直传期间重复发单。
  const edits = useMemo(() => {
    const action = createAssetConversationEditAction({
      ownerId, transport: creationConversationTransport, capture,
      onResume: message => showGlobalToast(message, 'info'),
      onChange: sessionId => publishAssetChange('history', { action: 'edit', sessionId }),
    });
    const submit = options => action({ id, asset_id, media_type }, resourceType, options);
    return { image: { workbench: true, submitEdit: ({ options }) => submit(options) },
      video: { workbench: true, submit }, audio: submit };
  }, [id, asset_id, media_type, resourceType, ownerId, capture]);
  return enabled ? edits : {};
}
