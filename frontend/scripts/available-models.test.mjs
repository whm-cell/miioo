import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { hookFixture } from './lib/workbench-hook-harness.mjs';
import { OUTPAINT_SCENE } from '../src/utils/MediaEditPolicy.js';
import { getModelAvailability, getUsageDefaultEntry, hasChatContextWindow, resolveEffectiveDefaultModel } from '../src/api/config.js';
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
