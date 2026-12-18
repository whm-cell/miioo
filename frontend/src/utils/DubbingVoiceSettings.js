// 只翻译编辑器中的显示文案。创作可用项取自当前型号的 TTS 能力。
export const DUBBING_INTERJECTION_API_VALUES = {
  '笑声': 'laughs',
  '轻笑': 'chuckle',
  '咳嗽': 'coughs',
  '清嗓子': 'clear-throat',
  '呻吟': 'groans',
  '正常换气': 'breath',
  '喘气': 'pant',
  '吸气': 'inhale',
  '呼气': 'exhale',
  '倒吸气': 'gasps',
  '吸鼻子': 'sniffs',
  '叹气': 'sighs',
  '喷鼻息': 'snorts',
  '哼': 'humming',
  '打嗝': 'burps',
  '咂嘴': 'lip-smacking',
  '哼唱': 'humming',
  '嘶嘶声': 'hissing',
  '嗯': 'emm',
  '呃': 'emm',
  '唌': 'sneezes',
};

export const DUBBING_EMOTIONS = {
  calm: { key: 'calm', label: '中性', tone: 'positive' },
  fearful: { key: 'fearful', label: '害怕', tone: 'negative' },
  happy: { key: 'happy', label: '开心', tone: 'positive' },
  sad: { key: 'sad', label: '难过', tone: 'negative' },
  fluent: { key: 'fluent', label: '生动', tone: 'positive' },
  angry: { key: 'angry', label: '生气', tone: 'negative' },
  surprised: { key: 'surprised', label: '惊讶', tone: 'positive' },
  disgusted: { key: 'disgusted', label: '厌恶', tone: 'negative' },
};

export const DUBBING_INTERJECTION_LABELS = Object.fromEntries(
  Object.entries(DUBBING_INTERJECTION_API_VALUES).map(([label, value]) => [value, label]),
);

export const DUBBING_EFFECT_VALUES = {
  echo: 'spacious_echo', hall: 'auditorium_echo', telephone: 'lofi_telephone', electronic: 'robotic',
};
export const DUBBING_TONE_KEYS = { brightness: 'pitch', softness: 'intensity', clarity: 'timbre' };

export function readDubbingEffects(voiceModify) {
  const selectedEffects = Object.keys(DUBBING_EFFECT_VALUES)
    .filter(key => DUBBING_EFFECT_VALUES[key] === voiceModify?.soundEffects);
  const toneValues = Object.fromEntries(Object.entries(DUBBING_TONE_KEYS)
    .map(([key, parameter]) => [key, voiceModify?.[parameter] ?? 0]));
  return { toneValues, selectedEffects };
}

/** 画布保持既有映射。工作台按当前型号筛选切换前的草稿设置，关闭的能力不进入请求。 */
export function buildDubbingVoiceModify(effects, spec) {
  if (spec === null) return undefined;
  const result = {};
  for (const [source, target] of Object.entries(DUBBING_TONE_KEYS)) {
    const value = Number(effects?.toneValues?.[source]);
    const range = spec ? spec[target] : { min: -100, max: 100 };
    if (range && Number.isInteger(value) && value !== 0) result[target] = Math.max(range.min, Math.min(range.max, value));
  }
  const sound = DUBBING_EFFECT_VALUES[effects?.selectedEffects?.at(-1)];
  if (sound && (!spec || spec.soundEffects.includes(sound))) result.sound_effects = sound;
  return Object.keys(result).length ? result : undefined;
}
