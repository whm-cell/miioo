import { showGlobalToast } from '../../stores/toastStore.js';
import { EDIT_MODE_LABELS } from '../../utils/MediaEditPolicy.js';
import { getProviderModelMessage, IMAGE_EDIT_SCENES, isUnsupportedScene } from '../../utils/ProviderModelMessages.js';

export const OPEN_ONELINK_CONFIG_EVENT = 'mio:open-onelink-config';

const sceneByLabel = new Map(Object.entries(IMAGE_EDIT_SCENES).map(([mode, scene]) => [EDIT_MODE_LABELS[mode], scene]));

export function imageEditToolScene(scenes, label) {
  return scenes?.[sceneByLabel.get(label)];
}

export function openOneLinkConfig() {
  window.dispatchEvent(new Event(OPEN_ONELINK_CONFIG_EVENT));
}

export function showUnsupportedScene() {
  showGlobalToast(getProviderModelMessage('SCENE_CUSTOM_PROVIDER_UNSUPPORTED'), 'warning', {
    action: {
      label: '切换 OneLinkAI',
      inline: true,
      onClick: openOneLinkConfig,
    },
  });
}

export function keepImageEditToolVisible(scene) {
  return scene?.available !== false || isUnsupportedScene(scene.reason);
}

export function openImageEditTool(scene, open) {
  if (isUnsupportedScene(scene?.reason)) showUnsupportedScene();
  else open?.();
}
