/**
 * 按本次视频模式的参考音频约束校验，受限素材需确认真实时长。
 */
import { readMediaDuration } from './ReadMediaDuration.js';

// MIME 子类型到扩展名的别名，保证 mpeg/x-wav 等写法与 mp3/wav 等价。
const FORMAT_ALIASES = {
  mpeg: 'mp3',
  mp3: 'mp3',
  'x-mp3': 'mp3',
  wav: 'wav',
  wave: 'wav',
  'x-wav': 'wav',
  'vnd.wave': 'wav',
};

function toPositiveNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : null;
}

function parseMetadata(item) {
  const raw = item?.metadata_json ?? item?.metadataJson;
  if (!raw) return null;
  if (typeof raw === 'object') return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

// 只根据文件名/扩展名或 MIME 判断格式；不依据 URL，因为后端存储路径的扩展名不可信。
export function getSeedanceAudioFormat(item) {
  const name = String(item?.name || item?.filename || '').split(/[?#]/)[0].toLowerCase();
  const extension = name.match(/\.([a-z0-9]+)$/)?.[1];
  if (extension) return FORMAT_ALIASES[extension] || extension;
  const mime = String(item?.type || item?.mime_type || item?.mimeType || '').toLowerCase();
  const subtype = mime.match(/^audio\/([a-z0-9.+-]+)/)?.[1];
  if (subtype) return FORMAT_ALIASES[subtype] || subtype;
  return '';
}

async function getSeedanceAudioDuration(item, signal) {
  const metadata = parseMetadata(item);
  const seconds = toPositiveNumber(item?.duration)
    ?? toPositiveNumber(item?.durationSeconds)
    ?? toPositiveNumber(metadata?.duration)
    ?? toPositiveNumber(metadata?.seconds);
  if (seconds !== null) return seconds;
  const milliseconds = toPositiveNumber(item?.duration_ms)
    ?? toPositiveNumber(item?.durationMs)
    ?? toPositiveNumber(metadata?.duration_ms)
    ?? toPositiveNumber(metadata?.durationMs);
  if (milliseconds !== null) return milliseconds / 1000;
  const file = typeof File !== 'undefined' && item instanceof File ? item : item?.file;
  if (typeof File !== 'undefined' && file instanceof File) {
    const duration = await readMediaDuration(file, 'audio', { signal });
    if (duration !== null || signal?.aborted) return duration;
  }
  const url = item?.url || item?.fileUrl || item?.originalUrl || item?.audioUrl;
  return url ? readMediaDuration(url, 'audio', { signal }) : null;
}

export async function validateSeedance20AudioReferences(items, limits, { signal } = {}) {
  if (signal?.aborted) return;
  if (!limits || !items.length) return { ok: true, message: '', totalSeconds: 0, unverified: 0 };
  const { maxAudios, minDurationMs, maxDurationMs, maxTotalDurationMs, contentTypes } = limits;
  if (items.length > maxAudios) {
    return { ok: false, message: `参考音频最多支持 ${maxAudios} 段` };
  }
  const formats = contentTypes.map(type => getSeedanceAudioFormat({ type }));
  let totalMs = 0;
  for (const item of items) {
    const format = getSeedanceAudioFormat(item);
    if (format && !formats.includes(format)) {
      return { ok: false, message: `参考音频仅支持 ${formats.join('、').toUpperCase()} 格式` };
    }
    const duration = await getSeedanceAudioDuration(item, signal);
    if (signal?.aborted) return;
    if (duration === null) {
      return { ok: false, message: '无法读取参考音频时长，请重新上传或更换音频文件', totalSeconds: 0, unverified: 1 };
    }
    const durationMs = Math.round(duration * 1000);
    if (durationMs < minDurationMs || durationMs > maxDurationMs) {
      return { ok: false, message: `参考音频单段时长需在 ${minDurationMs / 1000} 到 ${maxDurationMs / 1000} 秒之间` };
    }
    totalMs += durationMs;
  }
  if (maxTotalDurationMs !== undefined && totalMs > maxTotalDurationMs) {
    return { ok: false, message: `参考音频合计时长不能超过 ${maxTotalDurationMs / 1000} 秒` };
  }
  return { ok: true, message: '', totalSeconds: totalMs / 1000, unverified: 0 };
}
