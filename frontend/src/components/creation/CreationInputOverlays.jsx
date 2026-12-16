/**
 * @file CreationInputOverlays.jsx
 * @description 创作输入区的弹窗组合接线层。
 *
 * ─── 结构索引 ───────────────────────────────────────────
 *   CreationInputOverlays L18 接入素材、首尾帧和音色选择。
 *
 * 组件只负责把资产选择和配音两个弹窗接入显式 props；资产转换、音色状态和生成参数
 * 仍由 InputCard 持有，弹窗本体的接口和业务行为不在此处重新实现。
 * 2026-10-30 移除创作输入区独立真人素材弹窗接线。
 * 2026-12-16 透传当前输入格式。
 * 2026-12-12 透传当前音色、TTS 归属及删除回执。
 */

import CreationAssetPickerModal from './CreationAssetPickerModal';
import DubbingVoiceModal from './CreationDubbingVoiceModal';

export default function CreationInputOverlays({
  assetPickerOpen,
  onAssetPickerClose,
  onFrameAssetTargetClear,
  frameAssetTarget,
  onAssetConfirm,
  assetPickerAccept,
  assetPickerPreSelectedIds = [],
  assetPickerPreSelectedUrls = [],
  voiceModalOpen,
  onVoiceModalClose,
  onVoiceConfirm,
  showToast,
  model = '',
  certifiedImages,
  certifiedVideos,
  allowedInputFormats,
  assetFilter,
  currentVoice,
  voiceModelRef,
  voiceProviderId,
  onVoiceDeleted,
  cloneJobs,
  onRecoverClone,
}) {
  return (
    <>
      <CreationAssetPickerModal
        open={assetPickerOpen}
        onClose={onAssetPickerClose}
        onFrameAssetTargetClear={onFrameAssetTargetClear}
        frameAssetTarget={frameAssetTarget}
        onConfirm={onAssetConfirm}
        accept={assetPickerAccept}
        preSelectedIds={assetPickerPreSelectedIds}
        preSelectedUrls={assetPickerPreSelectedUrls}
        model={model}
        certifiedImages={certifiedImages}
        certifiedVideos={certifiedVideos}
        allowedInputFormats={allowedInputFormats} assetFilter={assetFilter}
      />
      <DubbingVoiceModal
        open={voiceModalOpen}
        onClose={onVoiceModalClose}
        onConfirm={onVoiceConfirm}
        showToast={showToast}
        currentVoice={currentVoice}
        modelRef={voiceModelRef}
        providerId={voiceProviderId}
        onDeleted={onVoiceDeleted}
        cloneJobs={cloneJobs}
        onRecoverClone={onRecoverClone}
      />
    </>
  );
}
