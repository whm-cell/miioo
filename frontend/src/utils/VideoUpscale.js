import { resolvePublicErrorMessage, VIDEO_UPSCALE_SCENES } from './ProviderModelMessages.js';

export function videoUpscaleOptions(scenes, source, selected) {
  const { width, height } = source;
  const options = Object.entries(VIDEO_UPSCALE_SCENES).map(([resolution, key]) => {
    const scene = scenes?.[key];
    const high = resolution === '4k';
    const label = resolution.toUpperCase();
    if (!width || !height) return { label, resolution, reason: '等待读取原视频信息' };
    if (Math.min(width, height) >= (high ? 2160 : 1080) || Math.max(width, height) >= (high ? 3840 : 1920)) {
      return { label, resolution, atTarget: true, reason: `原片已达 ${label}` };
    }
    if (scene?.available === true) return { label, resolution, reason: '' };
    const code = scene?.reason;
    const reason = resolvePublicErrorMessage({ code, sceneKey: key, fallback: `${label} 暂不可用` });
    return { label, resolution, code, reason };
  });
  const current = options.find(option => !option.reason && option.label === selected)
    ?? options.find(option => !option.reason);
  if (current) return { options, current, status: '保留原声' };
  const blocked = options.find(option => option.code === 'SCENE_MODEL_CAPABILITY_MISMATCH')
    ?? options.find(option => option.code && option.code !== 'SCENE_NOT_ENABLED')
    ?? options.find(option => !option.atTarget)
    ?? options.at(-1);
  return { options, current, status: blocked?.reason };
}
