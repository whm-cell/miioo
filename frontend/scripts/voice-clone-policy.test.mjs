import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTestViteServer } from './lib/create-test-vite-server.mjs';
import { offlineSession } from './lib/mio-offline-session.mjs';
import { hookFixture, flush } from './lib/workbench-hook-harness.mjs';
import { getClonePresentation, validateRecording, VOICE_PREVIEW_TEXT } from '../src/utils/VoiceClonePolicy.js';
import { buildDubbingVoiceModify } from '../src/utils/DubbingVoiceSettings.js';
import { recordingToWave } from '../src/utils/RecordingWave.js';
test('录音时长和文件大小边界', () => {
  assert.throws(() => validateRecording(9.99, 100));
  assert.throws(() => validateRecording(301, 100));
  assert.throws(() => validateRecording(20, 20000001));
  assert.doesNotThrow(() => validateRecording(300, 19200044));
  const limits = { sampleMinSeconds: 12, sampleMaxSeconds: 45, sampleMaxBytes: 900000 };
  assert.throws(() => validateRecording(10, 640044, limits), /12 至 45/);
  assert.throws(() => validateRecording(14, 900001, limits), /大小/);
  assert.doesNotThrow(() => validateRecording(12, 768044, limits));
});
test('终态不显示无限生成，未知结果不自动重试收费', () => {
  for (const cloneStatus of ['failed', 'expired', 'canceled', 'unknown']) assert.equal(getClonePresentation({ cloneStatus }).waiting, false);
  assert.equal(getClonePresentation({ cloneStatus: 'pending' }).waiting, true);
  for (const cloneStatus of ['queued', 'submitted', 'materializing']) assert.equal(getClonePresentation({ cloneStatus }).waiting, true);
  assert.equal(getClonePresentation({ cloneStatus: 'failed', errorCode: 'AUDIO_SUBMIT_UNKNOWN' }).label, '结果待确认');
  assert.equal(getClonePresentation({ generationError: 'timeout', uncertain: true }).label, '结果待确认');
});
test('效果仅在工作台型号显式声明后按范围映射', () => {
  assert.equal(buildDubbingVoiceModify({}), undefined);
  const input = { toneValues: { brightness: 200, softness: -3 }, selectedEffects: ['echo', 'telephone'] };
  assert.equal(buildDubbingVoiceModify(input), undefined);
  const range = { min: -100, max: 100 };
  const spec = { pitch: range, intensity: range, soundEffects: ['spacious_echo', 'lofi_telephone'] };
  assert.deepEqual(buildDubbingVoiceModify(input, spec), { pitch: 100, intensity: -3, soundEffects: 'lofi_telephone' });
  assert.ok(VOICE_PREVIEW_TEXT.length < 1000);
});

function useDecodedSample(t, duration = 10) {
  let closed = false;
  const previousAudio = globalThis.AudioContext;
  const previousOffline = globalThis.OfflineAudioContext;
  t.after(() => {
    if (previousAudio) globalThis.AudioContext = previousAudio;
    else delete globalThis.AudioContext;
    if (previousOffline) globalThis.OfflineAudioContext = previousOffline;
    else delete globalThis.OfflineAudioContext;
  });
  globalThis.AudioContext = class {
    async decodeAudioData() { return { duration }; }
    async close() { closed = true; }
  };
  globalThis.OfflineAudioContext = class {
    constructor(channels, length, sampleRate) {
      assert.equal(channels, 1);
      this.audio = { length, sampleRate, duration: length / sampleRate, numberOfChannels: channels, getChannelData: () => new Float32Array(length).fill(0.5) };
    }
    createBufferSource() { return { connect() {}, start() {} }; }
    async startRendering() { return this.audio; }
  };
  return () => closed;
}

test('转码输出真实32kHz单声道16-bit WAV，并释放解码上下文', async (t) => {
  const closed = useDecodedSample(t);
  const file = await recordingToWave(new Blob(['sample']));
  const bytes = await file.arrayBuffer();
  const view = new DataView(bytes);
  assert.equal(new TextDecoder().decode(bytes.slice(0, 4)), 'RIFF');
  assert.equal(view.getUint16(22, true), 1);
  assert.equal(view.getUint32(24, true), 32000);
  assert.equal(view.getUint16(34, true), 16);
  assert.equal(file.size, 640044);
  assert.equal(file.type, 'audio/wav');
  assert.equal(closed(), true);
});

test('录音仅用可接收 WAV 的克隆型号，授权后直传确认并按一次统一任务回执更新', async t => {
  useDecodedSample(t);
  const server = await createTestViteServer({
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] }, appType: 'custom',
  });
  t.after(() => server.close());
  const { setAuthSession } = await server.ssrLoadModule('/src/api/request.js');
  const parameters = { allowedSampleTypes: ['audio/wav'], sampleMinSeconds: 10, sampleMaxSeconds: 300, sampleMaxBytes: 20000000 };
  const modelRef = 'onelink:model:' + crypto.randomUUID();
  const assetId = crypto.randomUUID(), voiceRef = crypto.randomUUID();
  const calls = [];
  const uploadUrl = 'https://upload.invalid/sample';
  let phase = 'accepted';
  offlineSession(t, setAuthSession, async (url, options) => {
    calls.push({ url, ...options });
    if (url === '/api/v1/audio/models?operation=clone') return Response.json({ items: [
      { modelRef: 'mp3-only', name: '仅 MP3', parameters: { ...parameters, allowedSampleTypes: ['audio/mpeg'] } },
      { modelRef, name: '可录音', parameters },
    ] });
    if (url === '/api/v1/assets/uploads') return Response.json({ assetId, uploadUrl, uploadHeaders: { 'Content-Type': 'audio/wav' } });
    if (url === uploadUrl) {
      if (phase === 'switch') setAuthSession({ userId: 'next', sessionId: 'next' });
      return new Response(null, { status: phase === 'uploadFailed' ? 503 : 200 });
    }
    if (url === '/api/v1/assets/' + assetId + '/complete') return Response.json({ assetId, status: 'ready' });
    assert.equal(url, '/api/v1/audio/voices/clone');
    if (phase === 'rejected') return Response.json({ error: { code: 'AUDIO_CONCURRENCY_LIMIT' } }, { status: 429 });
    if (phase === 'unknown') throw new TypeError('network disconnected');
    return Response.json({ jobId: crypto.randomUUID(), kind: 'clone', status: 'queued', voiceRef }, { status: 202 });
  });
  const { apiListVoiceCloneModels } = await server.ssrLoadModule('/src/api/voices.js');
  const { useCustomVoiceStore: store } = await server.ssrLoadModule('/src/stores/customVoiceStore.js');
  const { useToastStore } = await server.ssrLoadModule('/src/stores/toastStore.js');
  t.after(() => useToastStore.getState().hideToast());
  assert.deepEqual(await apiListVoiceCloneModels(), [{ value: modelRef, label: '可录音', parameters }]);
  const input = { name: '我的声音', notes: '第一条', tags: ['影视配音'], scriptId: 'S10', modelRef, parameters,
    audio: new Blob(['sample']), sampleAuthorization: true };
  const latest = () => store.getState().jobs[0];
  await store.getState().submit({ ...input, sampleAuthorization: false });
  assert.match(latest().error, /授权/);
  assert.equal(calls.length, 1);
  await store.getState().submit(input);
  assert.deepEqual(calls.slice(1).map(call => [call.method, call.url]), [
    ['POST', '/api/v1/assets/uploads'], ['PUT', uploadUrl],
    ['POST', '/api/v1/assets/' + assetId + '/complete'], ['POST', '/api/v1/audio/voices/clone'],
  ]);
  assert.equal(calls[2].credentials, 'omit');
  assert.equal(calls[2].body.type, 'audio/wav');
  assert.equal(calls[2].body.size, 640044);
  assert.deepEqual(JSON.parse(calls[4].body), {
    requestId: latest().id, modelRef, sampleAssetId: assetId, sampleAuthorization: true, name: input.name,
    scriptId: 'S10', scriptVersion: 'recording_zh_v1', previewTextVersion: 'voice_preview_zh_v1', tags: input.tags, notes: input.notes,
  });
  assert.equal(latest().voiceRef, voiceRef);
  assert.equal(latest().cloneStatus, 'queued');
  assert.equal(latest().submitting, false);
  store.getState().remove(voiceRef);
  assert.equal(store.getState().jobs.length, 1);
  for (phase of ['uploadFailed', 'rejected', 'unknown']) {
    await store.getState().submit(input);
    assert.equal(latest().uncertain, phase === 'unknown');
    assert.ok(latest().error);
  }
  phase = 'switch';
  await store.getState().submit(input);
  assert.equal(store.getState().jobs.length, 0);
  assert.equal(calls.at(-1).url, uploadUrl);
  assert.equal(calls.filter(call => call.url === '/api/v1/audio/voices/clone').length, 3);
});

test('录音步骤用所选克隆引用和对应脚本编号，只在授权按钮点击时转交一次样本', async t => {
  const sent = [];
  const parameters = { sampleMinSeconds: 10, sampleMaxSeconds: 300 };
  let now = 0;
  class SampleRecorder {
    start() { this.state = 'recording'; }
    stop() {
      this.state = 'inactive';
      this.ondataavailable({ data: new Blob(['sample']) });
      this.onstop();
    }
  }
  const step = await hookFixture('../../src/components/creation/CreationVoiceRecordingStep.jsx', 'CreationVoiceRecordingStep', {
    element: (type, props, ...children) => ({ type, props, children }), Fragment: 'fragment',
    ModelSelector: 'selector', Button: 'button', micIcon: '', switchIcon: '',
    apiListVoiceCloneModels: async () => [{ value: 'first', parameters }, { value: 'chosen', parameters }],
    navigator: { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [] }) } },
    window: { MediaRecorder: SampleRecorder }, MediaRecorder: SampleRecorder, MAX_RECORDING_BYTES: 20000000,
    performance: { now: () => now }, setInterval() {}, clearInterval() {},
    URL: { createObjectURL: () => 'blob:sample', revokeObjectURL() {} },
  });
  t.after(() => step.unmount());
  const nodes = node => node && typeof node === 'object' ? [node, ...node.children.flat().flatMap(nodes)] : [];
  const controls = () => nodes(step.render({ metadata: { name: '样本', tags: [] }, onGenerate: value => sent.push(value) }));
  const mic = () => controls().find(node => node.props?.['aria-label']?.endsWith('录音')).props;
  assert.equal(mic().disabled, true);
  await flush();
  controls().find(node => node.type === 'selector').props.onChange('chosen');
  controls().find(node => node.children.includes('换一个')).props.onClick();
  await mic().onClick();
  now = 11000;
  await mic().onClick();
  assert.equal(sent.length, 0);
  const authorize = controls().find(node => node.children.includes('授权使用录音并生成音色')).props;
  assert.equal(authorize.disabled, false);
  authorize.onClick();
  authorize.onClick();
  assert.equal(sent.length, 1);
  assert.deepEqual([sent[0].sampleAuthorization, sent[0].scriptId, sent[0].modelRef], [true, 'S02', 'chosen']);
});

test('我的音色按 voiceRef 去重并只在目录就绪后允许选择和试听', async t => {
  const jobs = [{ id: 'request', voiceRef: 'mine', name: '我的声音', cloneStatus: 'queued', tags: [] }];
  const apiVoice = { voiceRef: 'mine', name: '我的声音', is_custom: true, generationAvailable: false,
    clone_status: 'pending', source: 'voice_cloning' };
  let tick;
  const modal = await hookFixture('../../src/components/creation/CreationDubbingVoiceModal.jsx', 'AccountDubbingVoiceModal', {
    element: (type, props, ...children) => ({ type, props, children }), document: {}, createPortal: value => value,
    getAuthSessionGeneration: () => 1, useCustomVoiceStore: select => select({ jobs }),
    getLanguageFilterOptions: value => value, stopVoicePreview() {}, getClonePresentation,
    apiGetOfficialVoices: async () => ({ items: [] }), apiGetCustomVoices: async () => [apiVoice],
    canUseDubbingVoice: voice => voice.generationAvailable, setInterval: callback => { tick = callback; }, clearInterval() {},
    ...Object.fromEntries(['Button', 'Checkbox', 'DubbingVoiceCard', 'DubbingVoiceFilters', 'ListLoading'].map(name => [name, name])),
  });
  t.after(() => modal.unmount());
  const nodes = node => node && typeof node === 'object' ? [node, ...node.children.flat().flatMap(nodes)] : [];
  const render = () => nodes(modal.render({ modelRef: 'tts' }));
  render().find(node => node.children.includes('我的音色')).props.onClick();
  render();
  await flush();
  const cards = () => render().filter(node => node.type === 'DubbingVoiceCard').map(node => node.props.voice);
  assert.deepEqual(cards().map(card => [card.id, card.unavailable]), [['mine', true]]);
  Object.assign(apiVoice, { generationAvailable: true, clone_status: 'ready', previewAssetId: 'preview' });
  tick();
  await flush();
  assert.deepEqual(cards().map(card => [card.id, card.unavailable, card.previewAssetId]), [['mine', false, 'preview']]);
  const custom = nodes(modal.render({ modelRef: 'custom:voice' }));
  assert.ok(!custom.some(node => node.children.some(text => typeof text === 'string' && text.includes('＋ '))));
});

test('计时器延迟仅截掉自动停止后多录的尾部，手动录音仍校验上限', async t => {
  useDecodedSample(t, 12.08);
  const limits = { sampleMinSeconds: 10, sampleMaxSeconds: 12, sampleMaxBytes: 900000 };
  const blob = new Blob(['sample']);
  const file = await recordingToWave(blob, limits, 12);
  assert.equal(file.size, 44 + 12 * 32000 * 2);
  await assert.rejects(recordingToWave(blob, limits), /10 至 12/);
});
