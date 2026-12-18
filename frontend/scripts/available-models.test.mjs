import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { hookFixture } from './lib/workbench-hook-harness.mjs';
import { OUTPAINT_SCENE } from '../src/utils/MediaEditPolicy.js';
import { videoUpscaleOptions } from '../src/utils/VideoUpscale.js';
import { apiGetProviderModels, getModelAvailability, getUsageDefaultEntry, hasChatContextWindow, resolveEffectiveDefaultModel } from '../src/api/config.js';
import { groupProviderModelOptions, toProviderModelOption } from '../src/utils/ProviderModelOptions.js';
const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const tick = () => new Promise(resolve => setImmediate(resolve));

test('按用途解析服务端生效的默认，缺失、无效或不可运行时保留条目但不选替代', () => {
  const first = { modelRef: 'image-first', image: { runnable: true } };
  const image = { modelRef: 'image-default', runnable: false, image: { runnable: true } };
  const video = { modelRef: 'video-default', runnable: true, video: { runnable: false } };
  const imageEntry = { usage: 'image', modelRef: image.modelRef, source: 'platform', effective: true };
  const videoEntry = { usage: 'video', modelRef: video.modelRef, source: 'user', effective: true };
  const items = [first, image, video];
  const defaults = [null, videoEntry, imageEntry];
  assert.strictEqual(getUsageDefaultEntry(defaults, 'image'), imageEntry);
  assert.equal(getUsageDefaultEntry({ image: imageEntry }, 'image'), undefined);
  assert.deepEqual(resolveEffectiveDefaultModel(items, defaults, 'image'), { model: image, defaultEntry: imageEntry });
  assert.deepEqual(resolveEffectiveDefaultModel(items, defaults, 'video'), { model: null, defaultEntry: videoEntry });
  assert.deepEqual(resolveEffectiveDefaultModel(items, defaults, 'chat'), { model: null, defaultEntry: null });
  assert.deepEqual(resolveEffectiveDefaultModel(items, undefined, 'image'), { model: null, defaultEntry: null });

  for (const entry of [
    { ...imageEntry, source: 'user', effective: false },
    { ...imageEntry, effective: 'true' },
    { ...imageEntry, modelRef: 'removed' },
    { ...imageEntry, modelRef: null },
  ]) {
    assert.deepEqual(resolveEffectiveDefaultModel(items, [entry], 'image'), { model: null, defaultEntry: entry });
  }
});

test('漫剧上下文窗口只接受 adaptation.metadata 中的正安全整数', () => {
  assert.equal(hasChatContextWindow(undefined), false);
  assert.equal(hasChatContextWindow({ contextWindow: 128_000 }), false);
  for (const value of [undefined, null, 0, -1, '128000', 24.5, Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal(hasChatContextWindow({ adaptation: { metadata: { contextWindow: value } } }), false);
  }
  assert.equal(hasChatContextWindow({ adaptation: { metadata: { contextWindow: 128_000 } } }), true);
});

test('选项按服务商 ID 分组并保持顺序，同名服务商和重复 raw ID 仍通过 modelRef 区分', () => {
  const oneLink = { modelRef: 'onelink:model:original', modelId: 'shared/model', name: '同一模型',
    providerId: 'one', providerName: 'OneLinkAI', providerKind: 'onelink', runnable: true };
  const custom = (providerId, modelKey) => ({ ...oneLink, modelRef: `custom:model:${modelKey}`,
    providerId, providerName: '同名的自定义服务商', providerKind: 'custom' });
  const customFirst = custom('custom-a', 'first');
  const customSecond = custom('custom-a', 'second');
  const customThird = custom('custom-b', 'third');
  const models = [oneLink, customFirst, customSecond, customThird];
  const options = models.map(toProviderModelOption);
  const single = options.slice(0, 1);
  assert.strictEqual(groupProviderModelOptions(single), single);
  assert.deepEqual(groupProviderModelOptions(options), [
    { id: 'one', label: 'OneLinkAI', options: [options[0]] },
    { id: 'custom-a', label: '同名的自定义服务商', options: [options[1], options[2]] },
    { id: 'custom-b', label: '同名的自定义服务商', options: [options[3]] },
  ]);
  assert.deepEqual(groupProviderModelOptions([options[1]]), [
    { id: 'custom-a', label: '同名的自定义服务商', options: [options[1]] },
  ]);
  const entry = { usage: 'chat', modelRef: customThird.modelRef, source: 'user', effective: true };
  assert.strictEqual(resolveEffectiveDefaultModel(models, [entry], 'chat').model, customThird);
});

test('可用目录按用途筛选，隔离乱序、失败、空列表、账号切换和卸载', async () => {
  let generation = 1, authenticated = true, slot = 0, notify;
  const calls = [], slots = [], effects = [];
  const source = read('src/hooks/useAvailableModels.js').replace(/^import .*;$/gm, '').replace('export function', 'function');
  const useState = initial => {
    const index = slot++;
    if (!(index in slots)) slots[index] = initial;
    return [slots[index], next => { slots[index] = typeof next === 'function' ? next(slots[index]) : next; }];
  };
  const useEffect = (callback, deps) => {
    const index = slot++;
    const previous = effects[index];
    if (previous && deps.every((dep, item) => Object.is(dep, previous.deps[item]))) return;
    previous?.cleanup?.();
    effects[index] = { deps, cleanup: callback() };
  };
  const useCallback = callback => {
    const index = slot++;
    return slots[index] ??= callback;
  };
  const useMemo = (compute, deps) => {
    const index = slot++;
    const previous = slots[index];
    if (!previous || deps.some((dep, offset) => !Object.is(dep, previous.deps[offset]))) {
      slots[index] = { deps, value: compute() };
    }
    return slots[index].value;
  };
  const hook = new Function('useCallback', 'useEffect', 'useMemo', 'useState', 'useSyncExternalStore', 'apiGetModels',
    'getModelAvailability', 'resolveEffectiveDefaultModel', 'getAuthSessionGeneration', 'hasAuthSession', 'subscribeModelConfig', source + '\nreturn useAvailableModels;')(
    useCallback, useEffect, useMemo, useState, (_subscribe, snapshot) => snapshot(),
    args => new Promise((resolve, reject) => calls.push({ args, resolve, reject })),
    getModelAvailability, resolveEffectiveDefaultModel, () => generation, () => authenticated,
    listener => { notify = listener; return () => { notify = undefined; }; });
  const render = (category = 'image', active = true) => { slot = 0; return hook(category, active); };
  const image = (modelId, runnable) => ({ modelId, modelRef: modelId, runnable: !runnable, image: { runnable } });
  const defaultImage = { usage: 'image', modelRef: 'new', source: 'platform', effective: true };
  const readyScenes = { 'image.inpaint': { available: true }, 'image.smart_upscale': { available: false, reason: 'SCENE_NOT_ENABLED' } };
  const disabledScenes = { 'image.inpaint': { available: false, reason: 'PROVIDER_DISABLED' } };

  assert.equal(render().loading, true);
  assert.deepEqual(render().scenes, {});
  notify(generation);
  render();
  assert.equal(calls[0].args.category, 'image');
  assert.equal(calls[0].args.signal.aborted, true);
  calls[1].resolve({ items: [image('first', true), image('new', true), image('off', false)], defaults: [defaultImage], scenes: readyScenes });
  await tick();
  calls[0].resolve({ items: [image('old', true)], defaults: [{ ...defaultImage, modelRef: 'old' }], scenes: disabledScenes });
  await tick();
  notify(generation - 1);
  const imageDirectory = render();
  assert.deepEqual(imageDirectory.models.map(model => model.modelId), ['first', 'new']);
  assert.equal(imageDirectory.defaultModel.modelRef, 'new');
  assert.strictEqual(imageDirectory.defaultInfo, defaultImage);
  assert.strictEqual(imageDirectory.scenes, readyScenes);
  assert.equal(calls.length, 2);

  notify(generation);
  assert.equal(render().loading, true);
  assert.equal(render().defaultModel, null);
  assert.deepEqual(render().scenes, {});
  calls[2].reject(new Error('offline'));
  await tick();
  assert.equal(render().error, 'offline');
  assert.equal(render().defaultInfo, null);
  assert.deepEqual(render().scenes, {});
  render().retry();
  render();
  calls[3].resolve({ items: [] });
  await tick();
  assert.deepEqual(render().models, []);
  assert.equal(render().defaultModel, null);
  assert.equal(render().defaultInfo, null);
  assert.equal(render().error, '');
  assert.deepEqual(render().scenes, {});

  render('video');
  const videoReady = { modelId: 'video-ready', modelRef: 'video-ready', runnable: false, video: { runnable: true } };
  const videoPending = { modelId: 'video-pending', modelRef: 'video-pending', runnable: true, video: { runnable: false } };
  const pendingDefault = { usage: 'video', modelRef: 'video-pending', source: 'user', effective: false, unavailableReason: 'ADAPTER_PENDING' };
  calls[4].resolve({ items: [videoReady, videoPending], defaults: [pendingDefault], scenes: disabledScenes });
  await tick();
  assert.deepEqual(render('video').models.map(model => model.modelId), ['video-ready']);
  assert.equal(render('video').defaultModel, null);
  assert.strictEqual(render('video').defaultInfo, pendingDefault);
  assert.strictEqual(render('video').scenes, disabledScenes);

  assert.equal(render('video', false).loading, false);
  assert.deepEqual(render('video', false).scenes, {});
  assert.equal(render('video').loading, true);
  assert.equal(render('video').defaultInfo, null);
  const platformVideo = { usage: 'video', modelRef: videoReady.modelRef, source: 'platform', effective: true };
  calls[5].resolve({ items: [videoReady], defaults: [platformVideo] });
  await tick();
  assert.strictEqual(render('video').defaultModel, videoReady);

  notify(generation);
  render('video');
  generation++;
  authenticated = false;
  assert.deepEqual(render('video').models, []);
  calls[6].resolve({ items: [videoReady], defaults: [platformVideo], scenes: readyScenes });
  await tick();
  const signedOut = render('video');
  assert.deepEqual(signedOut.models, []);
  assert.equal(signedOut.defaultModel, null);
  assert.equal(signedOut.defaultInfo, null);
  assert.deepEqual(signedOut.scenes, {});

  authenticated = true;
  render('video');
  for (const effect of effects) effect?.cleanup?.();
  assert.equal(calls[7].args.signal.aborted, true);
});

test('工作台图片目录透传同一份场景和模型状态', async () => {
  const directory = { models: [], defaultModel: null, scenes: {
    'image.inpaint': { available: true }, 'image.smart_upscale': { available: true, supportedSizes: ['3K', '4K'] },
    [OUTPAINT_SCENE]: { available: false, reason: 'SCENE_MODEL_UNAVAILABLE' },
  } };
  const reads = [];
  const hook = await hookFixture('../../src/components/creation/useWorkbenchModels.js', 'useWorkbenchModelDirectory', {
    useAssetSessionGeneration: () => 0,
    useMemo: compute => compute(),
    useAvailableModels(category, active) {
      reads.push([category, active]);
      return directory;
    },
  });
  assert.strictEqual(hook.render('image', true), directory);
  assert.deepEqual(reads, [['image', true]]);
  hook.unmount();
});
test('剧本发送守卫保留草稿，成功发送保持原有流程', async () => {
  const source = read('src/components/script/InputCard.jsx');
  const selection = source.slice(source.indexOf('  const model ='), source.indexOf('  const prevDisabledRef ='));
  const body = source.slice(source.indexOf('  const handleSend ='), source.indexOf('  const handleStop ='));
  const first = { modelRef: 'first' };
  const preferred = { modelRef: 'preferred' };
  const models = [first, preferred];
  const createSend = new Function('hasText', 'disabled', 'turnActive', 'modelsLoading', 'models', 'defaultModel',
    'selectedModel', 'text', 'onSend', 'setText', 'episodeCount', 'episodeDuration', selection + body + '\nreturn handleSend;');

  for (const [loading, selected, defaultModel, expected] of [
    [true, undefined, preferred, null],
    [false, undefined, null, null],
    [false, 'stale', null, null],
    [false, 'stale', preferred, 'preferred'],
    [false, 'first', preferred, 'first'],
  ]) {
    let text = '我的草稿';
    const calls = [];
    const send = createSend(true, false, false, loading, models, defaultModel, selected, text,
      async (...args) => { calls.push(args); }, value => { text = value; }, 1, 10);
    await send();
    assert.deepEqual(calls, expected ? [['我的草稿', expected, 1, 10]] : []);
    assert.equal(text, expected ? '' : '我的草稿');
  }
});
test('画布按钮和键盘发送守卫阻止不可用模型', () => {
  for (const path of ['src/components/canvas/CanvasCreationPanel.jsx', 'src/components/canvas/CanvasAudioCreationPanel.jsx']) {
    const source = read(path), start = source.indexOf('  const send =');
    const body = source.slice(start, source.indexOf(String.fromCharCode(10) + '  };', start) + 5);
    const send = new Function('modelAvailable', 'generating', 'submitting', 'composingRef', 'mediaSnapshotRef', body + '; return send;')(false, false, false, { current: false }, { current: {} });
    assert.doesNotThrow(() => send());
    assert.ok(source.includes('disabled={') && source.includes('!modelAvailable}'));
  }
});

const videoScenes = {
  'video.smart_upscale_1080p': { available: true },
  'video.smart_upscale_4k': { available: true },
};

test('超清只选可用且能升档的场景，按显示尺寸判定，不依赖浏览器读取的时长', () => {
  for (const [width, height, duration, enabled] of [
    [1280, 720, 0, ['1080p', '4k']],
    [1280, 720, -1, ['1080p', '4k']],
    [1280, 720, 1.98, ['1080p', '4k']],
    [1280, 720, 1.99, ['1080p', '4k']],
    [1280, 720, 2.98, ['1080p', '4k']],
    [1280, 720, 2.99, ['1080p', '4k']],
    [720, 1280, 15.01, ['1080p', '4k']],
    [720, 1280, 15.02, ['1080p', '4k']],
    [720, 1280, 30, ['1080p', '4k']],
    [1920, 800, 5, ['4k']],
    [1080, 1440, 5, ['4k']],
    [1600, 3840, 5, []],
    [2880, 2160, 5, []],
    [1280, 720, Infinity, ['1080p', '4k']],
    [1280, 720, NaN, ['1080p', '4k']],
    [1280, 720, undefined, ['1080p', '4k']],
    [1280, 0, Infinity, []],
    [0, 720, 5, []],
  ]) {
    const { options, current } = videoUpscaleOptions(videoScenes, { width, height, duration }, '1080P');
    assert.deepEqual(options.filter(option => !option.reason).map(option => option.resolution), enabled,
      `${width} × ${height}, ${duration}s`);
    assert.equal(current?.resolution, enabled[0]);
  }
  const source = { width: 1280, height: 720, duration: 4 };
  const offline = { available: false, reason: 'SCENE_MODEL_UNAVAILABLE' };
  const scenes = { ...videoScenes, 'video.smart_upscale_4k': offline };
  assert.equal(videoUpscaleOptions(scenes, source, '4K').current.resolution, '1080p');
  assert.equal(videoUpscaleOptions(scenes, source).options[1].reason, '视频智能超清 4K 场景暂无可用模型');
  const mismatch = { available: false, reason: 'SCENE_MODEL_CAPABILITY_MISMATCH' };
  const blocked = videoUpscaleOptions({ 'video.smart_upscale_1080p': mismatch, 'video.smart_upscale_4k': mismatch }, source);
  assert.equal(blocked.current, undefined);
  for (const { label, reason } of blocked.options) {
    assert.equal(reason, `视频智能超清 ${label} 场景绑定的模型不支持该清晰度或视频超清能力，请联系管理员检查配置`);
  }
  assert.equal(videoUpscaleOptions({}, source).current, undefined);
});

test('超清状态栏优先显示可用档或未达目标的故障，全部达标时显示最高档', async t => {
  const ready = { available: true };
  const disabled = { available: false, reason: 'SCENE_NOT_ENABLED' };
  const mismatch = { available: false, reason: 'SCENE_MODEL_CAPABILITY_MISMATCH' };
  const unavailable = { available: false, reason: 'SCENE_MODEL_UNAVAILABLE' };
  let capability, video, status, footer;
  const modal = await hookFixture('../../src/components/video-edit/VideoUpscaleModal.jsx', 'VideoUpscaleModal', {
    videoUpscaleOptions, useVideoEditSubmission: () => ({ capability }),
    Fragment: 'fragment', ImageEditChrome: 'chrome', VideoEditComparison: 'comparison',
    VideoPlaybackControls: 'playback', QualityOption: 'option', UpscaleFooter: 'footer',
    element(type, props, text) {
      if (type === 'video') video = props;
      if (type === 'footer') footer = props;
      if (props?.className === 'upscale-edit-status') status = text;
    },
  });
  t.after(() => modal.unmount());
  const render = () => {
    status = undefined;
    modal.render({ videoUrl: '/source.webm' });
    return status;
  };
  assert.equal(render(), '正在读取超清档位');
  capability = { error: '读取模型目录失败' };
  assert.equal(render(), capability.error);
  capability = { scenes: videoScenes };
  assert.equal(render(), '等待读取原视频信息');
  const check = (hd, uhd, width, height) => {
    capability = { scenes: { 'video.smart_upscale_1080p': hd, 'video.smart_upscale_4k': uhd } };
    video.onLoadedMetadata({ currentTarget: { videoWidth: width, videoHeight: height, duration: Infinity } });
    return render();
  };
  assert.equal(check(ready, disabled, 1280, 720), '保留原声');
  assert.equal(footer.disabled, false);
  assert.equal(check(mismatch, ready, 1280, 720), '保留原声');
  assert.match(check(mismatch, disabled, 1280, 720), /1080P 场景绑定的模型不支持/);
  assert.equal(footer.disabled, true);
  assert.match(check(disabled, mismatch, 1280, 720), /4K 场景绑定的模型不支持/);
  assert.match(check(disabled, unavailable, 1280, 720), /4K 场景暂无可用模型/);
  assert.match(check(mismatch, disabled, 1920, 1080), /4K 场景尚未启用/);
  assert.equal(check(mismatch, disabled, 2160, 3840), '原片已达 4K');
  assert.equal(footer.disabled, true);
});

test('超清弹窗优先读取原片，目录无可见模型仍按场景选档，分镜只提交所选分辨率', async t => {
  const { mockFetch } = await import('./lib/mio-contract-harness.mjs');
  const { EMPTY_VIDEO_EDIT, useVideoEditStore, videoEditKey } = await import('../src/stores/videoEditStore.js');
  const calls = mockFetch([{ items: [], scenes: videoScenes }]);
  const submission = await hookFixture('../../src/hooks/useVideoEditSubmission.js', 'useVideoEditSubmission', {
    apiGetProviderModels, VideoEditSubmissionContext: null, useContext: () => null,
    EMPTY_VIDEO_EDIT, videoEditKey, useVideoEditStore: select => select(useVideoEditStore.getState()),
  });
  const elements = {};
  const modal = await hookFixture('../../src/components/video-edit/VideoUpscaleModal.jsx', 'VideoUpscaleModal', {
    videoUpscaleOptions, useVideoEditSubmission: submission.render,
    Fragment: 'fragment', ImageEditChrome: 'chrome', VideoEditComparison: 'comparison',
    VideoPlaybackControls: 'playback', QualityOption: 'option', UpscaleFooter: 'footer',
    element(type, props) { elements[type === 'option' ? props.value : type] = props; },
  });
  t.after(() => { modal.unmount(); submission.unmount(); });
  const submitted = [];
  const shotEdit = { submit: options => submitted.push(options) };
  const render = () => modal.render({
    videoUrl: '/preview.mp4', sourceAsset: { assetId: 'source', originalUrl: '/original.mp4' }, shotEdit,
  });
  render();
  assert.equal(elements.video.src, '/original.mp4');
  assert.equal(elements.footer.disabled, true);
  await tick();
  render();
  assert.deepEqual(calls.map(call => call.url), ['/api/v1/providers/onelink/models?category=video']);
  assert.equal(elements.footer.disabled, true);
  const load = (videoWidth, videoHeight, duration) => {
    elements.video.onLoadedMetadata({ currentTarget: { videoWidth, videoHeight, duration } });
    render();
  };
  load(1280, 720, 4);
  assert.equal(elements['1080P'].selected, true);
  elements['4K'].onClick('4K');
  render();
  assert.equal(elements['4K'].selected, true);
  elements['1080P'].onClick('1080P');
  load(1080, 1920, 4);
  assert.equal(elements['1080P'].disabled, true);
  assert.match(elements['1080P'].title, /已达/);
  assert.equal(elements['4K'].selected, true);
  load(3840, 2160, 4);
  assert.equal(elements['4K'].disabled, true);
  assert.equal(elements.footer.disabled, true);
  elements.footer.onSubmit();
  assert.deepEqual(submitted, []);
  load(1280, 720, Infinity);
  assert.equal(elements['1080P'].disabled, false);
  assert.equal(elements['1080P'].selected, true);
  elements['4K'].onClick('4K');
  render();
  assert.equal(elements.footer.disabled, false);
  elements.footer.onSubmit();
  elements.footer.onSubmit();
  assert.deepEqual(submitted, [{ mode: 'upscale', resolution: '4k' }]);
});
