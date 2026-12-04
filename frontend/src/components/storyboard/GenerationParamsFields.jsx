/**
 * @file GenerationParamsFields.jsx
 * @structure-index
 *
 * ─── 组件职责 ───────────────────────────────────────────────────────
 *   GenerationModelField L17，GenerationReferenceModeField L41，GenerationOptionFields L64
 *
 * 2026-10-30 按显式模型标识接入 Vega 图标，保留名称选择回调。
 * ─── 依赖边界 ───────────────────────────────────────────────────────
 *   只接收展示值、选项和变更回调，不调用模型 API、不读取页面状态
 *   2026-10-30  模型菜单按实际行高限制为最多 7.5 项，超出后内部滚动
 *   2026-12-04  模型选择回调按实际引用区分同名选项。
 */
import PanelSelect from './PanelSelect';
import { ModelIcon, ReferenceModeIcon } from '../ui';

export function GenerationModelField({ label = '选择模型', value, modelId, options, disabled = false, onChange, onModelRefChange }) {
  const modelOptions = (options || []).map((opt) => {
    const optLabel = typeof opt === 'object' ? opt.label : opt;
    const optionId = typeof opt === 'object' ? opt.value : undefined;
    return { label: optLabel, value: optionId, icon: <ModelIcon name={optLabel} modelId={optionId} /> };
  });
  return (
    <PanelSelect
      label={label}
      value={onModelRefChange ? modelId : value}
      displayValue={onModelRefChange ? value : undefined}
      options={modelOptions}
      menuMaxHeight={36 * 7.5 + 4 + 2} // 7.5 项 + 顶部内距 + 上下边框
      disabled={disabled}
      onChange={onModelRefChange ?? onChange}
      startIcon={(
        <span style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', width: 16, height: 16, flexShrink: 0, opacity: 0.8 }}>
          <ModelIcon name={value} modelId={modelId} />
        </span>
      )}
    />
  );
}

export function GenerationReferenceModeField({ value, options, disabled = false, onChange }) {
  const referenceModeOptions = (options || []).map((option) => {
    const label = typeof option === 'object' ? option.label : option;
    const mode = typeof option === 'object' ? option.value : label;
    return { label, value: mode, icon: <ReferenceModeIcon mode={mode} /> };
  });

  return (
    <PanelSelect
      label="参考模式"
      value={value}
      options={referenceModeOptions}
      disabled={disabled}
      onChange={onChange}
      startIcon={(
        <span style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', width: 16, height: 16, flexShrink: 0, color: '#FFFFFF', opacity: 0.8 }}>
          <ReferenceModeIcon mode={value} />
        </span>
      )}
    />
  );
}

export function GenerationOptionFields({ duration, durationOptions, resolution, resolutionOptions, onDurationChange, onResolutionChange, showDuration = false }) {
  return (
    <>
      {showDuration && <PanelSelect label="时长" value={duration} options={durationOptions} onChange={onDurationChange} />}
      <PanelSelect label="分辨率" value={resolution} options={resolutionOptions} onChange={onResolutionChange} />
    </>
  );
}
