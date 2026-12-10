import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { workbenchDefaultModel } from '../src/utils/WorkbenchParameters.js';
import { flush, hookFixture } from './lib/workbench-hook-harness.mjs';
import { deferred, mockFetch, request } from './lib/mio-contract-harness.mjs';
import { apiGetModels, apiUpdateProviderModel, getModelAvailability, resolveEffectiveDefaultModel } from '../src/api/config.js';
import { publishModelConfig, subscribeModelConfig } from '../src/api/ModelConfigEvents.js';

const { selectWorkbenchModel } = await import('../src/components/creation/useWorkbenchModels.js');
const { apiListWorkbenchAudioModels } = await import('../src/api/creation.js');
const audioModelsUrl = '/api/v1/audio/models?operation=tts';
const audioModel = (modelRef, name) => ({
  modelRef, name, modelId: modelRef, parameters: { formats: ['mp3'], defaultFormat: 'mp3' },
  verification: { status: 'unverified' },
});

test('聊天默认按聚合目录的引用刷新，同一 raw ID 只匹配当前服务端默认', async t => {
  request.setAuthSession({ userId: 'custom-default-owner', sessionId: 'custom-default-session' });
  const oneLink = { modelRef: 'onelink:model:7c7cf236-6548-4e54-84a9-0348837edca1',
    modelId: 'shared/model', providerId: 'onelink-card', providerName: 'OneLinkAI', providerKind: 'onelink', runnable: true };
  const custom = { ...oneLink, modelRef: 'custom:model:efc4bd47-3611-41bf-af02-7ea53e3f30c4',
    providerId: 'custom-card', providerName: '自定义文本', providerKind: 'custom' };
  const items = [oneLink, custom];
  const catalog = model => ({ items, defaults: [{ usage: 'chat', modelRef: model.modelRef, effective: true }], scenes: {} });
  const calls = mockFetch([catalog(oneLink), catalog(custom)]);
  let memo;
  const hook = await hookFixture('../../src/hooks/useAvailableModels.js', 'useAvailableModels', {
    apiGetModels, getModelAvailability, resolveEffectiveDefaultModel, subscribeModelConfig,
    getAuthSessionGeneration: request.getAuthSessionGeneration,
    hasAuthSession: request.hasAuthSession,
    useSyncExternalStore: (_subscribe, snapshot) => snapshot(),
    useMemo(compute, deps) {
      if (!memo || deps.some((value, index) => !Object.is(value, memo.deps[index]))) {
        memo = { deps, value: compute() };
      }
      return memo.value;
    },
  });
  t.after(() => hook.unmount());
  const render = () => hook.render('chat');
  assert.equal(render().loading, true);
  await flush();
  assert.equal(render().defaultModel?.modelRef, oneLink.modelRef);
  publishModelConfig(request.getAuthSessionGeneration() - 1);
  assert.equal(render().defaultModel?.modelRef, oneLink.modelRef);
  assert.equal(calls.length, 1);

  publishModelConfig(request.getAuthSessionGeneration());
  assert.equal(render().loading, true);
  await flush();
  assert.equal(render().defaultModel?.modelRef, custom.modelRef);
  assert.deepEqual(render().models, items);
  assert.deepEqual(calls.map(call => call.url), Array(2).fill('/api/v1/providers/models?category=chat'));
});

test('工作台目录按当前用途读取，只采用该目录解析出的默认，保留手选与历史草稿引用', async () => {
  const queries = [];
  const first = { modelRef: 'first', name: '首项', preferences: [{ usage: 'image', enabled: true, isDefault: true }] };
  const imageDefault = { modelRef: 'image-default', name: '图片默认' };
  const videoDefault = { modelRef: 'video-default', name: '视频默认' };
  const catalogs = {
    image: { models: [first, imageDefault], defaultModel: imageDefault, error: '' },
    video: { models: [first, videoDefault], defaultModel: videoDefault, error: '' },
  };
  const hook = await hookFixture('../../src/components/creation/useWorkbenchModels.js', 'useWorkbenchModelDirectory', {
    useAvailableModels: (usage, active) => { queries.push([usage, active]); return catalogs[usage]; },
    useAssetSessionGeneration: () => 0,
    useMemo: compute => compute(),
  });
  const images = hook.render('image', true);
  assert.strictEqual(selectWorkbenchModel(images, 'image').model, imageDefault);
  assert.strictEqual(selectWorkbenchModel(images, 'image', 'first').model, first);
  const removedDraft = selectWorkbenchModel(images, 'image', 'old-image');
  assert.equal(removedDraft.model, undefined);
  assert.equal(removedDraft.modelRef, 'old-image');
  assert.deepEqual(removedDraft.options.map(option => option.value), ['first', 'image-default']);

  const videos = hook.render('video', true);
  assert.strictEqual(selectWorkbenchModel(videos, 'video').model, videoDefault);
  assert.deepEqual(queries, [['image', true], ['video', true]]);
  assert.equal(selectWorkbenchModel({ ...images, defaultModel: null }, 'image').modelRef, undefined);
  assert.equal(selectWorkbenchModel({ ...images, defaultModel: videoDefault }, 'image').modelRef, undefined);
  assert.equal(workbenchDefaultModel([first], 'image'), undefined);
  assert.equal(workbenchDefaultModel([], 'image', imageDefault.modelRef), undefined);
});

test('工作台配音优先匹配服务端默认引用，手选优先，无匹配时保留首项规则', () => {
  const first = audioModel('first', '音频模型一');
  const second = audioModel('second', '音频模型二');
  const models = [first, second];
  for (const usage of ['dubbing', 'voice']) {
    assert.strictEqual(workbenchDefaultModel(models, usage, second.modelRef), second);
    assert.strictEqual(workbenchDefaultModel(models, usage, null), first);
    assert.strictEqual(workbenchDefaultModel(models, usage, 'missing'), first);
    assert.equal(workbenchDefaultModel([], usage), undefined);
  }
  assert.strictEqual(selectWorkbenchModel({ models, defaultModel: second }, 'dubbing').model, second);
  assert.strictEqual(selectWorkbenchModel({ models, defaultModel: second }, 'dubbing', first.modelRef).model, first);
  assert.strictEqual(selectWorkbenchModel({ models, defaultModel: null }, 'dubbing').model, first);
  const draft = selectWorkbenchModel({ models, defaultModel: second }, 'dubbing', 'retired-draft-model');
  assert.equal(draft.modelRef, 'retired-draft-model');
  assert.equal(draft.model, undefined);
});

test('工作台音乐只采用生效且可运行的精确默认引用', () => {
  const usage = 'music';
  const first = { modelRef: 'first', name: '首项音乐', music: { enabled: true, runnable: true } };
  const target = { modelRef: 'music-default', name: '默认音乐', music: { enabled: true, runnable: true } };
  const models = [first, target];
  const entry = {
    usage, modelRef: target.modelRef, source: 'platform', effective: true,
    unavailableReason: null, platformModelRef: target.modelRef, personalFallback: null,
  };
  const { model: defaultModel } = resolveEffectiveDefaultModel(models, [entry], usage);
  assert.strictEqual(defaultModel, target);
  const selected = selectWorkbenchModel({ models, defaultModel }, usage);
  assert.strictEqual(selected.model, target);
  assert.equal(selected.modelRef, target.modelRef);

  const preset = {
    ...target,
    music: { enabled: true, runnable: false, selectable: true, unavailableReason: 'ADAPTER_PENDING' },
  };
  for (const [items, defaultEntry] of [
    [[first, preset], { ...entry, effective: false, unavailableReason: 'ADAPTER_PENDING' }],
    [[first, preset], entry],
    [models, { ...entry, effective: false }],
    [[first], entry],
  ]) {
    const resolved = resolveEffectiveDefaultModel(items, [defaultEntry], usage);
    assert.deepEqual(resolved, { model: null, defaultEntry });
    const selection = selectWorkbenchModel({ models: items, defaultModel: resolved.model }, usage);
    assert.equal(selection.model, undefined);
    assert.equal(selection.modelRef, undefined);
  }
});

test('配置写入让工作台配音重读同一份执行目录与默认引用，迟到回包不得覆盖', async t => {
  request.setAuthSession({ userId: 'tts-config-owner', sessionId: 'tts-config-session' });
  const first = audioModel('first', '首项配音');
  const second = audioModel('second', '默认配音');
  const original = deferred();
  const refreshed = deferred();
  const models = [first, second];
  const calls = mockFetch([
    () => original.promise,
    { revision: 8 }, () => refreshed.promise,
    { revision: 9 }, { items: [first], defaultModelRef: null },
  ]);
  let memo;
  const hook = await hookFixture('../../src/components/creation/useWorkbenchModels.js', 'useWorkbenchModelDirectory', {
    useAvailableModels: (_category, active) => assert.equal(active, false),
    apiListWorkbenchAudioModels,
    getAuthRequestSignal: request.getAuthRequestSignal,
    useAssetSessionGeneration: request.getAuthSessionGeneration,
    subscribeModelConfig,
    useMemo(compute, deps) {
      if (!memo || deps.some((value, index) => !Object.is(value, memo.deps[index]))) {
        memo = { deps, value: compute() };
      }
      return memo.value;
    },
  });
  t.after(() => hook.unmount());
  const render = () => hook.render('dubbing', true);
  assert.equal(render().loading, true);
  await flush();
  assert.equal(calls[0].url, audioModelsUrl);

  await apiUpdateProviderModel({ modelRef: second.modelRef, expectedRevision: 7, usage: 'voice', isDefault: true });
  assert.equal(render().loading, true);
  await flush();
  assert.equal(calls[0].options.signal.aborted, true);
  assert.equal(calls[2].url, audioModelsUrl);
  refreshed.resolve(Response.json({ items: models, defaultModelRef: second.modelRef }));
  await flush();
  assert.deepEqual(render().models, models);
  assert.equal(selectWorkbenchModel(render(), 'dubbing').modelRef, second.modelRef);

  original.resolve(Response.json({ items: [first], defaultModelRef: first.modelRef }));
  await flush();
  publishModelConfig(request.getAuthSessionGeneration() - 1);
  assert.equal(selectWorkbenchModel(render(), 'dubbing').modelRef, second.modelRef);
  assert.equal(calls.length, 3);

  await apiUpdateProviderModel({ modelRef: second.modelRef, expectedRevision: 8, usage: 'voice', enabled: false });
  render();
  await flush();
  assert.equal(calls[4].url, audioModelsUrl);
  const withoutDefault = render();
  assert.deepEqual(withoutDefault.models, [first]);
  assert.equal(withoutDefault.defaultModel?.modelRef, undefined);
  assert.equal(selectWorkbenchModel(withoutDefault, 'dubbing').modelRef, first.modelRef);
  assert.deepEqual(calls.map(call => call.options.method ?? 'GET'), ['GET', 'PATCH', 'GET', 'PATCH', 'GET']);
});

test('分镜配音派发匹配同次 TTS 默认引用，未设置时选择首项', async () => {
  request.setAuthSession({ userId: 'storyboard-tts-owner', sessionId: 'storyboard-tts-session' });
  const source = await readFile(new URL('../src/pages/StoryboardPage.jsx', import.meta.url), 'utf8');
  const start = source.indexOf('  function generateShotAudio(');
  const end = source.indexOf('  async function generateShotVisual(', start);
  assert.ok(start >= 0 && end > start);
  const first = audioModel('first', '首项配音');
  const second = audioModel('second', '默认配音');
  const shot = { id: 'shot-fixture', revision: 2 };

  for (const [directory, modelRef] of [
    [{ items: [{ ...first, isDefault: true }, second], defaultModelRef: second.modelRef }, second.modelRef],
    [{ items: [first, { ...second, isDefault: true }], defaultModelRef: null }, first.modelRef],
    [{ items: [], defaultModelRef: null }, null],
  ]) {
    const calls = mockFetch([directory]);
    const signal = new AbortController().signal;
    let command;
    const imports = {
      archived: false,
      isGenerating: false,
      flushCreationFormSave: async id => {
        assert.equal(id, shot.id);
        return { revision: 3 };
      },
      getLatestShot: id => { assert.equal(id, shot.id); return shot; },
      shotMediaTasks: {
        run(id, type, prepare) {
          assert.equal(id, shot.id);
          assert.equal(type, 'audio');
          command = prepare(signal);
          return command;
        },
      },
      apiListWorkbenchAudioModels,
    };
    const handler = new Function(...Object.keys(imports), `${source.slice(start, end)}\nreturn generateShotAudio;`)(...Object.values(imports));
    handler(shot);
    if (modelRef) assert.deepEqual(await command, { baseRevision: 3, modelRef });
    else await assert.rejects(command, /暂无可用配音模型/);
    assert.deepEqual(calls.map(call => call.url), [audioModelsUrl]);
  }
});
