import ImageCropModal from '../ImageCropModal';
import ImageFlipModal from './ImageFlipModal';
import MultiAngleModal from './MultiAngleModal';
import InpaintModal from './InpaintModal';
import UpscaleModal from './UpscaleModal';
import OutpaintModal from './OutpaintModal';
import { imageEditToolScene } from './ImageSceneActions.js';
import { sceneSourceLabel } from '../../utils/ProviderModelMessages.js';

export default function LocalImageEditor({ mode, card, onClose, onSave, onComplete = onClose, imageEditScenes }) {
  if (mode === '裁剪' || mode === '翻转') {
    const Editor = mode === '裁剪' ? ImageCropModal : ImageFlipModal;
    return <Editor imageUrl={card.imageUrl} sourceAsset={card} onSave={onSave} onComplete={onComplete} onClose={onClose} />;
  }
  if (mode === '多机位') return <MultiAngleModal card={card} onSave={onSave} onClose={onClose} onComplete={onComplete} />;
  const scene = imageEditToolScene(imageEditScenes, mode);
  const sceneSource = sceneSourceLabel(scene);
  if (mode === '局部重绘' || mode === '消除笔') return <InpaintModal card={card} mode={mode === '消除笔' ? 'eraser' : 'inpaint'} onClose={onClose} onSave={onSave} onComplete={onComplete} sceneSource={sceneSource} />;
  if (mode === '智能超清') return <UpscaleModal card={card} onSave={onSave} onComplete={onComplete} onClose={onClose}
    supportedSizes={scene?.available === false ? [] : scene?.supportedSizes} sceneSource={sceneSource} />;
  if (mode === '扩图') return <OutpaintModal card={card} onClose={onClose} onSave={onSave} onComplete={onComplete} sceneSource={sceneSource} />;
  return null;
}
