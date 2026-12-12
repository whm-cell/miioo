import assert from 'node:assert/strict';
import test from 'node:test';
import {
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

test('缺少时长元数据的远程素材不误拦截，仅记录未校验数量', async () => {
  const result = await validateSeedance20AudioReferences(
    [{ name: 'remote.mp3', url: '/uploads/remote.mp3' }], SEEDANCE_20,
  );
  assert.equal(result.ok, true);
  assert.equal(result.unverified, 1);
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
