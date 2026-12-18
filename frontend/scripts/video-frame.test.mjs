import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { hookFixture, flush } from './lib/workbench-hook-harness.mjs';
import { editParameters } from '../src/api/CreationMediaEdit.js';
import { orderedFrameTimes, frameAtTime } from '../src/components/video-edit/FrameIndex.js';

test('原画下载按预览时间读取原视频，保留原尺寸并释放资源', async () => {
  const source = await readFile(new URL('../src/components/video-edit/FrameDecoderWorker.js', import.meta.url), 'utf8');
  const urls = [];
  const messages = [];
  let closed = false;
  let disposed = false;
  const context = vm.createContext({
    self: { postMessage: (data) => messages.push(data) }, URL, ALL_FORMATS: [],
    toVideoMediaUrl: (url) => url,
    createFrameMediaSource: async (url) => { urls.push(url); return {}; },
    Input: class {
      async getPrimaryVideoTrack() { return { canDecode: async () => true }; }
      dispose() { disposed = true; }
    },
    VideoSampleSink: class {
      async getSample(time) {
        assert.equal(time, 1.25);
        return { displayWidth: 3840, displayHeight: 2160, draw() {}, close() { closed = true; } };
      }
    },
    OffscreenCanvas: class {
      constructor(width, height) { assert.equal(width, 3840); assert.equal(height, 2160); }
      getContext() { return {}; }
      async convertToBlob(options) { assert.equal(options.type, 'image/png'); return 'original-png'; }
    },
  });
  vm.runInContext(source.replace(/^import .*;\n/gm, ''), context);
  vm.runInContext("previewSourceUrl = 'https://example.com/preview.mp4'; times = [1.25]; selected = 0; canvas = {};", context);
  assert.equal(urls.length, 0);
  await context.self.onmessage({ data: { type: 'export', index: 0, originalUrl: '/original.mp4', baseUrl: 'https://example.com/' } });
  assert.deepEqual(urls, ['https://example.com/original.mp4']);
  assert.equal(messages[0].blob, 'original-png');
  assert.ok(closed && disposed);
});

test('选帧等待五分钟超时，关闭弹窗仍清理计时器并终止解码', async () => {
  const source = await readFile(new URL('../src/components/video-edit/useFrameSelection.js', import.meta.url), 'utf8');
  assert.match(source, /\}, 5 \* 60 \* 1000\);/);
  assert.doesNotMatch(source, /\}, 30000\);/);
  assert.match(source, /return \(\) => \{[\s\S]*clearTimeout\(watchdog\);\s*decoder\.terminate\(\);/);
});

test('presentation order differs from decode order and retains variable frame durations', () => {
  assert.deepEqual(orderedFrameTimes([{ timestamp: 0 }, { timestamp: 0.12 }, { timestamp: 0.04 }, { timestamp: 0.09 }]), [0, 0.04, 0.09, 0.12]);
});
test('timeline uses actual frame timestamps rather than assumed frame rate', () => {
  const times = [0.2, 0.24, 0.31, 0.4];
  assert.equal(frameAtTime(times, 0), 0);
  assert.equal(frameAtTime(times, 0.3), 1);
  assert.equal(frameAtTime(times, 0.31), 2);
  assert.equal(frameAtTime(times, 99), 3);
});
test('invalid and duplicate timestamps do not create phantom frames', () => {
  assert.deepEqual(orderedFrameTimes([{ timestamp: 0 }, { timestamp: NaN }, { timestamp: 0 }, { timestamp: Infinity }]), [0]);
});

test('worker resolves relative media URLs against the page before creating the decoder source', async () => {
  const source = await readFile(new URL('../src/components/video-edit/FrameDecoderWorker.js', import.meta.url), 'utf8');
  const received = [];
  const self = { VideoDecoder() {}, OffscreenCanvas() {}, postMessage() {} };
  const context = vm.createContext({
    self, URL, ALL_FORMATS: [],
    toVideoMediaUrl: (url) => url,
    createFrameMediaSource: async (url) => { received.push(url); return {}; },
    Input: class { async getPrimaryVideoTrack() { return null; } },
  });
  // Run the real worker entry point without browser globals or network/codec dependencies.
  vm.runInContext(source.replace(/^import .*;\n/gm, ''), context);
  await self.onmessage({ data: { type: 'open', url: '/api/media/downloads/test', baseUrl: 'https://app.example/creation' } });
  await self.onmessage({ data: { type: 'open', url: 'https://cdn.example/original.mp4', baseUrl: 'https://app.example/creation' } });
  assert.deepEqual(received, ['https://app.example/api/media/downloads/test', 'https://cdn.example/original.mp4']);
});

test('连续缩略帧按真实时间解码且不覆盖选中画布，失败不影响大图', async () => {
  const source = await readFile(new URL('../src/components/video-edit/FrameDecoderWorker.js', import.meta.url), 'utf8');
  const messages = [], sampled = [], closed = [];
  const context = vm.createContext({
    self: { postMessage: value => messages.push(value) },
    OffscreenCanvas: class {
      constructor(width, height) { this.width = width; this.height = height; }
      getContext() { return {}; }
      async convertToBlob() { return { width: this.width, height: this.height }; }
    },
    mockSink: { async getSample(time) {
      sampled.push(time);
      if (time === 0.09) throw new Error('decode');
      return { displayWidth: 406, displayHeight: 720, draw() {}, close() { closed.push(time); } };
    } },
  });
  vm.runInContext(source.split(String.fromCharCode(10)).filter(line => !line.startsWith('import ')).join(String.fromCharCode(10)), context);
  vm.runInContext('times = [0, 0.04, 0.09, 0.12]; sink = mockSink; canvas = { original: true }; selected = 3; thumbnails = [0, 1, 2].map(index => ({ type: "thumbnail", index }));', context);
  await context.drain();
  assert.deepEqual(sampled, [0, 0.04, 0.09]);
  assert.deepEqual(closed, [0, 0.04]);
  assert.equal(messages[0].blob.height, 120);
  assert.equal(messages[0].blob.width, 68);
  assert.ok(messages.every(message => message.type === 'thumbnail'));
  assert.equal(messages[2].error, true);
  assert.equal(vm.runInContext('selected', context), 3);
  assert.equal(vm.runInContext('canvas.original', context), true);
});

test('原片地址优先使用下载字段，禁止已知预览地址兜底', async () => {
  const { resolveFrameOriginalUrl } = await import('../src/components/video-edit/FrameOriginalSource.js');
  assert.equal(resolveFrameOriginalUrl({ originalVideoUrl: '/preview.mp4', videoUrl: '/preview.mp4', sourceAsset: { preview_video_url: '/preview.mp4', download_url: '/original.mp4' } }), '/original.mp4');
  assert.equal(resolveFrameOriginalUrl({ videoUrl: '/preview.mp4', sourceAsset: { preview_video_url: '/preview.mp4' } }), '');
  assert.equal(resolveFrameOriginalUrl({ originalVideoUrl: '/original.mp4' }), '/original.mp4');
});

test('原视频提帧失败不输出预览图片，重试成功携带锁定时间', async () => {
  const source = await readFile(new URL('../src/components/video-edit/FrameDecoderWorker.js', import.meta.url), 'utf8');
  const messages = [];
  let attempts = 0;
  const context = vm.createContext({
    self: { postMessage: value => messages.push(value) }, URL, ALL_FORMATS: [],
    toVideoMediaUrl: url => url,
    createFrameMediaSource: async () => { if (++attempts === 1) throw new Error('network'); return {}; },
    Input: class { async getPrimaryVideoTrack() { return { canDecode: async () => true }; } dispose() {} },
    VideoSampleSink: class { async getSample(time) { assert.equal(time, 1.25); return { displayWidth: 1920, displayHeight: 1080, draw() {}, close() {} }; } },
    OffscreenCanvas: class { getContext() { return {}; } async convertToBlob() { return 'original'; } },
  });
  vm.runInContext(source.replace(/^import .*;\n/gm, ''), context);
  vm.runInContext("previewSourceUrl = 'https://example.com/preview.mp4'; times = [1.25]; selected = 0; canvas = { convertToBlob() { throw new Error('不能使用预览图片'); } };", context);
  const request = { data: { type: 'export', purpose: 'prepare', index: 0, originalUrl: '/original.mp4', baseUrl: 'https://example.com/' } };
  await context.self.onmessage(request);
  assert.equal(messages[0].type, 'export-error');
  assert.equal(messages[0].blob, undefined);
  await context.self.onmessage(request);
  assert.equal(messages[1].blob, 'original');
  assert.equal(messages[1].timestamp, 1.25);
  assert.equal(messages[1].purpose, 'prepare');
});

async function openFrameWorker(computeDuration) {
  const source = await readFile(new URL('../src/components/video-edit/FrameDecoderWorker.js', import.meta.url), 'utf8');
  const messages = [], sampled = [];
  const self = { VideoDecoder() {}, OffscreenCanvas() {}, postMessage: data => messages.push(data) };
  const context = vm.createContext({
    self, URL, ALL_FORMATS: [], orderedFrameTimes,
    toVideoMediaUrl: url => url, createFrameMediaSource: async () => ({}),
    Input: class {
      async getPrimaryVideoTrack() { return { canDecode: async () => true }; }
      async getFirstTimestamp() { return 0.2; }
      computeDuration = computeDuration;
      dispose() {}
    },
    EncodedPacketSink: class {
      async *packets() { for (const timestamp of [0.3, 2.1, 0.4]) yield { timestamp }; }
    },
    VideoSampleSink: class {
      async getSample(time) {
        sampled.push(time);
        return { displayWidth: 20, displayHeight: 20, draw() {}, close() {} };
      }
    },
    OffscreenCanvas: class { getContext() { return {}; } async convertToBlob() { return 'png'; } },
    createImageBitmap: async () => ({}),
  });
  vm.runInContext(source.replace(/^import .*;\n/gm, ''), context);
  await self.onmessage({ data: { type: 'open', url: 'https://example.com/preview.mp4' } });
  return { self, messages, sampled };
}

test('解码仍使用原始 PTS，ready 同时给出容器起点和相对时长', async () => {
  const { self, messages, sampled } = await openFrameWorker(async () => 2.2);
  assert.deepEqual({ ...messages[0] }, { type: 'ready', times: [0.3, 0.4, 2.1], firstTimestamp: 0.2, duration: 2 });
  await self.onmessage({ data: { type: 'seek', index: 2, id: 1 } });
  await flush();
  assert.deepEqual(sampled, [2.1]);
  assert.equal(messages[1].type, 'frame');
});

async function serverFrame(t, times, firstTimestamp, duration) {
  let worker, state, submitted, notice;
  const document = { baseURI: 'https://example.com/', addEventListener() {}, removeEventListener() {} };
  const selection = await hookFixture('../../src/components/video-edit/useFrameSelection.js', 'useFrameSelection', {
    document, frameAtTime, showGlobalToast: message => { notice = message; },
    Worker: class { constructor() { worker = this; } postMessage() {} terminate() {} },
  });
  const modal = await hookFixture('../../src/components/video-edit/VideoFrameModal.jsx', 'VideoFrameModal', {
    document, element() {}, ImageEditChrome: 'chrome', Button: 'button', LoadingAnimation: 'loading', VideoFrameTimeline: 'timeline',
    videoFrameDestination: () => '', resolveFrameOriginalUrl: () => '',
    useVideoEditSubmission: () => ({ submit: options => { submitted = options; } }),
    useFrameSelection(...args) { state = selection.render(...args); return state; },
  });
  t.after(() => { modal.unmount(); selection.unmount(); });
  const render = () => modal.render({ videoUrl: '/video.mp4', serverExport: true });
  render();
  worker.onmessage({ data: { type: 'ready', times, firstTimestamp, duration } });
  render();
  state.select(times.length - 1);
  worker.onmessage({ data: { type: 'frame', id: 1, bitmap: { close() {} } } });
  render();
  assert.deepEqual(state.times, times);
  state.exportFrame();
  await flush();
  if (notice) {
    assert.equal(submitted, undefined);
    throw new Error(notice);
  }
  assert.equal(submitted.mode, 'frame_extract');
  return submitted;
}

test('容器时长读取失败时预览和原画下载可用，禁止用未校准的时间发起服务端选帧', async t => {
  const { self, messages, sampled } = await openFrameWorker(async () => { throw new Error('duration unavailable'); });
  const ready = messages[0];
  assert.equal(ready.type, 'ready');
  await self.onmessage({ data: { type: 'seek', index: 2, id: 1 } });
  await flush();
  assert.equal(messages[1].type, 'frame');
  await self.onmessage({ data: { type: 'export', purpose: 'download', index: 2, originalUrl: 'https://example.com/original.mp4' } });
  assert.deepEqual(sampled, [2.1, 2.1]);
  assert.equal(messages[2].blob, 'png');
  await assert.rejects(serverFrame(t, ready.times, ready.firstTimestamp, ready.duration), /视频时间信息/);
});

test('服务端选帧按容器起点换算 B 帧尾帧、负时间和预滚，时长用于校验且不进入请求体', async t => {
  for (const [times, start, expected] of [
    [[0.2, 0.3, 2.1], 0.2, 1.9], [[4.5, 4.75], 4, 0.75], [[-0.3, -0.1], -0.3, 0.2], [[-0.05], 0, 0],
  ]) {
    const options = await serverFrame(t, times, start, 2);
    assert.ok(Math.abs(options.timestamp - expected) < 1e-12, String(options.timestamp));
    assert.equal(options.duration, 2);
    assert.deepEqual(await editParameters('video.frame_extract', options), { timestamp: options.timestamp });
  }
});

test('末帧浮点贴边严格小于时长，真正越界仍由客户端拒绝', async t => {
  for (const pts of [2, 2 + Number.EPSILON * 2]) {
    const options = await serverFrame(t, [0, pts], 0, 2);
    assert.ok(options.timestamp < 2 && options.timestamp >= 2 - 1e-6);
    await editParameters('video.frame_extract', options);
  }
  const invalid = await serverFrame(t, [0, 2.1], 0, 2);
  await assert.rejects(editParameters('video.frame_extract', invalid), /时长内/);
});
