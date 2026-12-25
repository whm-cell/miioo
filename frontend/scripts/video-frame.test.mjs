import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import vm from 'node:vm';
import { ALL_FORMATS, BlobSource, EncodedPacketSink, Input, VideoSampleSink } from 'mediabunny';
import { editParameters } from '../src/api/CreationMediaEdit.js';
import { orderedFrameTimes, frameAtTime } from '../src/components/video-edit/FrameIndex.js';
import { flush, hookFixture } from './lib/workbench-hook-harness.mjs';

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

async function openWorker(bindings) {
  const messages = [];
  const self = { VideoDecoder() {}, OffscreenCanvas() {}, postMessage: data => messages.push(data) };
  const source = await readFile(new URL('../src/components/video-edit/FrameDecoderWorker.js', import.meta.url), 'utf8');
  const context = vm.createContext({
    self, URL, ALL_FORMATS, orderedFrameTimes, EncodedPacketSink, VideoSampleSink,
    toVideoMediaUrl: url => url, ...bindings,
  });
  vm.runInContext(source.replace(/^import .*;\n/gm, ''), context);
  await self.onmessage({ data: { type: 'open', url: 'https://example.com/video.mp4' } });
  assert.equal(messages[0].type, 'ready', messages[0].message);
  return { self, messages, ready: messages[0] };
}

// Drive the real save hook with the worker's timeline. Node has no browser canvas.
async function saveFrame(ready, index) {
  let worker, notice, options;
  const hook = await hookFixture('../../src/components/video-edit/useFrameSelection.js', 'useFrameSelection', {
    document: { baseURI: 'https://example.com/' }, frameAtTime,
    showGlobalToast: message => { notice = message; },
    Worker: class { constructor() { worker = this; } postMessage() {} terminate() {} },
  });
  const render = () => hook.render('/video.mp4', { current: null }, {
    serverExport: true,
    onExport: (_blob, selected, timestamp, duration) => { options = { selected, timestamp, duration }; },
  });
  try {
    render();
    worker.onmessage({ data: ready });
    render().select(index);
    worker.onmessage({ data: { type: 'frame', id: 1, bitmap: { close() {} } } });
    render().exportFrame();
    await flush();
    if (notice) {
      assert.equal(options, undefined);
      throw new Error(notice);
    }
    assert.equal(options.selected, index);
    return await editParameters('video.frame_extract', options);
  } finally {
    hook.unmount();
  }
}

function mockTimeline(times, audioStarts, videoEnd, sampled = []) {
  const video = {
    isVideoTrack: () => true, canDecode: async () => true, start: times[0],
    computeDuration: async () => {
      if (videoEnd instanceof Error) throw videoEnd;
      return videoEnd;
    },
  };
  const audio = audioStarts.map(start => ({ isVideoTrack: () => false, isAudioTrack: () => true, start }));
  const subtitle = { isVideoTrack: () => false, isAudioTrack: () => false, start: -10 };
  const tracks = [subtitle, video, ...audio];
  return openWorker({
    createFrameMediaSource: async () => ({}),
    Input: class {
      async getPrimaryVideoTrack() { return video; }
      async getTracks() { return tracks; }
      async getFirstTimestamp(selected = tracks) { return Math.min(...selected.map(track => track.start)); }
      async computeDuration() { return 12; }
      dispose() {}
    },
    EncodedPacketSink: class { *packets() { for (const timestamp of times) yield { timestamp }; } },
    VideoSampleSink: class {
      async getSample(time) {
        sampled.push(time);
        return { displayWidth: 160, displayHeight: 90, draw() {}, close() {} };
      }
    },
    OffscreenCanvas: class { getContext() { return {}; } async convertToBlob() { return 'original'; } },
    createImageBitmap: async () => ({}),
  });
}

for (const [label, times, audioStarts, start] of [
  ['AAC 1024', [0, 1], [-1024 / 32000], 0],
  ['AAC 2112', [0, 1], [-2112 / 48000], 0],
  ['MP3', [0, 1], [-1105 / 44100], 0],
  ['Opus', [0, 1], [-312 / 48000], 0],
  ['多音轨预滚', [0, 1], [0.2, -0.032, -0.044], 0],
  ['视频微偏起步', [0.04, 1], [-0.032], 0],
  ['忽略更早的字幕，保留音视频正起点', [4.5, 4.75], [4], 4],
  ['保留真实负视频时间轴', [-0.3, -0.1], [-0.2], -0.3],
]) {
  test('选帧按展示起点换算并以视频轨结束为界 · ' + label, async () => {
    const end = times.at(-1) + 0.1;
    const { ready } = await mockTimeline(times, audioStarts, end);
    assert.deepEqual(ready.times, times);
    assert.equal(ready.firstTimestamp, start);
    assert.equal(ready.duration, end - start);
    assert.deepEqual(await saveFrame(ready, 0), { timestamp: times[0] - start });
    assert.deepEqual(await saveFrame(ready, 1), { timestamp: times[1] - start });
  });
}

test('视频轨时长不可读时拒绝服务端保存，预览与下载仍取原始 PTS', async () => {
  const sampled = [];
  const { self, ready, messages } = await mockTimeline([4.5, 4.75], [4], new Error('duration'), sampled);
  await self.onmessage({ data: { type: 'seek', index: 1, id: 1 } });
  await flush();
  assert.equal(messages[1].type, 'frame');
  await self.onmessage({ data: { type: 'export', purpose: 'download', index: 1, originalUrl: 'https://example.com/source.mp4' } });
  assert.equal(messages[2].blob, 'original');
  assert.deepEqual(sampled, [4.75, 4.75]);
  await assert.rejects(saveFrame(ready, 1), /视频时间信息/);
});

test('末帧只容忍浮点贴边，拒绝真实越界', async () => {
  const ready = { type: 'ready', times: [0, 2 + 2 * Number.EPSILON], firstTimestamp: 0, duration: 2 };
  assert.deepEqual(await saveFrame(ready, 1), { timestamp: 2 - 1e-6 });
  await assert.rejects(saveFrame({ ...ready, times: [0, 2.1] }, 1), /视频时长内/);
});

function frameHash(path, seek, filter) {
  const jpeg = execFileSync('ffmpeg', [
    '-nostdin', '-v', 'error', ...seek, '-i', path, '-map', '0:V:0', '-an',
    '-vf', filter + 'scale=160:round(160/dar),setsar=1',
    '-frames:v', '1', '-q:v', '2', '-c:v', 'mjpeg', '-f', 'image2pipe', 'pipe:1',
  ]);
  assert.ok(jpeg.length > 0);
  return createHash('sha256').update(jpeg).digest('hex');
}

for (const [label, fps, sampleRate, audioSeconds, origin] of [
  ['24 fps / 32 kHz AAC', 24, 32000, 1, 0],
  ['60 fps / 48 kHz AAC', 60, 48000, 1, 0],
  ['60 fps / 音轨延长 1 秒', 60, 48000, 2, 0],
  ['无音频，视频从 4 秒开始', 24, 0, 0, 4],
]) {
  test('真实 MP4 经选帧和 single 抽出的首、中、尾帧与帧号一致 · ' + label, async t => {
    const dir = await mkdtemp(join(tmpdir(), 'video-frame-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const path = join(dir, 'source.mp4');
    // Change luma every frame so a one-frame error cannot hide in a static scene.
    execFileSync('ffmpeg', [
      '-nostdin', '-v', 'error', '-f', 'lavfi', '-i',
      `color=s=160x90:r=${fps}:d=1,geq=lum='30+mod(N*7,200)':cb=128:cr=128`,
      ...(sampleRate ? ['-f', 'lavfi', '-i', `anullsrc=r=${sampleRate}:cl=stereo:d=${audioSeconds}`, '-c:a', 'aac'] : []),
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-output_ts_offset', String(origin), path,
    ]);
    const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(new Blob([await readFile(path)])) });
    t.after(() => input.dispose());
    const track = await input.getPrimaryVideoTrack();
    // Only the browser's decoder capability check is unavailable in Node.
    track.canDecode = async () => true;
    if (sampleRate) assert.ok(await input.getFirstTimestamp() < 0, '夹具必须包含真实音频预滚');
    if (audioSeconds > 1) assert.ok(await input.computeDuration() > 1.9);
    const { ready } = await openWorker({
      createFrameMediaSource: async () => input.source,
      Input: class { constructor() { return input; } },
    });
    assert.equal(ready.firstTimestamp, origin);
    assert.equal(ready.times[0], origin);
    assert.equal(ready.times.length, fps);
    assert.ok(Math.abs(ready.duration - 1) < 1e-6, String(ready.duration));
    for (const k of [0, fps / 2, fps - 1]) {
      const { timestamp } = await saveFrame(ready, k);
      const actual = frameHash(path, ['-ss', timestamp.toFixed(6), '-noaccurate_seek'],
        'tpad=stop_mode=clone:stop=-1,fps=1:start_time=0:round=up,');
      const reference = frameHash(path, [], `select='eq(n,${k})',`);
      assert.equal(actual, reference, `第 ${k + 1} 帧，提交时间 ${timestamp} 秒`);
    }
  });
}
