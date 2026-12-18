/**
 * @file CreationInputOverlays.jsx
 * @description 创作输入区的弹窗组合接线层。
 *
 * ─── 结构索引 ───────────────────────────────────────────
 *   CreationInputOverlays  L18–L58
 *     ├ 资产选择弹窗                                      L37–L46
 *     └ 配音选择弹窗                                      L47–L55
 *
 * 组件只负责把资产选择和配音两个弹窗接入显式 props；资产转换、音色状态和生成参数
 * 仍由 InputCard 持有，弹窗本体的接口和业务行为不在此处重新实现。
 * 2026-12-18 透传当前配音型号、服务商和音色。
 */

import CreationAssetPickerModal from './CreationAssetPickerModal';
import DubbingVoiceModal from './CreationDubbingVoiceModal';

export default function CreationInputOverlays({
  assetPickerOpen,
  onAssetPickerClose,
  onFrameAssetTargetClear,
  onAssetConfirm,
  assetPickerAccept,
  assetPickerPreSelectedIds = [],
  assetPickerPreSelectedUrls = [],
  voiceModalOpen,
  currentVoice,
  voiceModelRef,
  voiceProviderId,
  onVoiceModalClose,
  onVoiceConfirm,
  showToast,
  model = '',
}) {
  return (
    <>
      <CreationAssetPickerModal
        open={assetPickerOpen}
        onClose={onAssetPickerClose}
        onFrameAssetTargetClear={onFrameAssetTargetClear}
        onConfirm={onAssetConfirm}
        accept={assetPickerAccept}
        preSelectedIds={assetPickerPreSelectedIds}
        preSelectedUrls={assetPickerPreSelectedUrls}
        model={model}
      />
      <DubbingVoiceModal
        open={voiceModalOpen}
        currentVoice={currentVoice}
        modelRef={voiceModelRef}
        providerId={voiceProviderId}
        onClose={onVoiceModalClose}
        onConfirm={onVoiceConfirm}
        showToast={showToast}
      />
    </>
  );
}
