import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { transformWithOxc } from 'vite';
import { mockFetch } from './lib/mio-contract-harness.mjs';

const { apiGetProviderModels, resolveEffectiveDefaultModel } = await import('../src/api/config.js');
const { apiSubmitImageEdit, resolveImageEditSelection } = await import('../src/api/ImageEdit.js');
const { dramaShotImageInput } = await import('../src/utils/DramaShotMediaTasks.js');
const storyboardModels = await import('../src/utils/storyboardModelAdapter.js');
const videoCapabilities = await import('../src/utils/videoModelCapabilities.js');
const { resolveVideoModelRoute } = await import('../src/utils/videoModelAdapter.js');
const references = await import('../src/utils/referenceMediaAdapter.js');
const { buildVideoPromptMentions } = await import('../src/utils/storyboardPromptBindingRepair.js');
const { getEffectiveReferenceCapabilities, getReferenceLimitMessage } = await import('../src/components/creation/CreationFileUtils.js');
const { validateSeedance20AudioReferences } = await import('../src/utils/SeedanceAudioValidation.js');

const uuid = value => `a0000000-0000-4000-8000-${String(value).padStart(12, '0')}`;
const ref = value => `onelink:model:${uuid(value)}`;
const imageModel = (number, {
  allowedSizes = ['1536x1024'], modes = ['generate', 'edit'], mask = true, geometry = false, asyncOperations = [],
} = {}) => ({
  modelRef: ref(number), modelId: `image-${number}`, name: '目录显示名',
  image: {
    runnable: true,
    parameters: { allowedAspectRatios: ['16:9'], allowedSizes, defaultSize: null, maxN: 1, maxReferenceImages: 1 },
    adaptation: { metadata: { image: {
      modes,
      references: { maxImages: 1 },
      ...(mask && { mask: { format: 'png' } }),
      ...(geometry && { geometry: { unit: 'pixels', edges: ['left', 'top', 'right', 'bottom'] } }),
      ...(asyncOperations.length > 0 && { async: { operations: asyncOperations, maxQueries: 12, maxAgeSeconds: 120 } }),
    } } },
  },
});
const videoModel = (number, resolution) => ({
  modelRef: ref(number), modelId: `video-${number}`, name: '目录显示名',
  video: { runnable: true, modes: [{ mode: 'text_to_video', supported: true, parameters: {
    durations: [6, 8], ratios: ['16:9'], resolutions: [resolution],
  } }] },
});
const catalog = (items, defaults = []) => ({ provider: { enabled: true }, items, defaults });
const entry = (usage, modelRef, effective = true) => ({ usage, modelRef, effective });
const path = category => `/api/v1/providers/onelink/models?category=${category}`;

test('分镜模型只使用权威默认引用，视频具体模式依然提交该引用', async () => {
  const custom = videoModel(2, '1080p');
  const incapable = { ...videoModel(3, '4k'), video: { runnable: true, modes: [] } };
  const oldDefault = { ...videoModel(1, '720p'), preferences: [{ usage: 'video', isDefault: true, effectiveDefault: true }] };
  const calls = mockFetch([catalog([oldDefault, custom, incapable], [entry('video', custom.modelRef)])]);
  const { items, defaults } = await apiGetProviderModels({ category: 'video' });
  assert.equal(calls[0].url, path('video'));
  const { model } = resolveEffectiveDefaultModel(items, defaults, 'video');
  const options = storyboardModels.normalizeStoryboardModelList(items, 'video', model.modelRef);
  assert.deepEqual(options.map(option => [option.value, option.is_default]), [[oldDefault.modelRef, false], [custom.modelRef, true]]);
  const selectedRoute = resolveVideoModelRoute({ modelOption: options[1], generationMode: 'text_to_video' });
  assert.equal(selectedRoute.modelId, custom.modelRef);
  assert.deepEqual(selectedRoute.capabilities.supported_resolutions, ['1080p']);
  assert.equal(storyboardModels.normalizeStoryboardModelList(items, 'video', incapable.modelRef).some(option => option.is_default), false);
  assert.equal(storyboardModels.normalizeStoryboardModelList({ items, defaults }, 'video').some(option => option.is_default), false);
});

test('工作台图片编辑既无显选又无源模型时，按有效默认模型提交参考图', async () => {
  const source = { id: uuid(10) };
  const other = { ...imageModel(11), preferences: [{ usage: 'image', enabled: true, effectiveDefault: true }] };
  const preferred = imageModel(12, { modes: ['generate'], mask: false, asyncOperations: ['generate'] });
  const requestId = uuid(13);
  const job = { jobId: uuid(14), status: 'accepted' };
  const calls = mockFetch([catalog([other, preferred], [entry('image', preferred.modelRef)]), { size: 256 }, job]);
  const accepted = await apiSubmitImageEdit(source, { mode: 'upscale', target_resolution: '1536x1024', idempotency_key: requestId });
  assert.deepEqual(accepted, job);
  assert.deepEqual(calls.map(call => [call.url, call.options.method ?? 'GET']), [
    [path('image'), 'GET'], [`/api/v1/assets/${source.id}`, 'GET'], ['/api/v1/compute/images', 'POST'],
  ]);
  assert.deepEqual(JSON.parse(calls[2].options.body), {
    requestId, modelRef: preferred.modelRef, parameters: {
      imageAssetIds: [source.id], prompt: '提高清晰度并保留原图细节', size: '1536x1024',
    },
  });
});

test('分镜图片编辑默认无效、操作/蒙版/尺寸不兼容或读取失败时停止在目录查询', async () => {
  const source = { id: uuid(15) };
  const mask = new Blob(['mask'], { type: 'image/png' });
  const alternate = imageModel(16, { modes: ['generate', 'edit', 'outpaint'], geometry: true });
  const disabled = { ...imageModel(17), image: { ...imageModel(17).image, runnable: false } };
  const noGeometry = imageModel(18, { modes: ['generate', 'edit', 'outpaint'] });
  const noMask = imageModel(19, { mask: false });
  const wrongSize = imageModel(20, { allowedSizes: ['1024x1024'] });
  for (const [response, options, message] of [
    [catalog([alternate]), { mode: 'erase', mask }, /默认图片模型.*首页 API 配置/],
    [catalog([alternate], [entry('image', alternate.modelRef, false)]), { mode: 'erase', mask }, /默认图片模型.*首页 API 配置/],
    [catalog([alternate, disabled], [entry('image', disabled.modelRef)]), { mode: 'erase', mask }, /默认图片模型.*首页 API 配置/],
    [catalog([alternate, noGeometry], [entry('image', noGeometry.modelRef)]),
      { mode: 'outpaint', geometry: { left: 16, right: 16, top: 0, bottom: 0 } }, /默认图片模型不支持扩图.*首页 API 配置/],
    [catalog([alternate, noMask], [entry('image', noMask.modelRef)]), { mode: 'erase', mask }, /默认图片模型不支持.*蒙版.*首页 API 配置/],
    [catalog([alternate, wrongSize], [entry('image', wrongSize.modelRef)]),
      { mode: 'upscale', target_resolution: '1536x1024' }, /默认图片模型不支持.*尺寸.*首页 API 配置/],
    [() => Response.json({ error: { code: 'UNAVAILABLE', message: '读取暂不可用' } }, { status: 503 }),
      { mode: 'erase', mask }, /目录读取失败.*重试.*读取暂不可用/],
  ]) {
    const calls = mockFetch([response]);
    await assert.rejects(resolveImageEditSelection(source, options), { message, rejected: true, terminal: true });
    assert.deepEqual(calls.map(call => call.url), [path('image')]);
  }
});

test('原图模型和显选模型各自匹配目录，优先使用显选模型', async () => {
  const sourceModel = imageModel(21);
  const explicitModel = imageModel(22);
  const preferred = imageModel(23);
  const source = { id: uuid(24), modelRef: sourceModel.modelRef };
  const mask = new Blob(['mask'], { type: 'image/png' });
  const directory = catalog([preferred, sourceModel, explicitModel], [entry('image', preferred.modelRef)]);
  const calls = mockFetch([directory, directory, directory]);
  for (const modelRef of [undefined, explicitModel.modelRef]) {
    const selected = await resolveImageEditSelection(source, { mode: 'erase', mask, modelRef });
    assert.equal(selected.modelRef, modelRef ?? sourceModel.modelRef);
    assert.equal(selected.localMask, mask);
    assert.deepEqual(selected.parameters, { operation: 'edit', prompt: '移除蒙版区域内的内容，并自然补全背景', imageAssetId: source.id });
  }
  await assert.rejects(resolveImageEditSelection(source, { mode: 'erase', mask, modelRef: ref(25) }), /指定的图片模型当前不可用/);
  assert.deepEqual(calls.map(call => call.url), Array(3).fill(path('image')));
});

const element = (type, props, ...children) => ({ type, props, children });

function findNode(tree, match) {
  if (Array.isArray(tree)) {
    for (const child of tree) {
      const found = findNode(child, match);
      if (found) return found;
    }
  } else if (tree && typeof tree === 'object') {
    if (match(tree)) return tree;
    return findNode(tree.children, match);
  }
}

function renderHooks() {
  const state = [];
  let next = 0;
  function useState(initial) {
    const index = next++;
    if (!(index in state)) state[index] = typeof initial === 'function' ? initial() : initial;
    return [state[index], value => {
      state[index] = typeof value === 'function' ? value(state[index]) : value;
    }];
  }
  return {
    useState,
    useRef: initial => useState(() => ({ current: initial }))[0],
    useMemo: callback => callback(),
    useEffect: () => {},
    render: (Component, props) => { next = 0; return Component(props); },
  };
}

async function components(file, names, binding) {
  const source = (await readFile(new URL(`../src/components/storyboard/${file}.jsx`, import.meta.url), 'utf8'))
    .replace(/^import [\s\S]*?;\n/gm, '')
    .replace(/^export (?:default )?/gm, '');
  const { code } = await transformWithOxc(source, `${file}.jsx`, { jsx: { runtime: 'classic', pragma: 'element', pragmaFrag: 'Fragment' } });
  const env = { element, Fragment: 'fragment', ...binding };
  return new Function(...Object.keys(env), `${code}\nreturn { ${names.join(', ')} };`)(...Object.values(env));
}

const componentNames = Object.fromEntries([
  'AssetPickerModal', 'MediaDetailModal', 'GenerationModelField', 'GenerationOptionFields', 'GenerationSubmitButton',
  'GenerationReferenceModeField', 'ReferenceImageField', 'ImgUploadCard', 'ImageResultCard', 'ReferenceMediaEditor',
  'VideoSoundToggle', 'ModelReadStatus', 'Toggle', 'Checkbox', 'Button', 'ModelIcon', 'Select',
].map(name => [name, name]));

for (const [file, component, category, batch] of [
  ['GenerateImagePanel', 'GenerateImagePanel', 'image', false],
  ['GenerateVideoPanel', 'GenerateVideoPanel', 'video', false],
  ['BatchGenerateModals', 'BatchImageModal', 'image', true],
  ['BatchGenerateModals', 'BatchVideoModal', 'video', true],
]) {
  test(`${component} 无默认时空选并拒绝提交，手选有效模型后按真实引用提交`, async () => {
    const items = category === 'image'
      ? [imageModel(30, { allowedSizes: ['1024x1024'] }), imageModel(31, { asyncOperations: ['generate'] })]
      : [videoModel(30, '720p'), videoModel(31, '1080p')];
    items[0].preferences = [{ usage: category, effectiveDefault: true, enabled: true }];
    const [decoy, preferred] = items;
    const hooks = renderHooks();
    let directory;
    const binding = {
      ...componentNames, ...hooks, ...storyboardModels, ...videoCapabilities, ...references, resolveVideoModelRoute, buildVideoPromptMentions,
      getEffectiveReferenceCapabilities, getReferenceLimitMessage, validateSeedance20AudioReferences,
      useAvailableModels: usage => { assert.equal(usage, category); return directory; },
    };
    const names = batch ? [component, 'ModelSelect'] : [component];
    const compiled = await components(file, names, binding);
    const submitted = [];
    const submit = (...args) => submitted.push(args);
    const props = {
      shots: [{ params: { duration: '6s' } }], shot: { params: { duration: '6s' } }, projectRatio: '16:9', embedded: true,
      formState: { duration: '6s', refImages: [] }, buildStoryboardPrompt: () => '镜头测试',
      PanelPromptInput: 'PanelPromptInput', onConfirm: submit, onGenerate: submit,
      onSetGeneratedImages() {}, onSetGeneratedVideos() {}, onShowToast: assert.fail,
    };
    const render = () => hooks.render(compiled[component], props);
    const modelField = tree => findNode(tree, node => node.type === (batch ? compiled.ModelSelect : 'GenerationModelField')).props;
    const modelLabel = tree => {
      const field = modelField(tree);
      return batch ? compiled.ModelSelect(field).props.displayValue : field.value;
    };
    const emptyLabel = category === 'image' ? '请选择图片模型' : '请选择视频模型';
    const submitButton = tree => batch ? tree.props.actions.props : findNode(tree, node => node.type === 'GenerationSubmitButton').props;
    const attempt = tree => batch ? submitButton(tree).onConfirm() : submitButton(tree).onClick();

    let retried = 0;
    const retry = () => retried++;
    directory = { models: items, defaultModel: null, loading: false, error: '', retry };
    let tree = render();
    assert.equal(batch ? modelField(tree).model : modelField(tree).modelId, '');
    assert.equal(modelLabel(tree), emptyLabel);
    assert.equal(submitButton(tree).disabled, true);
    assert.ok(findNode(tree, node => node.type === 'p' && node.children.join('').includes('请手动选择模型')));
    await attempt(tree);
    assert.deepEqual(submitted, []);

    directory = { ...directory, defaultModel: preferred };
    tree = render();
    assert.equal(batch ? modelField(tree).model : modelField(tree).modelId, preferred.modelRef);
    assert.equal(modelLabel(tree), preferred.name);
    assert.equal(submitButton(tree).disabled, false);

    directory = { ...directory, defaultModel: null };
    tree = render();
    assert.equal(batch ? modelField(tree).model : modelField(tree).modelId, '');
    assert.equal(modelLabel(tree), emptyLabel);
    const field = modelField(tree);
    (batch ? field.onChange : field.onModelRefChange)(preferred.modelRef);
    tree = render();
    assert.equal(submitButton(tree).disabled, false);
    await attempt(tree);
    assert.equal(submitted.length, 1);
    const [parameters, selectedModel] = submitted[0];
    assert.equal(parameters.model, preferred.modelRef);
    assert.equal(parameters.resolution, category === 'image' ? '1536x1024' : '1080p');
    if (category === 'image') {
      assert.deepEqual(dramaShotImageInput(parameters, props.projectRatio).parameters, {
        size: '1536x1024', aspect_ratio: '16:9', async: true,
      });
    }
    if (batch && category === 'video') {
      assert.equal(selectedModel.value, preferred.modelRef);
      assert.deepEqual(selectedModel.supportedGenerationModes, ['text_to_video']);
    }
    if (!batch && category === 'video') assert.equal(parameters.mode, 'text_to_video');

    directory = { ...directory, defaultModel: decoy };
    tree = render();
    assert.equal(batch ? modelField(tree).model : modelField(tree).modelId, preferred.modelRef);

    directory = { ...directory, models: [], defaultModel: null, error: '模型接口暂不可用' };
    tree = render();
    assert.equal(submitButton(tree).disabled, true);
    const status = findNode(tree, node => node.type === 'ModelReadStatus').props;
    assert.equal(status.error, directory.error);
    status.onRetry();
    assert.equal(retried, 1);
    await attempt(tree);
    assert.equal(submitted.length, 1);
  });
}

test('单镜模型选择器同名项按实际引用高亮和回传，保留参数选择器原有文案回调', async () => {
  const hooks = renderHooks();
  const { PanelSelect } = await components('PanelSelect', ['PanelSelect'], hooks);
  const { GenerationModelField } = await components('GenerationParamsFields', ['GenerationModelField'], { ...componentNames, PanelSelect });
  const choices = [imageModel(40), imageModel(41)].map(model => ({ value: model.modelRef, label: model.name }));
  const picks = [];
  const field = GenerationModelField({
    value: choices[0].label, modelId: choices[0].value, options: choices, onModelRefChange: value => picks.push(value),
  });
  const render = props => hooks.render(PanelSelect, props);
  findNode(render(field.props), node => node.type === 'div' && node.props?.onMouseEnter).props.onClick();
  const menu = findNode(render(field.props), node => node.props?.className === 'panel-select-menu');
  const [active, other] = menu.children[0];
  assert.equal(active.props.active, true);
  assert.equal(other.props.active, false);
  other.props.onSelect();
  assert.deepEqual(picks, [choices[1].value]);

  const legacy = { value: '首尾帧', options: [{ label: '首尾帧', value: 'frames' }], onChange: value => picks.push(value) };
  findNode(render(legacy), node => node.type === 'div' && node.props?.onMouseEnter).props.onClick();
  const unchangedMenu = findNode(render(legacy), node => node.props?.className === 'panel-select-menu');
  unchangedMenu.children[0][0].props.onSelect();
  assert.deepEqual(picks, [choices[1].value, '首尾帧']);
});
