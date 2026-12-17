import { useContext, useEffect, useEffectEvent, useState } from 'react';
import { isProtectedCompositionSource } from '../../api/CompositionMediaPlayback';
import { CompositionVideoSources } from './UseVideoPreview';

const MAX_CONCURRENT_EXTRACTIONS = 2;
const MAX_FILMSTRIP_CACHE = 48;
const LOAD_TIMEOUT_MS = 10_000;
const SEEK_TIMEOUT_MS = 5_000;
const cache = new Map();
const jobs = new Map();
let running = 0;

// Map 按入队顺序调度。只有运行中的任务持有 video，最后一个订阅者离开即取消。
function pump() {
  for (const job of jobs.values()) {
    if (running >= MAX_CONCURRENT_EXTRACTIONS) break;
    if (job.status !== 'queued') continue;
    running++;
    job.status = 'running';
    // 排队期间签名可能过期。命中帧缓存的片段不需要解析播放地址。
    if (job.sources && job.assetId) {
      job.sources.read(job.assetId).then(source => {
        if (jobs.get(job.key) === job) extract(job, source.originalUrl || source.downloadUrl);
      }, () => finish(job, 'failed'));
    } else extract(job, job.src);
  }
}

function finish(job, status, frames = null) {
  if (jobs.get(job.key) !== job) return;
  jobs.delete(job.key);
  clearTimeout(job.timer);
  const video = job.video;
  if (video) {
    video.onloadeddata = video.onseeked = video.onerror = null;
    video.removeAttribute('src');
    video.load();
    job.video = null;
  }
  if (job.status === 'running') {
    running--;
    queueMicrotask(pump);
  }

  const result = { key: job.key, assetId: job.assetId, status, frames };
  if (status === 'ready') {
    cache.set(job.key, result);
    if (cache.size > MAX_FILMSTRIP_CACHE) cache.delete(cache.keys().next().value);
  }
  for (const publish of job.listeners) publish(result);
  job.listeners.clear();
}

export function clearVideoFilmstrips(assetId) {
  for (const [key, result] of cache) {
    if (assetId === undefined || result.assetId === assetId) cache.delete(key);
  }
  for (const job of jobs.values()) {
    if (assetId === undefined || job.assetId === assetId) finish(job, 'cancelled');
  }
}

function extract(job, src) {
  const { offset, duration, speed, frameCount } = job;
  const video = document.createElement('video');
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d');
  const frames = [];
  const sourceStart = Math.max(0, offset);
  const sourceDuration = Math.max(0, duration * speed);
  job.video = video;
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  if (!isProtectedCompositionSource(src)) video.crossOrigin = 'anonymous';

  function seek() {
    const end = Math.max(0, video.duration - 0.001);
    const time = Math.min(end, sourceStart + sourceDuration * (frames.length + 0.5) / frameCount);
    const capture = () => {
      clearTimeout(job.timer);
      video.onseeked = null;
      let frame;
      try {
        context.drawImage(video, 0, 0, canvas.width, canvas.height);
        frame = canvas.toDataURL('image/jpeg', 0.7);
      } catch (error) {
        finish(job, 'failed');
        if (error.name !== 'InvalidStateError' && error.name !== 'SecurityError') throw error;
        return;
      }
      frames.push(frame);
      // 后续采样点都落在同一尾帧时无需再次 seek。
      if (time === end) {
        while (frames.length < frameCount) frames.push(frame);
      }
      if (frames.length === frameCount) finish(job, 'ready', frames);
      else seek();
    };
    if (video.currentTime === time) capture();
    else {
      video.onseeked = capture;
      job.timer = setTimeout(() => finish(job, 'failed'), SEEK_TIMEOUT_MS);
      video.currentTime = time;
    }
  }

  video.onerror = () => {
    job.sources?.expire(job.assetId, src);
    finish(job, 'failed');
  };
  video.onloadeddata = () => {
    clearTimeout(job.timer);
    video.onloadeddata = null;
    const { videoWidth, videoHeight } = video;
    if (!context || !videoWidth || !videoHeight || !Number.isFinite(video.duration) || video.duration <= 0) {
      finish(job, 'failed');
      return;
    }
    const scale = Math.min(1, 160 / Math.max(videoWidth, videoHeight));
    canvas.width = Math.max(1, Math.round(videoWidth * scale));
    canvas.height = Math.max(1, Math.round(videoHeight * scale));
    seek();
  };
  job.timer = setTimeout(() => finish(job, 'failed'), LOAD_TIMEOUT_MS);
  video.src = src;
}

function subscribe(key, source, publish) {
  const hit = cache.get(key);
  if (hit) {
    cache.delete(key);
    cache.set(key, hit);
    publish(hit);
    return;
  }
  let job = jobs.get(key);
  if (!job) {
    job = { key, ...source, status: 'queued', video: null, listeners: new Set() };
    jobs.set(key, job);
    // 等本轮订阅与清理结束，避免 StrictMode 的首次试挂载启动下载。
    queueMicrotask(pump);
  }
  job.listeners.add(publish);
  return () => {
    if (job.listeners.delete(publish) && !job.listeners.size) finish(job, 'cancelled');
  };
}

export function useVideoFilmstrip({ assetId, src, offset = 0, duration = 0, speed = 1, frameCount = 5 }) {
  const sources = useContext(CompositionVideoSources);
  const [result, setResult] = useState(null);
  const key = src && JSON.stringify([
    sources?.generation, sources?.projectId,
    assetId || src, Math.round(offset * 1000), Math.round(duration * 1000), Math.round(speed * 1000), frameCount,
  ]);
  // 签名刷新不改变同一资产的源窗口，只有新任务才需要读取实际地址与未量化的采样参数。
  const readSource = useEffectEvent(() => ({ sources, assetId, src, offset, duration, speed, frameCount }));
  useEffect(() => {
    if (key) return subscribe(key, readSource(), setResult);
  }, [key]);
  return result && result.key === key ? result : { status: 'pending', frames: null };
}
