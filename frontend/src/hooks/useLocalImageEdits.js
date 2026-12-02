import { useEffect } from 'react';
import { localImagesFor, loadLocalImages, removeLocalImage, saveLocalImage, savePendingImage, useLocalImageEditStore } from '../stores/LocalImageEdits';
import { showGlobalToast } from '../stores/toastStore';
import { useCreationStore } from '../stores/creationStore';
import { accountImageEditScope, imageEditBusinessScope } from '../utils/CreationEditScope';

export default function useLocalImageEdits(inputScope, enabled = true) {
  const ownerId = useCreationStore((state) => state.ownerId);
  const scope = accountImageEditScope(inputScope, ownerId);
  const images = useLocalImageEditStore((state) => localImagesFor(state, scope));
  useEffect(() => {
    if (!enabled) return;
    loadLocalImages(scope, { retryPaused: true }).catch(() => showGlobalToast('本地编辑图片读取失败，请重试', 'error'));
  }, [enabled, scope]);
  return {
    scope,
    images,
    save: Object.assign((image) => saveLocalImage(scope, image), { scope, destinationScope: imageEditBusinessScope(scope), pending: (pending) => savePendingImage(scope, pending) }),
    remove: (id) => removeLocalImage(scope, id).catch(() => showGlobalToast('本地图片删除失败，请重试', 'error')),
  };
}
