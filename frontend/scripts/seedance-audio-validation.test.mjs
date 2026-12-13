import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import test from 'node:test';
import { readMediaDuration } from '../src/utils/ReadMediaDuration.js';
import {
  getSeedanceAudioFormat,
  validateSeedance20AudioReferences,
} from '../src/utils/SeedanceAudioValidation.js';
import { resolveVideoGenerationMode } from '../src/utils/videoModelCapabilities.js';

const SEEDANCE_25 = {
  maxAudios: 10, maxInputs: 16, requiresVisual: false,
  minDurationMs: 2000, maxDurationMs: 15000, contentTypes: ['audio/mpeg', 'audio/wav'],
};
const SEEDANCE_20 = { ...SEEDANCE_25, maxAudios: 3, maxInputs: 15, requiresVisual: true, maxTotalDurationMs: 15000 };
const audio = (overrides = {}) => ({ name: 'voice.mp3', size: 1024, duration: 5, ...overrides });

test('MP3、WAV 均通过格式校验', async () => {
  const mp3 = await validateSeedance20AudioReferences([audio({ name: 'a.mp3' })], SEEDANCE_20);
  const wav = await validateSeedance20AudioReferences([audio({ name: 'a.wav', type: 'audio/x-wav' })], SEEDANCE_20);
  assert.equal(mp3.ok, true);
  assert.equal(wav.ok, true);
});

test('同一资产改名不改变真实音频格式，只有缺少具体 MIME 才使用扩展名', async () => {
  for (const name of ['对白.v2', '对白.2026', '对白.WAV']) {
    const item = audio({ name, type: 'audio/mpeg' });
    assert.equal(getSeedanceAudioFormat(item), 'mp3');
    assert.equal((await validateSeedance20AudioReferences([item], SEEDANCE_25)).ok, true);
  }
  const disguised = audio({ name: '对白.mp3', contentType: 'audio/aac', type: 'audio/mpeg' });
  assert.equal(getSeedanceAudioFormat(disguised), 'aac');
  assert.equal((await validateSeedance20AudioReferences([disguised], SEEDANCE_25)).ok, false);
  for (const type of [undefined, 'audio', 'audio/*']) {
    assert.equal(getSeedanceAudioFormat({ name: '对白.WAV', type }), 'wav');
  }
});

test('AAC、MP4 等格式被拒绝', async () => {
  for (const name of ['a.aac', 'a.mp4', 'a.m4a']) {
    const result = await validateSeedance20AudioReferences([audio({ name })], SEEDANCE_20);
    assert.equal(result.ok, false, `${name} 应被拒绝`);
    assert.equal(result.message, '参考音频仅支持 MP3、WAV 格式');
  }
});

test('单段时长边界 2 秒、15 秒通过，越界被拒绝', async () => {
  assert.equal((await validateSeedance20AudioReferences([audio({ duration: 2 })], SEEDANCE_20)).ok, true);
  assert.equal((await validateSeedance20AudioReferences([audio({ duration: 15 })], SEEDANCE_20)).ok, true);
  assert.equal((await validateSeedance20AudioReferences([audio({ duration: 1.9 })], SEEDANCE_20)).message, '参考音频单段时长需在 2 到 15 秒之间');
  assert.equal((await validateSeedance20AudioReferences([audio({ duration: 15.1 })], SEEDANCE_20)).message, '参考音频单段时长需在 2 到 15 秒之间');
});

test('最多 3 段，第 4 段被拒绝', async () => {
  const three = await validateSeedance20AudioReferences(
    [audio({ duration: 5 }), audio({ duration: 5 }), audio({ duration: 5 })], SEEDANCE_20,
  );
  assert.equal(three.ok, true);
  const four = await validateSeedance20AudioReferences(
    [audio({ duration: 3 }), audio({ duration: 3 }), audio({ duration: 3 }), audio({ duration: 3 })], SEEDANCE_20,
  );
  assert.equal(four.message, '参考音频最多支持 3 段');
});

test('多段合计不超过 15 秒，超出被拒绝', async () => {
  const ok = await validateSeedance20AudioReferences([audio({ duration: 7 }), audio({ duration: 8 })], SEEDANCE_20);
  assert.equal(ok.ok, true);
  assert.equal(ok.totalSeconds, 15);
  const over = await validateSeedance20AudioReferences([audio({ duration: 8 }), audio({ duration: 8 })], SEEDANCE_20);
  assert.equal(over.message, '参考音频合计时长不能超过 15 秒');
});

test('参考音频沿用统一素材大小检查，单型号时长规则不另设 15 MiB 上限', async () => {
  for (const size of [15 * 1024 * 1024, 15 * 1024 * 1024 + 1]) {
    assert.equal((await validateSeedance20AudioReferences([audio({ size })], SEEDANCE_20)).ok, true);
    assert.equal((await validateSeedance20AudioReferences([audio({ size, duration: 16 })], SEEDANCE_20)).ok, false);
  }
});

const unreadable = {
  ok: false, message: '无法读取参考音频时长，请重新上传或更换音频文件', totalSeconds: 0, unverified: 1,
};

// 只替代 Node 缺少的媒体元素，探测、资源释放与校验都走生产函数。
function installMediaElement(t) {
  const elements = [];
  globalThis.document = {
    createElement(type) {
      const media = {
        type,
        removeAttribute(name) { delete this[name]; },
        load() { this.released = true; },
      };
      elements.push(media);
      return media;
    },
  };
  t.after(() => { delete globalThis.document; });
  return elements;
}

test('2.0 合计时长一旦超限立即拒绝，不探测后续音频', async (t) => {
  const elements = installMediaElement(t);
  const refs = [audio({ duration: 8 }), audio({ duration: 8 }), { url: '/unprobed' }];
  const result = await validateSeedance20AudioReferences(refs, SEEDANCE_20);
  assert.equal(elements.length, 0);
  assert.equal(result.message, '参考音频合计时长不能超过 15 秒');
});

test('无 DOM 或无可用媒体地址时，受限音频无法确认时长就拦截', async () => {
  assert.equal(await readMediaDuration('/remote.mp3', 'audio'), null);
  for (const item of [{ url: '/remote.mp3' }, { name: 'missing.mp3' }]) {
    assert.deepEqual(await validateSeedance20AudioReferences([item], SEEDANCE_20), unreadable);
  }
});

test('已有秒数或毫秒元数据和无约束的自定义音频均不探测 URL', async (t) => {
  const elements = installMediaElement(t);
  const refs = [{ duration: 5 }, { durationSeconds: 8 }, { duration_ms: 2000 }]
    .map(item => ({ ...item, url: '/remote.mp3' }));
  assert.equal((await validateSeedance20AudioReferences(refs, SEEDANCE_20)).totalSeconds, 15);
  assert.match((await validateSeedance20AudioReferences([{ durationSeconds: 17 }], SEEDANCE_25)).message, /单段时长/);
  assert.equal((await validateSeedance20AudioReferences([{ url: '/remote.mp3' }], undefined)).ok, true);
  assert.equal(elements.length, 0);
});

test('恢复的音频按真实 URL 只读取一次，时长超限拦截且不写回素材', async (t) => {
  const elements = installMediaElement(t);
  const revoke = t.mock.method(URL, 'revokeObjectURL');
  for (const key of ['url', 'fileUrl', 'originalUrl', 'audioUrl']) {
    const item = Object.freeze({ [key]: '/remote.mp3?sign=local' });
    const pending = validateSeedance20AudioReferences([item], SEEDANCE_25);
    const media = elements.at(-1);
    assert.equal(media.type, 'audio');
    assert.equal(media.src, item[key]);
    assert.equal(media.preload, 'metadata');
    media.duration = 17;
    media.onloadedmetadata();
    assert.equal((await pending).message, '参考音频单段时长需在 2 到 15 秒之间');
    assert.equal(media.src, undefined);
  }
  assert.equal(elements.length, 4);
  assert.equal(revoke.mock.callCount(), 0);
});

test('URL 探测失败立即拦截，不重试或继续读取下一段', async (t) => {
  const elements = installMediaElement(t);
  const pending = validateSeedance20AudioReferences([{ url: '/broken' }, { url: '/next' }], SEEDANCE_25);
  elements[0].onerror();
  assert.deepEqual(await pending, unreadable);
  assert.equal(elements.length, 1);
});

test('本地 File 读取后释放对象 URL，Blob 读取取消同样释放', async (t) => {
  const elements = installMediaElement(t);
  const revoke = t.mock.method(URL, 'revokeObjectURL');
  const file = new File(['audio'], 'voice.mp3', { type: 'audio/mpeg' });
  const pending = validateSeedance20AudioReferences([file], SEEDANCE_25);
  const fileUrl = elements[0].src;
  assert.match(fileUrl, /^blob:/);
  elements[0].duration = 5;
  elements[0].onloadedmetadata();
  assert.equal((await pending).totalSeconds, 5);
  const controller = new AbortController();
  const reading = readMediaDuration(new Blob(['video']), 'video', { signal: controller.signal });
  const blobUrl = elements[1].src;
  controller.abort();
  assert.equal(await reading, null);
  assert.deepEqual(revoke.mock.calls.map(call => call.arguments[0]), [fileUrl, blobUrl]);
});

test('取消时立即释放媒体并退出校验，不返回无法读取提示或探测下一段', async (t) => {
  const elements = installMediaElement(t);
  const controller = new AbortController();
  const { signal } = controller;
  const items = [{ url: '/slow' }, { url: '/next' }];
  const pending = validateSeedance20AudioReferences(items, SEEDANCE_20, { signal });
  controller.abort();
  assert.equal(await pending, undefined);
  assert.equal(elements[0].released, true);
  assert.equal(elements[0].src, undefined);
  assert.equal(elements[0].onloadedmetadata, null);
  assert.equal(elements[0].onerror, null);
  assert.equal(getEventListeners(signal, 'abort').length, 0);
  assert.equal(await validateSeedance20AudioReferences(items, SEEDANCE_20, { signal }), undefined);
  assert.equal(elements.length, 1);
});

test('duration_ms 元数据按毫秒换算校验时长', async () => {
  const tooShort = await validateSeedance20AudioReferences([{ name: 'a.mp3', duration_ms: 1500 }], SEEDANCE_20);
  assert.equal(tooShort.message, '参考音频单段时长需在 2 到 15 秒之间');
  const ok = await validateSeedance20AudioReferences([{ name: 'a.mp3', duration_ms: 5000 }], SEEDANCE_20);
  assert.equal(ok.ok, true);
});

test('没有下发参考音频约束的自定义模型不套用 OneLink 限制', async () => {
  const result = await validateSeedance20AudioReferences(
    [audio({ duration: 60 }), audio({ duration: 60 }), audio({ duration: 60 }), audio({ duration: 60 })],
    undefined,
  );
  assert.equal(result.ok, true);
});

test('2.5 校验单段时长，未声明合计上限时允许总计超过 15 秒', async () => {
  assert.equal((await validateSeedance20AudioReferences([audio({ duration: 16 })], SEEDANCE_25)).ok, false);
  const result = await validateSeedance20AudioReferences([audio({ duration: 8 }), audio({ duration: 9 })], SEEDANCE_25);
  assert.equal(result.ok, true);
  assert.equal(result.totalSeconds, 17);
});

test('格式、段数、单段和总时长使用当前能力数值', async () => {
  const limits = { ...SEEDANCE_20, contentTypes: ['audio/wav'], minDurationMs: 500, maxDurationMs: 3000,
    maxTotalDurationMs: 4000, maxAudios: 2 };
  const wav = duration => audio({ name: 'a.wav', duration });
  assert.equal((await validateSeedance20AudioReferences([wav(0.5), wav(3)], limits)).ok, true);
  assert.equal((await validateSeedance20AudioReferences([audio()], limits)).message, '参考音频仅支持 WAV 格式');
  assert.match((await validateSeedance20AudioReferences([wav(0.4)], limits)).message, /0.5 到 3 秒/);
  assert.match((await validateSeedance20AudioReferences([wav(2), wav(3)], limits)).message, /不能超过 4 秒/);
  assert.match((await validateSeedance20AudioReferences([wav(1), wav(1), wav(1)], limits)).message, /最多支持 2 段/);
});

test('seedance 2.0 音频不能作为唯一参考素材', () => {
  const result = resolveVideoGenerationMode({
    capabilities: { supported_generation_modes: ['full'], modesByMode: {
      full: { maxAudios: 3, maxInputs: 15, referenceAudioRequiresVisual: true },
    } },
    referenceMode: 'all',
    imageCount: 0,
    videoCount: 0,
    audioCount: 1,
  });
  assert.equal(result.ok, false);
  assert.match(result.message, /不能单独使用音频/);
});
