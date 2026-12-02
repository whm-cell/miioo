/** 汇合原创作工具栏的选择器。能力值由创作输入区提供。 */
import CreationDubbingAdvancedToolbar from './CreationDubbingAdvancedToolbar';
import { CreationImageParameters, CreationVideoParameters } from './CreationParameterOptions';

export default function CreationParamsControls({
  genType, model, modelOptions, disabled = false, onGenTypeChange, onModelChange, onBeforeModelOpen,
  imageParams, videoParams, subjectControl, dubbingParams,
  onDubbingDocumentSelect, GenTypeSelector, ModelSelector, DubbingAdjust, ParamsSelector, RefModeSelector, VideoParamsSelector,
}) {
  const showsDubbing = genType === 'dubbing' && dubbingParams;
  return (
    <div style={{ display: 'flex', alignItems: 'flex-start', gap: '8px', padding: 0, flexWrap: 'wrap', flex: 1, marginRight: '8px' }}>
      {showsDubbing && dubbingParams.paramsExpanded && (
        <div style={{ flexBasis: '100%', minWidth: 0, paddingBottom: '4px' }}>
          <CreationDubbingAdvancedToolbar
            section="actions" onDocumentSelect={onDubbingDocumentSelect}
            hasTextSelection={dubbingParams.hasTextSelection} onEmotionClick={dubbingParams.onEmotionClick}
            onPauseClick={dubbingParams.onPauseClick} onInterjectionClick={dubbingParams.onInterjectionClick}
            showEmotion={dubbingParams.showEmotion} showPause={dubbingParams.showPause}
            showInterjections={dubbingParams.showInterjections} disabled={disabled}
          />
        </div>
      )}
      <GenTypeSelector value={genType} onChange={onGenTypeChange} disabled={disabled} />
      <ModelSelector value={model} onChange={onModelChange} options={modelOptions} menuMaxHeight={32 * 7.5}
        disabled={disabled} onBeforeOpen={onBeforeModelOpen} />
      {genType === 'image' && imageParams && <CreationImageParameters {...imageParams} Selector={ParamsSelector} disabled={disabled} />}
      {genType === 'video' && videoParams && <CreationVideoParameters {...videoParams}
        RefModeSelector={RefModeSelector} VideoParamsSelector={VideoParamsSelector} disabled={disabled} />}
      {genType === 'video' && subjectControl}
      {showsDubbing && <DubbingAdjust {...dubbingParams} disabled={disabled} />}
    </div>
  );
}
