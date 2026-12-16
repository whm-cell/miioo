/**
 * @file ReferenceMediaEditor.jsx
 * @structure-index
 *
 * ─── 组件职责 ───────────────────────────────────────────────
 *   全能参考编辑       管理主体、图片、视频和音频参考素材槽位
 *   首尾帧编辑         管理首帧、尾帧和当前/下一分镜快捷入口
 *   事件适配           将本地上传、资产选择和素材删除转换为显式回调
 *
 * ─── 依赖边界 ───────────────────────────────────────────────
 *   通过 props 接收素材状态、模型能力和业务回调；直接引入 StoryboardUploadSlots；
 *   不直接调用上传 API，不读取 GenerateVideoPanel 或 StoryboardPage 的闭包变量。
 *   仅把上传、资产选择、删除和插入提示转换为显式回调。
 *
 * ─── 更新记录 ───────────────────────────────────────────────
 *   2026-08-17  素材库选择保留 Seedance 真人/虚拟认证字段，并向选择器传递当前模型以显示认证素材库
 *   2026-08-28  图片主体、参考图、视频和音频入口统一接收上传前能力校验，避免静默截断
 *   2026-08-11  恢复首尾帧模式的尾帧上传入口
 *   2026-07-16  上传槽位改为业务域内直接引入，移除页面级组件转发边界；保留素材状态与回调契约
 *   2026-08-10  首帧新增“使用上一个分镜视频尾帧”快捷入口，抽帧和上传由面板业务回调负责
 *   2026-08-10  首帧新增当前分镜图片选择弹窗，图片候选由视频面板显式注入
 *   2026-12-12  资产库参考音频保留素材身份、真实格式和时长。
 *   2026-12-15  选库保留原件身份及图片、视频各自的预览地址。
 * 当前定义定位：ReferenceMediaEditor L34；上传分流 L71；追加音频 L106；参考音频槽位 L209；音频资产确认 L220。
 * 2026-12-16 参考图片、视频、音频和首尾帧按模式选材。
 */
import { useCallback, useState } from 'react';
import { buildAcceptFromMimes } from '../../utils/MediaInputFormats.js';
import { storyboardAssetMedia } from './StoryboardMediaSources.js';
import { toSeedanceReference } from '../assets/SeedanceMaterialView';
import { FrameUploadSlot, PanelUploadSlot } from './StoryboardUploadSlots';
import CurrentShotImagePickerPopover from './CurrentShotImagePickerPopover';

export default function ReferenceMediaEditor({
  referenceMode, inputFormats = {},
  projectId,
  model = '',
  shot,
  nextShot,
  previousFrameShortcut = null,
  currentShotImages = [],
  showRefSubjects,
  showRefImages,
  showRefVideo,
  showRefAudio,
  maxRefVideos,
  maxRefAudios,
  imageCountLabel,
  videoCountLabel,
  audioCountLabel,
  canAddImage,
  refSubjects = [],
  refImages = [],
  refVideos = [],
  refAudios = [],
  refFirstFrame = null,
  refLastFrame = null,
  onRefSubjectsChange,
  onRefImagesChange,
  onRefVideosChange,
  onRefAudiosChange,
  onRefFirstFrameChange,
  onRefLastFrameChange,
  onUsePreviousFrameShortcut,
  onReferenceMediaUpload,
  onValidateReferenceAdd,
  buildRefFromAsset,
  onInsertReference,
}) {
  const [currentShotImagePickerOpen, setCurrentShotImagePickerOpen] = useState(false);
  const uploadBlobMedia = useCallback(async (media, type, onUploaded) => {
    if (!media?.id?.startsWith('blob:')) {
      onUploaded(media);
      return;
    }

    try {
      const response = await fetch(media.url);
      const blob = await response.blob();
      const file = new File([blob], media.name, { type: media.type });
      const uploaded = await onReferenceMediaUpload?.(file, type);
      if (uploaded) onUploaded(uploaded);
    } catch {
      // 上传失败提示由 GenerateVideoPanel 的业务回调统一处理。
    }
  }, [onReferenceMediaUpload]);

  const appendSubject = useCallback((media) => {
    uploadBlobMedia(media, 'image', (uploaded) => {
      onRefSubjectsChange?.((prev) => [...prev, uploaded]);
    });
  }, [onRefSubjectsChange, uploadBlobMedia]);

  const appendImage = useCallback((media) => {
    uploadBlobMedia(media, 'image', (uploaded) => {
      onRefImagesChange?.((prev) => [...prev, uploaded]);
    });
  }, [onRefImagesChange, uploadBlobMedia]);

  const appendVideo = useCallback((media) => {
    uploadBlobMedia(media, 'video', (uploaded) => {
      onRefVideosChange?.((prev) => [...prev, uploaded]);
    });
  }, [onRefVideosChange, uploadBlobMedia]);

  const appendAudio = useCallback((media) => {
    uploadBlobMedia(media, 'audio', (uploaded) => {
      onRefAudiosChange?.((prev) => [...prev, uploaded]);
    });
  }, [onRefAudiosChange, uploadBlobMedia]);

  return (
    <>
      {referenceMode !== 'frame' && (
        <>
          {referenceMode === 'all' && showRefSubjects && (
            <PanelUploadSlot
              projectId={projectId}
              model={model}
              label="参考主体"
              countLabel={imageCountLabel}
              accept={buildAcceptFromMimes(inputFormats.subjectImages, 'image/*')}
              allowedInputFormats={inputFormats.subjectImages}
              mediaList={refSubjects}
              canAddMore={canAddImage}
              onValidateAdd={(items) => onValidateReferenceAdd?.(items, 'image')}
              validationType="image"
              onUpload={appendSubject}
              onRemove={() => onRefSubjectsChange?.([])}
              onRemoveItem={(index) => onRefSubjectsChange?.((prev) => prev.filter((_, itemIndex) => itemIndex !== index))}
              onAssetConfirm={(selectedAssets) => {
                if (!selectedAssets?.length) return;
                const newItems = selectedAssets.map(asset => asset.materialId ? toSeedanceReference(asset)
                  : { ...buildRefFromAsset(asset), ...storyboardAssetMedia(asset) });
                onRefSubjectsChange?.((prev) => {
                  const merged = [...prev, ...newItems];
                  return merged;
                });
              }}
            />
          )}

          {showRefImages && (
            <PanelUploadSlot
              projectId={projectId}
              model={model}
              label="参考图"
              countLabel={imageCountLabel}
              accept={buildAcceptFromMimes(inputFormats.media?.image, 'image/*')}
              allowedInputFormats={inputFormats.media?.image}
              mediaList={refImages}
              canAddMore={canAddImage}
              onValidateAdd={(items) => onValidateReferenceAdd?.(items, 'image')}
              validationType="image"
              onUpload={appendImage}
              onRemove={() => onRefImagesChange?.([])}
              onRemoveItem={(index) => onRefImagesChange?.((prev) => prev.filter((_, itemIndex) => itemIndex !== index))}
              onAssetConfirm={(selectedAssets) => {
                if (!selectedAssets?.length) return;
                const newItems = selectedAssets.map((asset) => asset.materialId ? toSeedanceReference(asset) : ({
                  id: asset.id,
                  ...storyboardAssetMedia(asset),
                  name: asset.name || asset.filename || '',
                  isLiveMaterial: Boolean(asset.isLiveMaterial),
                  isAigcMaterial: Boolean(asset.isAigcMaterial),
                  isSeedanceMaterial: Boolean(asset.isSeedanceMaterial),
                  isSeedanceCertifiedMaterial: Boolean(asset.isSeedanceCertifiedMaterial),
                  groupId: asset.groupId || asset.group_id || null,
                  groupType: asset.groupType || asset.group_type || null,
                  assetRefUrl: asset.assetRefUrl || asset.asset_ref_url || null,
                }));
                onRefImagesChange?.((prev) => {
                  const merged = [...prev, ...newItems];
                  return merged;
                });
              }}
            />
          )}

          {referenceMode === 'all' && showRefVideo && (
            <PanelUploadSlot
              projectId={projectId}
              model={model}
              label="参考视频"
              countLabel={videoCountLabel}
              accept={buildAcceptFromMimes(inputFormats.media?.video, 'video/*')}
              allowedInputFormats={inputFormats.media?.video}
              mediaList={refVideos}
              canAddMore={maxRefVideos == null || refVideos.length < maxRefVideos}
              onValidateAdd={(items) => onValidateReferenceAdd?.(items, 'video')}
              validationType="video"
              onUpload={appendVideo}
              onRemove={() => onRefVideosChange?.([])}
              onRemoveItem={(index) => onRefVideosChange?.((prev) => prev.filter((_, itemIndex) => itemIndex !== index))}
              onAssetConfirm={(assets) => {
                const items = (assets || []).map(asset => asset.materialId
                  ? toSeedanceReference(asset)
                  : { id: asset.id, ...storyboardAssetMedia(asset), name: asset.name || '参考视频', type: asset.contentType || 'video' });
                onRefVideosChange?.((prev) => [...prev, ...items]);
              }}
              onInsert={(media) => onInsertReference?.(media, 'video')}
            />
          )}

          {referenceMode === 'all' && showRefAudio && (
            <PanelUploadSlot
              projectId={projectId}
              model={model}
              label="参考音频"
              countLabel={audioCountLabel}
              accept={buildAcceptFromMimes(inputFormats.media?.audio, 'audio/*')}
              allowedInputFormats={inputFormats.media?.audio}
              mediaList={refAudios}
              canAddMore={maxRefAudios == null || refAudios.length < maxRefAudios}
              onValidateAdd={(items) => onValidateReferenceAdd?.(items, 'audio')}
              validationType="audio"
              onUpload={appendAudio}
              onRemove={() => onRefAudiosChange?.([])}
              onRemoveItem={(index) => onRefAudiosChange?.((prev) => prev.filter((_, itemIndex) => itemIndex !== index))}
              onAssetConfirm={(assets) => {
                const items = (assets || []).map((asset) => ({
                  id: asset.id,
                  assetId: asset.assetId || asset.id,
                  url: asset.fileUrl || asset.url,
                  name: asset.name || '参考音频',
                  contentType: asset.contentType,
                  type: asset.contentType || asset.type || 'audio',
                  duration: asset.duration ?? asset.durationSeconds,
                }));
                onRefAudiosChange?.((prev) => [...prev, ...items].slice(0, maxRefAudios ?? 99));
              }}
              onInsert={(media) => onInsertReference?.(media, 'audio')}
            />
          )}
        </>
      )}

      {referenceMode === 'frame' && (
        <>
          <FrameUploadSlot
            allowedInputFormats={inputFormats.firstFrame}
            label="首帧图"
            media={refFirstFrame}
            onUpload={onRefFirstFrameChange}
            onRemove={() => onRefFirstFrameChange?.(null)}
            shortcutItems={[
              {
                image: shot?.storyboardImage ?? null,
                label: '从当前分镜中选取',
                tooltip: currentShotImages.length ? '从当前分镜图片中选择' : '当前分镜暂无图片',
                enabled: true,
                onSelect: () => setCurrentShotImagePickerOpen(true),
              },
              {
                image: previousFrameShortcut?.media,
                label: previousFrameShortcut?.label || '使用上一个分镜\n视频尾帧',
                tooltip: previousFrameShortcut?.tooltip || '上一个分镜尚未生成视频',
                onSelect: onUsePreviousFrameShortcut,
              },
            ]}
            projectId={projectId}
          />
          <FrameUploadSlot
            allowedInputFormats={inputFormats.lastFrame}
            label="尾帧图（可选）"
            media={refLastFrame}
            onUpload={onRefLastFrameChange}
            onRemove={() => onRefLastFrameChange?.(null)}
            shortcutLabel="使用下一分镜图"
            shortcutImage={nextShot?.storyboardImage ?? null}
            shortcutTooltip="下一分镜尚未生成分镜图"
            projectId={projectId}
          />
        </>
      )}
      <CurrentShotImagePickerPopover
        open={currentShotImagePickerOpen}
        images={currentShotImages} allowedInputFormats={inputFormats.firstFrame}
        onClose={() => setCurrentShotImagePickerOpen(false)}
        onSelect={(image) => {
          onRefFirstFrameChange?.({ ...image, media_type: 'image' });
          setCurrentShotImagePickerOpen(false);
        }}
      />
    </>
  );
}
