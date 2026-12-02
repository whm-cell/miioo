import { useId } from 'react';
import { Button, Select } from '../ui';
import CreationDubbingAdvancedToolbar from './CreationDubbingAdvancedToolbar';
import { VIDEO_MODE_LABELS } from '../../utils/WorkbenchParameters.js';

const IMAGE_LABELS = { generate: '生图', edit: '编辑', outpaint: '扩图' };
const FIELD_LABELS = { speed: '语速', volume: '音量', pitch: '音调', intensity: '强度', timbre: '音色' };
const AXES = { left: '左', top: '上', right: '右', bottom: '下' };

function ParameterSelect({ label, options, value, onChange, optional = true }) {
  if (!options?.length) return null;
  const values = options.map(option => typeof option === 'object' ? option : { value: option, label: String(option) });
  return (
    <Select value={value ?? ''} displayValue={value == null ? label : undefined}
      menuAriaLabel={label} menuPlacement="up" width="auto" triggerStyle={{ height: '32px', minWidth: '74px' }}
      options={optional ? [{ value: '', label: '自动' }, ...values] : values}
      onChange={choice => onChange(choice === '' ? undefined : choice)} />
  );
}

function NumberField({ label, range, value, step = 1, onChange }) {
  return (
    <label className="inline-flex items-center gap-[4px] text-text-secondary">
      <span>{label}</span>
      <input className="h-[32px] w-[62px] rounded-medium border border-stroke-normal bg-input-bg-normal px-[6px] text-text-primary"
        type="number" min={range?.min} max={range?.max} step={step} value={value ?? ''} placeholder={range?.default ?? ''}
        onChange={event => onChange(event.target.value === '' ? undefined : Number(event.target.value))} />
    </label>
  );
}

export function WorkbenchImageControls({ spec, values, patch, onOperation, onMask }) {
  if (!spec) return null;
  const operation = values.operation ?? 'generate';
  return <>
    <ParameterSelect label="图片操作" options={spec.operations.map(value => ({ value, label: IMAGE_LABELS[value] }))}
      value={operation} optional={false} onChange={onOperation} />
    <ParameterSelect label="比例" options={spec.allowedAspectRatios} value={values.aspect_ratio} onChange={value => patch('aspect_ratio', value)} />
    <ParameterSelect label="分辨率" options={spec.allowedSizes} value={values.size} onChange={value => patch('size', value)} />
    {spec.allowCustomDimensions && <input aria-label="自定义宽x高" placeholder="宽x高" value={values.size ?? ''}
      className="h-[32px] w-[88px] rounded-medium border border-stroke-normal bg-input-bg-normal px-[6px] text-text-primary"
      onChange={event => patch('size', event.target.value || undefined)} />}
    {spec.allowExplicitN && spec.maxN > 0 && <ParameterSelect label="张数" options={Array.from({ length: spec.maxN }, (_, index) => ({
      value: index + 1, label: `${index + 1} 张`,
    }))} value={values.n ?? 1} optional={false} onChange={value => patch('n', value)} />}
    {operation !== 'generate' && spec.allowMaskPng && <Button variant="secondary" size="small" onClick={onMask}>PNG 蒙版</Button>}
    {operation === 'outpaint' && spec.allowOutpaintGeometry && Object.entries(AXES).map(([side, label]) =>
      <NumberField key={side} label={`向${label}扩展`} range={{ min: 0 }} value={values.geometry?.[side] ?? 0}
        onChange={value => patch('geometry', { left: 0, top: 0, right: 0, bottom: 0, ...values.geometry, [side]: value ?? 0 })} />)}
    {!spec.requiresAsync && spec.async?.operations.includes(operation) && <label className="inline-flex items-center gap-[4px] text-text-secondary">
      <input type="checkbox" checked={values.async === true} onChange={event => patch('async', event.target.checked ? true : undefined)} />异步生成
    </label>}
  </>;
}

export function WorkbenchVideoControls({ modes, mode, values, patch, onMode, hasReferences }) {
  const spec = mode?.parameters;
  if (!modes.length) return null;
  const durations = hasReferences && spec?.referenceDurations?.length ? spec.referenceDurations : spec?.durations;
  return <>
    <ParameterSelect label="视频模式" options={modes.map(({ mode: value }) => ({ value, label: VIDEO_MODE_LABELS[value] }))}
      value={mode?.mode ?? values.mode} optional={false} onChange={onMode} />
    {spec && <>
      <ParameterSelect label="比例" options={spec.ratios} value={values.ratio} onChange={value => patch('ratio', value)} />
      <ParameterSelect label="分辨率" options={spec.resolutions} value={values.resolution} optional={!spec.requiresResolution}
        onChange={value => patch('resolution', value)} />
      <ParameterSelect label="时长" options={durations?.map(value => ({ value, label: `${value} 秒` }))}
        value={values.durationSeconds} onChange={value => patch('durationSeconds', value)} />
      <ParameterSelect label="声音设置" options={spec.audioSettings} value={values.audioSetting} onChange={value => patch('audioSetting', value)} />
      {[['generateAudio', '生成原声'], ['watermark', '水印'], ['offPeak', '错峰']].filter(([key]) => spec[key] === true).map(([key, label]) =>
        <ParameterSelect key={key} label={label} options={[{ value: true, label: `开启${label}` }, { value: false, label: `关闭${label}` }]}
          value={values[key]} onChange={value => patch(key, value)} />)}
    </>}
  </>;
}

export function WorkbenchAudioControls({ spec, values, patch, expanded, onExpand, promptCount, prompt, onDocumentSelect }) {
  if (!spec) return null;
  const markers = spec.textMarkers;
  const effect = spec.voiceModify;
  const showEffects = effect?.formats.includes(values.format ?? spec.defaultFormat);
  const modify = (key, value) => {
    const next = { ...values.voiceModify, [key]: value };
    Object.keys(next).filter(key => next[key] === undefined).forEach(key => { delete next[key]; });
    patch('voiceModify', Object.keys(next).length ? next : undefined);
  };
  return <>
    {expanded && <div className="order-first basis-full">
      <CreationDubbingAdvancedToolbar section="actions" onDocumentSelect={onDocumentSelect}
        hasTextSelection={prompt.hasTextSelection} showEmotion={markers?.segmentedEmotion === true}
        showPause={markers?.pause === true} showInterjections={Boolean(markers?.interjections?.length)}
        onEmotionClick={prompt.openEmotionMenu} onPauseClick={() => prompt.openInlineMenu('pause')}
        onInterjectionClick={() => prompt.openInlineMenu('interjection')} />
    </div>}
    {expanded && <>
      {['speed', 'volume', 'pitch'].filter(key => spec[key]).map(key =>
        <NumberField key={key} label={FIELD_LABELS[key]} range={spec[key]} value={values[key]}
          step={key === 'pitch' ? 1 : 0.1} onChange={value => patch(key, value)} />)}
      <ParameterSelect label="格式" options={spec.formats} value={values.format} onChange={value => patch('format', value)} />
      <ParameterSelect label="整段情绪" options={spec.emotions?.map(value => ({ value, label: value === 'happy' ? '开心' : value }))}
        value={values.emotion} onChange={value => patch('emotion', value)} />
      {showEffects && <>
        {['pitch', 'intensity', 'timbre'].filter(key => effect[key]).map(key =>
          <NumberField key={key} label={`效果器${FIELD_LABELS[key]}`} range={effect[key]} value={values.voiceModify?.[key]}
            onChange={value => modify(key, value)} />)}
        <ParameterSelect label="叠加效果器" options={effect.soundEffects?.map(value => ({ value, label: value === 'lofi_telephone' ? '电话音效' : value }))}
          value={values.voiceModify?.soundEffects} onChange={value => modify('soundEffects', value)} />
      </>}
      <span className="self-center text-text-secondary">字数 {promptCount}/{spec.textMaxCodePoints}</span>
    </>}
    <Button variant="secondary" size="small" aria-expanded={expanded} onClick={() => onExpand(!expanded)}>
      {expanded ? '折叠' : '更多参数'}
    </Button>
  </>;
}

export function WorkbenchSubjectControls({ value, onChange, subjects, onInsert }) {
  const id = useId();
  return <>
    <label className="inline-flex items-center gap-[6px] text-text-secondary">
      主体名称
      <input list={id} value={value} placeholder="输入或选择主体"
        className="h-[32px] w-[122px] rounded-medium border border-stroke-normal bg-input-bg-normal px-[6px] text-text-primary"
        onChange={event => onChange(event.target.value)} />
    </label>
    <datalist id={id}>{subjects.map(name => <option key={name} value={name} />)}</datalist>
    {subjects.includes(value.trim()) && <Button size="small" variant="secondary" onClick={onInsert}>插入主体引用</Button>}
  </>;
}
