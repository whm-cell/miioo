import { useId } from 'react';
import { Button } from '../ui';
import { CreationParameterGroup } from './CreationSelectorPrimitives';
import { VIDEO_MODE_LABELS } from '../../utils/WorkbenchParameters.js';

const VIDEO_MODE_ICONS = { first_frame: 'frame', last_frame: 'frame', start_end: 'frame', reference_subjects: 'kling_avatar' };
const VIDEO_OPTIONS = [['watermark', '水印'], ['offPeak', '错峰']];
const AUDIO_SETTING_LABELS = { origin: '保留原声', auto: '自动', none: '无音频', mute: '静音' };
const EMOTIONS = {
  happy: '开心', sad: '悲伤', angry: '愤怒', fearful: '害怕',
  disgusted: '厌恶', surprised: '惊讶', neutral: '自然', calm: '平静', fluent: '流畅',
};
const DEFAULT = '';
const formatDefault = value => value === DEFAULT ? '默认' : value;
const fieldStyle = 'h-[32px] rounded-small border border-stroke-normal bg-input-bg-normal px-[8px] text-text-primary';

function optionalValues(choices) {
  return choices?.length ? [DEFAULT, ...choices] : [];
}

function ratioOptions(values) {
  return values.map(value => {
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

function imageParameterOptions({ spec, values, patch }) {
  if (!spec) return null;
  const ratios = ratioOptions([DEFAULT, ...spec.allowedAspectRatios]);
  const resolutions = [DEFAULT, ...(spec.allowedSizes ?? [])];
  const counts = Array.from({ length: spec.maxN }, (_, index) => index + 1);
  return {
    ratio: values.aspect_ratio ?? DEFAULT, ratioLabel: values.aspect_ratio === 'auto' ? '自动' : values.aspect_ratio ?? '自动比例',
    resolution: values.size ?? DEFAULT, resolutionLabel: values.size ?? spec.defaultSize ?? '默认尺寸',
    count: spec.maxN === 1 ? 1 : values.n ?? 1,
    onRatioChange: setOptional(patch, 'aspect_ratio'), onResolutionChange: setOptional(patch, 'size'), onCountChange: value => patch('n', value),
    ratioOptions: ratios, resolutionOptions: resolutions, countOptions: counts,
    formatResolution: formatDefault, formatCount: value => `${value}张`,
    showCount: counts.length > 0, wideResolution: resolutions.some(value => value.length > 5),
    fitViewport: true,
  };
}

export function CreationImageParameters({ Selector, ...settings }) {
  const options = imageParameterOptions(settings);
  return options ? <Selector {...options} disabled={settings.disabled} /> : null;
}

function videoParameterOptions({ modes, mode, values, patch, hasReferences, disabled }) {
  const spec = mode?.parameters;
  const refMode = {
    value: mode?.mode ?? values.mode, onChange: value => patch('mode', value), fitViewport: true,
    unavailableLabel: '原模式不可用',
    options: modes.map(({ mode: value }) => ({ value, label: VIDEO_MODE_LABELS[value], icon: VIDEO_MODE_ICONS[value] })),
  };
  if (!spec) return { refMode, params: null };
  const ratios = ratioOptions(optionalValues(spec.ratios));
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
