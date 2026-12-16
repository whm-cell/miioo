import { checkAssetFormatCompatibility } from './MediaInputFormats.js';

export const RECORDED_SAMPLE_TYPE = 'audio/wav';
export const VOICE_PREVIEW_VERSION = 'voice_preview_zh_v1';
export const VOICE_SCRIPT_VERSION = 'recording_zh_v1';
export const VOICE_PREVIEW_TEXT = '你好，很高兴在这里与你相遇。清晨的阳光洒进窗边，新的一天慢慢开始。无论是讲述一个故事，还是分享一段日常，都希望这个声音，能为你带来一点温暖。';
export const MIN_RECORDING_SECONDS = 10;
export const MAX_RECORDING_SECONDS = 300;
export const MAX_RECORDING_BYTES = 20 * 1024 * 1024;
export const VOICE_PRESET_TAGS = ['影视配音', '电台播音', '广告营销', '沉稳独白', '智能客服'];

// 录音器的临时容器因浏览器而异，上传的是 RecordingWave 产出的样本。
export function voiceSampleFormatIssue(parameters, sample = { contentType: RECORDED_SAMPLE_TYPE }) {
  const result = checkAssetFormatCompatibility(sample, parameters?.allowedSampleTypes);
  return result.allowed ? '' : `${result.reason} 录音样本，请切换复刻模型`;
}

export function voiceRecordingLimits(parameters = {}) {
  return {
    min: Math.max(MIN_RECORDING_SECONDS, parameters.sampleMinSeconds ?? MIN_RECORDING_SECONDS),
    max: Math.min(MAX_RECORDING_SECONDS, parameters.sampleMaxSeconds ?? MAX_RECORDING_SECONDS),
    bytes: Math.min(MAX_RECORDING_BYTES, parameters.sampleMaxBytes ?? MAX_RECORDING_BYTES),
  };
}

export function validateRecording(duration, bytes, parameters) {
  const limits = voiceRecordingLimits(parameters);
  if (!Number.isFinite(duration) || duration < limits.min || duration > limits.max) {
    throw new Error(`录音实际时长须为 ${limits.min}–${limits.max} 秒，请重新录制`);
  }
  if (bytes > limits.bytes) throw new Error(`录音文件超过 ${limits.bytes / 1024 ** 2} MiB，请缩短录音后重试`);
}

export function validateCloneMetadata({ name, sampleAuthorization, scriptId, tags, notes }) {
  if (sampleAuthorization !== true) throw new Error('请确认已获录音样本授权');
  if (!/^S(?:0[1-9]|10)$/.test(scriptId)) throw new Error('请选择当前版本的录音脚本');
  const label = name?.trim();
  if (!label || [...label].length > 100) throw new Error('音色名称须为 1–100 个字符');
  const normalized = [...new Set((tags ?? []).map(tag => tag.trim()))];
  if (normalized.some(tag => !tag || [...tag].length > 12) || normalized.filter(tag => !VOICE_PRESET_TAGS.includes(tag)).length > 8) {
    throw new Error('标签最多 12 个字符，最多 8 个自定义标签');
  }
  if (notes != null && [...notes].length > 200) throw new Error('备注最多 200 个字符');
  return { name: label, scriptId, tags: normalized, ...(notes ? { notes } : {}) };
}

export function getClonePresentation(voice) {
  if (voice.submitting) return { label: '生成中', waiting: true };
  if (voice.generationError) return { label: voice.uncertain ? '结果待确认' : '生成失败', waiting: false };
  const status = voice.cloneStatus;
  if (['pending', 'queued', 'processing', 'cloning', 'running'].includes(status)) return { label: '生成中', waiting: true };
  if (status === 'ready') return { label: '已就绪', waiting: false };
  if (status === 'failed') return { label: '生成失败', waiting: false };
  if (status === 'expired') return { label: '已过期', waiting: false };
  if (['canceled', 'cancelled'].includes(status)) return { label: '已取消', waiting: false };
  return { label: '暂不可用', waiting: false };
}
