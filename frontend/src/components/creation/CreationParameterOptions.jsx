import { useId } from 'react';
import { Button } from '../ui';
import { CreationParameterGroup } from './CreationSelectorPrimitives';
import { VIDEO_MODE_LABELS } from '../../utils/WorkbenchParameters.js';

const IMAGE_OPERATIONS = { generate: '生图', edit: '编辑', outpaint: '扩图' };
const IMAGE_CHOICES = [
  ['quality', 'allowedQualities', '画质'], ['background', 'allowedBackgrounds', '背景'],
  ['moderation', 'allowedModerations', '审核'], ['output_format', 'allowedOutputFormats', '输出格式'],
];
const IMAGE_VALUE_LABELS = {
  quality: { high: '高', medium: '中', low: '低', auto: '自动' },
  background: { transparent: '透明', opaque: '不透明', auto: '自动' },
  moderation: { low: '较低', auto: '自动' },
  output_format: { png: 'PNG', jpeg: 'JPEG', webp: 'WebP' },
};
const VIDEO_MODE_ICONS = { first_frame: 'frame', last_frame: 'frame', start_end: 'frame', reference_subjects: 'kling_avatar' };
const VIDEO_OPTIONS = [['watermark', '水印'], ['offPeak', '错峰']];
const AUDIO_SETTING_LABELS = { origin: '保留原声', auto: '自动', none: '无音频', mute: '静音' };
const EMOTIONS = {
  happy: '开心', sad: '悲伤', angry: '愤怒', fearful: '害怕',
  disgusted: '厌恶', surprised: '惊讶', neutral: '自然', calm: '平静', fluent: '流畅',
};
const AXES = { left: '左', top: '上', right: '右', bottom: '下' };
const GEOMETRY = { left: 0, top: 0, right: 0, bottom: 0 };
const DEFAULT = '';
const formatDefault = value => value === DEFAULT ? '默认' : value;
const fieldStyle = 'h-[32px] rounded-small border border-stroke-normal bg-input-bg-normal px-[8px] text-text-primary';

function optionalValues(choices) {
  return choices?.length ? [DEFAULT, ...choices] : [];
}

function ratioOptions(choices) {
  return optionalValues(choices).map(value => {
    const [w, h] = value.split(':').map(Number);
    return { value, label: value === 'auto' ? '自动' : formatDefault(value), w: w > 0 ? w : 16, h: h > 0 ? h : 9 };
  });
}

function setOptional(patch, field) {
  return value => patch(field, value === DEFAULT || value === null ? undefined : value);
}

function OptionalGroup({ label, choices, value, onChange, translate = String, disabled }) {
  if (!choices?.length) return null;
  return <CreationParameterGroup label={label} disabled={disabled} value={value ?? DEFAULT} onChange={onChange}
    options={optionalValues(choices).map(item => ({ value: item, label: item === DEFAULT ? '默认' : translate(item) }))} />;
}

function imageParameterOptions({ spec, values, operation, patch, onOperation, onMask, disabled }) {
  if (!spec) return null;
  const ratios = ratioOptions(spec.allowedAspectRatios);
  const resolutions = optionalValues(spec.allowedSizes);
  const counts = spec.allowExplicitN ? Array.from({ length: spec.maxN }, (_, index) => index + 1) : [];
  return {
    ratio: values.aspect_ratio ?? DEFAULT, ratioLabel: values.aspect_ratio === 'auto' ? '自动' : values.aspect_ratio ?? '自动比例',
    resolution: values.size ?? DEFAULT, resolutionLabel: values.size ?? spec.defaultSize ?? '默认尺寸',
    count: spec.allowExplicitN ? values.n ?? 1 : 1,
    onRatioChange: setOptional(patch, 'aspect_ratio'), onResolutionChange: setOptional(patch, 'size'), onCountChange: value => patch('n', value),
    ratioOptions: ratios, resolutionOptions: resolutions, countOptions: counts,
    formatResolution: formatDefault, formatCount: value => `${value}张`,
    showRatio: Boolean(ratios.length), showResolution: Boolean(resolutions.length || spec.defaultSize || spec.allowCustomDimensions),
    showCount: counts.length > 0, wideResolution: resolutions.some(value => value.length > 5),
    extraSettings: <ImageParameterSettings {...{ spec, values, operation, patch, onOperation, onMask, disabled }} />,
    fitViewport: true,
  };
}

export function CreationImageParameters({ Selector, ...settings }) {
  const options = imageParameterOptions(settings);
  return options ? <Selector {...options} disabled={settings.disabled} /> : null;
}

function ImageParameterSettings({ spec, values, operation, patch, onOperation, onMask, disabled }) {
  return <>
    {spec.operations.length > 1 && <CreationParameterGroup label="图片操作" value={operation} onChange={onOperation}
      options={spec.operations.map(value => ({ value, label: IMAGE_OPERATIONS[value] }))} disabled={disabled} />}
    {spec.allowCustomDimensions && <CreationParameterGroup label="自定义尺寸">
      <input className={fieldStyle} aria-label="自定义宽x高" value={values.size ?? ''} disabled={disabled}
        placeholder="宽x高" onChange={event => setOptional(patch, 'size')(event.target.value)} />
    </CreationParameterGroup>}
    {operation !== 'generate' && spec.allowMaskPng && <Button variant="secondary" size="small" disabled={disabled} onClick={onMask}>PNG 蒙版</Button>}
    {operation === 'outpaint' && spec.allowOutpaintGeometry && <CreationParameterGroup label="扩图像素">
      <div className="grid grid-cols-2 gap-[4px]">
        {Object.entries(AXES).map(([side, label]) => <label key={side} className="flex items-center gap-[4px] text-text-secondary">
          {label}
          <input type="number" min="0" step="1" className={fieldStyle + ' min-w-0 w-full'} disabled={disabled}
            value={values.geometry?.[side] ?? 0} onChange={event => patch('geometry', { ...GEOMETRY, ...values.geometry, [side]: Number(event.target.value) })} />
        </label>)}
      </div>
    </CreationParameterGroup>}
    {IMAGE_CHOICES.map(([field, allowed, label]) => <OptionalGroup key={field} label={label} choices={spec[allowed]} value={values[field]}
      translate={value => IMAGE_VALUE_LABELS[field][value] ?? value} onChange={setOptional(patch, field)} disabled={disabled} />)}
    {spec.allowOutputCompression && ['jpeg', 'webp'].includes(values.output_format) && <CreationParameterGroup label="压缩质量">
      <input type="number" min="0" max="100" step="1" className={fieldStyle} aria-label="压缩质量" disabled={disabled}
        placeholder="默认" value={values.output_compression ?? ''} onChange={event => patch('output_compression', event.target.value === '' ? undefined : Number(event.target.value))} />
    </CreationParameterGroup>}
    {!spec.requiresAsync && spec.async?.operations.includes(operation) && <label className="flex items-center gap-[6px] py-[4px] text-text-secondary">
      <input type="checkbox" disabled={disabled} checked={values.async === true}
        onChange={event => patch('async', event.target.checked ? true : undefined)} />
      异步生成
    </label>}
  </>;
}

function videoParameterOptions({ modes, mode, values, patch, hasReferences, disabled }) {
  const spec = mode?.parameters;
  const refMode = {
    value: mode?.mode ?? values.mode, onChange: value => patch('mode', value), fitViewport: true,
    unavailableLabel: '原模式不可用',
    options: modes.map(({ mode: value }) => ({ value, label: VIDEO_MODE_LABELS[value], icon: VIDEO_MODE_ICONS[value] })),
  };
  if (!spec) return { refMode, params: null };
  const ratios = ratioOptions(spec.ratios);
  const resolutions = spec.requiresResolution ? spec.resolutions : optionalValues(spec.resolutions);
  const durations = optionalValues(hasReferences && spec.referenceDurations?.length ? spec.referenceDurations : spec.durations);
  return {
    refMode,
    params: {
      ratio: values.ratio ?? DEFAULT, ratioLabel: values.ratio === 'auto' ? '自动' : values.ratio ?? '自动',
      resolution: values.resolution ?? DEFAULT, duration: values.durationSeconds ?? DEFAULT,
      ratioOptions: ratios, resolutionOptions: resolutions, durationOptions: durations,
      showRatio: Boolean(ratios.length), showResolution: Boolean(resolutions?.length), showDuration: Boolean(durations.length),
      formatResolution: value => value === DEFAULT ? '自动' : value,
      formatDuration: value => value === DEFAULT ? '自动' : `${value}秒`,
      onRatioChange: setOptional(patch, 'ratio'), onResolutionChange: setOptional(patch, 'resolution'),
      onDurationChange: setOptional(patch, 'durationSeconds'),
      soundEnabled: values.generateAudio ?? null, soundMayUseDefault: true,
      onSoundChange: spec.generateAudio === true ? setOptional(patch, 'generateAudio') : undefined,
      extraSettings: <>
        <OptionalGroup label="声音设置" choices={spec.audioSettings} value={values.audioSetting}
          translate={value => AUDIO_SETTING_LABELS[value] ?? value} onChange={setOptional(patch, 'audioSetting')} disabled={disabled} />
        {VIDEO_OPTIONS.filter(([key]) => spec[key] === true).map(([field, label]) => <OptionalGroup key={field} label={label}
          choices={[true, false]} value={values[field]} translate={value => value ? '开启' : '关闭'}
          onChange={setOptional(patch, field)} disabled={disabled} />)}
      </>,
      fitViewport: true,
    },
  };
}

export function CreationVideoParameters({ RefModeSelector, VideoParamsSelector, ...settings }) {
  const { refMode, params } = videoParameterOptions(settings);
  return <>
    {refMode.options.length > 0 && <RefModeSelector {...refMode} disabled={settings.disabled} />}
    {params && <VideoParamsSelector {...params} disabled={settings.disabled} />}
  </>;
}

export function DubbingParameterSettings({ spec, values, patch, disabled }) {
  return <>
    <OptionalGroup label="格式" choices={spec.formats} value={values.format} translate={value => value.toUpperCase()}
      onChange={setOptional(patch, 'format')} disabled={disabled} />
    <OptionalGroup label="整段情绪" choices={spec.emotions} value={values.emotion} translate={value => EMOTIONS[value] ?? value}
      onChange={setOptional(patch, 'emotion')} disabled={disabled} />
  </>;
}

export function SubjectReferenceFields({ value, onChange, subjects, onInsert, disabled }) {
  const id = useId();
  return <div className="inline-flex items-center gap-[6px] self-center text-text-secondary">
    <label className="inline-flex items-center gap-[6px]">
      主体名称
      <input list={id} value={value} placeholder="输入或选择主体" className={fieldStyle + ' w-[122px]'} disabled={disabled}
        onChange={event => onChange(event.target.value)} />
    </label>
    <datalist id={id}>{subjects.map(name => <option key={name} value={name} />)}</datalist>
    {subjects.includes(value.trim()) && <Button size="small" variant="secondary" disabled={disabled} onClick={onInsert}>插入主体引用</Button>}
  </div>;
}
