/**
 * @file CanvasMediaControls.jsx
 * @structure-index
 * CanvasMediaControls：媒体控件编排及画布视频专用展示适配 L18
 * 2026-09-28：复用创作模型、图片参数、视频参考/参数和配音调整；保留视频音效，隐藏配音高级功能。
 * 2026-09-30：画布视频独立注入模式图标、中文比例与时长单位，不改变共享菜单默认行为。
 * 2026-12-02 W5 画布视频控件沿用现有布局与声明的路由能力。
 * 2026-12-18 已选配音型号失效时提示手选，当前选择就绪后启用参数控件。
 */
import { ModelSelector } from '../creation/CreationModelSelector';
import { ParamsSelector } from '../creation/CreationImageParamsSelector';
import { RefModeSelector } from '../creation/CreationRefModeSelector';
import { VideoParamsSelector } from '../creation/CreationVideoParamsSelector';
import { DubbingAdjust } from '../creation/CreationDubbingAdjust';
import { CANVAS_VIDEO_MODE_ICONS } from './CanvasVideoModeIconConfig';
import { formatCanvasVideoDuration } from './CanvasVideoModels';

export default function CanvasMediaControls({ nodeType, controls: c, showDubbingAdjust = true }) {
  const disabled = c.loading || !c.model;
  const chooseModelHint = nodeType === 'audio' ? '请选择配音模型' : nodeType === 'video' ? '请选择视频模型' : '请选择图片模型';
  const modelLabel = c.model || (c.loading ? '加载中' : c.error ? '模型加载失败'
    : c.options.length ? chooseModelHint : '暂无可用模型');
  const options = {
    ratioOptions: c.creationParams?.ratios ?? [],
    resolutionOptions: c.creationParams?.resolutions ?? [],
    resolutionRatios: c.creationParams?.resolutionRatios ?? {},
    disabled,
  };
  return <div className="canvas-creation-panel__media-controls">
    <ModelSelector value={modelLabel} options={c.options} onChange={c.onModelChange} disabled={c.loading || !c.options.length} />
    {nodeType === 'image' && <ParamsSelector {...options}
      ratio={c.ratio} resolution={c.resolution} count={c.count}
      countOptions={c.creationParams?.counts ?? []}
      showRatio={Boolean(options.ratioOptions.length)} showResolution={Boolean(options.resolutionOptions.length)}
      showCount={Boolean(c.creationParams?.counts.length)}
      onRatioChange={c.setRatio} onResolutionChange={c.setResolution} onCountChange={c.setCount} />}
    {nodeType === 'video' && <>
      <RefModeSelector value={c.refMode} options={c.creationParams?.refModes ?? []}
        iconMap={CANVAS_VIDEO_MODE_ICONS} menuWidth="max-content"
        onChange={(value) => { c.setRefMode(value); c.onGenerationModeChange?.(value); }} disabled={disabled} />
      <VideoParamsSelector {...options}
        ratio={c.videoRatio} resolution={c.videoResolution} duration={c.videoDuration}
        ratioLabel={options.ratioOptions.find((option) => option.value === c.videoRatio)?.label ?? c.videoRatio}
        formatDuration={formatCanvasVideoDuration}
        durationOptions={c.creationParams?.durations ?? []}
        onRatioChange={c.setVideoRatio} onResolutionChange={c.setVideoResolution} onDurationChange={c.setVideoDuration}
        soundEnabled={c.soundEnabled} onSoundChange={c.videoSpec?.generateAudio ? c.setSoundEnabled : undefined} />
    </>}
    {nodeType === 'audio' && showDubbingAdjust && <DubbingAdjust
      speed={c.dubbingSpeed} pitch={c.dubbingPitch} volume={c.dubbingVolume}
      onSpeedChange={c.setDubbingSpeed} onPitchChange={c.setDubbingPitch} onVolumeChange={c.setDubbingVolume}
      showAdvanced={false} disabled={disabled} />}
  </div>;
}
