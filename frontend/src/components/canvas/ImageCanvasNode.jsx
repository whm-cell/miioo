import { placeholderImageLabel } from '../../utils/MediaInputFormats.js';
import ImageFormatPlaceholder from '../ImageFormatPlaceholder';
import AsyncImagePreview from '../AsyncImagePreview';
import CanvasNodeShell from './CanvasNodeShell';
import { getCanvasImagePreview, getCanvasOriginalImage } from './CanvasMediaSources';
import FileUploadButton from '../ui/FileUploadButton';
import { downloadUrlWithFeedback } from '../../utils/downloadFeedback';

export default function ImageCanvasNode({ id, data, selected }) {
  const asset = data?.asset;
  const placeholder = placeholderImageLabel(asset);
  const handleToolbarAction = (action, imageEditScenes) => {
    if (!asset?.url) return;
    if (action === 'download') {
      void downloadUrlWithFeedback(asset.originalUrl || asset.original_url || asset.download_url || asset.downloadUrl || asset.url, asset.name || `${data?.label || '图片'}.png`);
      return;
    }
    data?.onImageEdit?.(id, action, imageEditScenes);
  };
  return <CanvasNodeShell nodeType="image" title={data?.label || '图片'} selected={selected} data={{ ...data, nodeId: id, onToolbarAction: handleToolbarAction, onPreview: data?.onPreview }} onPromptChange={data?.onPromptChange} onAddReference={data?.onAddReference} onGenerate={data?.onGenerate}>
    {placeholder && !asset?.thumbnailUrl ? <ImageFormatPlaceholder label={placeholder} />
      : asset?.url ? <AsyncImagePreview plain imageClassName="canvas-node__media" src={getCanvasImagePreview(asset)} fallbackSrc={placeholder ? undefined : getCanvasOriginalImage(asset)} imageStyle={{ objectFit: 'contain' }} alt={asset.name || '画布图片'} /> : <div className="canvas-node__empty-state"><FileUploadButton className="nodrag nopan" onClick={() => data?.onSelectAsset?.(id, 'image')}>从资产库选择</FileUploadButton></div>}
  </CanvasNodeShell>;
}
