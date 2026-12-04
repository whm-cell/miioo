import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { getModelAvailability } from '../src/api/config.js';
const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const tick = () => new Promise(resolve => setImmediate(resolve));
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
  const hook = new Function('useCallback', 'useEffect', 'useState', 'useSyncExternalStore', 'apiGetProviderModels',
    'getModelAvailability', 'getAuthSessionGeneration', 'hasAuthSession', 'subscribeModelConfig', source + '\nreturn useAvailableModels;')(
    useCallback, useEffect, useState, (_subscribe, snapshot) => snapshot(),
    args => new Promise((resolve, reject) => calls.push({ args, resolve, reject })),
    getModelAvailability, () => generation, () => authenticated,
    listener => { notify = listener; return () => { notify = undefined; }; });
  const render = (category = 'image') => { slot = 0; return hook(category); };
  const reply = items => ({ items });
  const image = (modelId, runnable) => ({ modelId, runnable: !runnable, image: { runnable } });

  assert.equal(render().loading, true);
  notify(generation);
  render();
  assert.equal(calls[0].args.category, 'image');
  assert.equal(calls[0].args.signal.aborted, true);
  calls[1].resolve(reply([image('new', true), image('off', false)]));
  await tick();
  calls[0].resolve(reply([image('old', true)]));
  await tick();
  assert.deepEqual(render().models.map(model => model.modelId), ['new']);

  notify(generation);
  assert.equal(render().loading, true);
  calls[2].reject(new Error('offline'));
  await tick();
  assert.equal(render().error, 'offline');
  notify(generation);
  render();
  calls[3].resolve(reply([]));
  await tick();
  assert.deepEqual(render().models, []);
  assert.equal(render().error, '');

  render('video');
  calls[4].resolve(reply([
    { modelId: 'video-ready', runnable: false, video: { runnable: true } },
    { modelId: 'video-pending', runnable: true, video: { runnable: false, unavailableReason: 'ADAPTER_PENDING' } },
  ]));
  await tick();
  assert.deepEqual(render('video').models.map(model => model.modelId), ['video-ready']);
  notify(generation);
  render('video');
  generation++;
  authenticated = false;
  assert.deepEqual(render('video').models, []);
  calls[5].resolve(reply([{ modelId: 'old-owner', video: { runnable: true } }]));
  await tick();
  assert.deepEqual(render('video').models, []);
  for (const effect of effects) effect?.cleanup?.();
});
test('剧本发送守卫保留草稿，成功发送保持原有流程', async () => {
  const source = read('src/components/script/InputCard.jsx');
  const body = source.slice(source.indexOf('  const handleSend ='), source.indexOf('  const handleStop ='));
  for (const [loading, models, selected, expected] of [[true, [], 'a', 0], [false, [], 'a', 0], [false, [{ modelRef: 'a' }], 'stale', 0], [false, [{ modelRef: 'a' }], 'a', 1]]) {
    let text = '我的草稿', count = 0;
    const send = new Function('hasText', 'disabled', 'turnActive', 'modelsLoading', 'models', 'selectedModel', 'text', 'onSend', 'setText', 'episodeCount', 'episodeDuration', body + '; return handleSend;')(true, false, false, loading, models, selected, text, async () => { count++; }, value => { text = value; }, 1, 10);
    await send(); assert.equal(count, expected); assert.equal(text, expected ? '' : '我的草稿');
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
