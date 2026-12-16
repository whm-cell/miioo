/**
 * @file RefImageField.jsx
 * @structure-index
 *   RefImageField 参考图列表与上传、选材入口 L18–L51
 *   更新记录
 *   2026-12-03  保留参考图上传和选材界面。主体面板负责按当前 revision 串行更新完整资产集合。
 *   2026-12-15  参考槽分别传入缩略图与悬浮预览原图。
 * 2026-12-16 按模型选择与校验图片，传入原件格式。
 */
import { useRef, useState } from 'react';
import { buildAcceptFromMimes, placeholderImageLabel, referenceFormatIssue } from '../../utils/MediaInputFormats.js';
import { mediaFile } from '../../api/WorkbenchUpload.js';
import { showGlobalToast } from '../../stores/toastStore';
import AssetPickerModal from '../AssetPickerModal';
import RefImageItem from './RefImageItem';
import RefImageUploadCard from './RefImageUploadCard';

export default function RefImageField({ allowedInputFormats, maxImages, projectId, refImageIds = [], onRefImagesChange, busy }) {
  const input = useRef(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const canAdd = !busy && refImageIds.length < maxImages;

  return <div className="flex flex-col gap-[8px]">
    <span className="text-font-size-14 text-text-secondary">参考图</span>
    <div className="flex flex-wrap gap-[8px]">
      {refImageIds.map(reference => (
        <RefImageItem key={reference.assetId} url={reference.url} thumbnailUrl={reference.thumbnailUrl}
          placeholder={placeholderImageLabel(reference)} formatIssue={referenceFormatIssue(reference, allowedInputFormats)}
          onRemove={() => { if (!busy) void onRefImagesChange({ remove: reference.assetId }); }} />
      ))}
      {canAdd && <RefImageUploadCard onLocalUpload={() => input.current?.click()} onAssetPick={() => setPickerOpen(true)} />}
    </div>
    <input ref={input} type="file" accept={buildAcceptFromMimes(allowedInputFormats, 'image/*')} hidden onChange={event => {
      const file = event.target.files?.[0];
      event.target.value = '';
      if (!file || !canAdd) return;
      try {
        const input = mediaFile(file);
        const issue = referenceFormatIssue(input, allowedInputFormats);
        if (issue || !input.type.startsWith('image/')) return showGlobalToast(issue || '请选择图片文件', 'warning');
        void onRefImagesChange({ file: input });
      } catch (error) {
        showGlobalToast(error.message, 'warning');
      }
    }} />
    <AssetPickerModal allowedInputFormats={allowedInputFormats} open={pickerOpen} projectId={projectId} accept="image" selectionMode="single"
      excludedAssetIds={refImageIds.map(item => item.assetId)}
      onClose={() => setPickerOpen(false)}
      onConfirm={items => onRefImagesChange({ add: items[0].assetId })} />
  </div>;
}
