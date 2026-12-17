import * as mediaFormats from '../src/utils/MediaInputFormats.js';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { transformWithOxc } from 'vite';
import { deferred, mockFetch } from './lib/mio-contract-harness.mjs';
import { OUTPAINT_DEFAULT_PROMPT, OUTPAINT_SCENE } from '../src/utils/MediaEditPolicy.js';

const { apiGetWorkbenchVideoCapabilities, workbenchErrorMessage } = await import('../src/api/creation.js');
const { apiGetModels, resolveEffectiveDefaultModel } = await import('../src/api/config.js');
const { apiSubmitImageEdit, resolveImageEditSelection } = await import('../src/api/ImageEdit.js');
const { dramaShotImageInput } = await import('../src/utils/DramaShotMediaTasks.js');
const storyboardModels = await import('../src/utils/storyboardModelAdapter.js');
const videoCapabilities = await import('../src/utils/videoModelCapabilities.js');
const { resolveVideoModelRoute } = await import('../src/utils/videoModelAdapter.js');
const references = await import('../src/utils/referenceMediaAdapter.js');
const { buildVideoPromptMentions } = await import('../src/utils/storyboardPromptBindingRepair.js');
const { getReferenceLimitMessage } = await import('../src/components/creation/CreationFileUtils.js');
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
const path = category => `/api/v1/providers/models?category=${category}`;

test('分镜模型只使用权威默认引用，视频具体模式依然提交该引用', async () => {
  const custom = videoModel(2, '1080p');
  const incapable = { ...videoModel(3, '4k'), video: { runnable: true, modes: [] } };
  const oldDefault = { ...videoModel(1, '720p'), preferences: [{ usage: 'video', isDefault: true, effectiveDefault: true }] };
  const calls = mockFetch([catalog([oldDefault, custom, incapable], [entry('video', custom.modelRef)])]);
  const { items, defaults } = await apiGetModels({ category: 'video' });
  assert.equal(calls[0].url, path('video'));
  const { model } = resolveEffectiveDefaultModel(items, defaults, 'video');
  const options = storyboardModels.normalizeStoryboardModelList(items, 'video', model.modelRef);
  assert.deepEqual(options.map(option => [option.value, option.is_default]), [[oldDefault.modelRef, false], [custom.modelRef, true]]);
  const selectedRoute = resolveVideoModelRoute({ modelOption: options[1], generationMode: 'text_to_video' });
  assert.equal(selectedRoute.modelId, custom.modelRef);
  assert.deepEqual(selectedRoute.capabilities.supported_resolutions, ['1080p']);
  assert.equal(resolveVideoModelRoute({ modelOption: options[1], generationMode: 'full' }), null);
  assert.equal(storyboardModels.normalizeStoryboardModelList(items, 'video', incapable.modelRef).some(option => option.is_default), false);
  assert.equal(storyboardModels.normalizeStoryboardModelList({ items, defaults }, 'video').some(option => option.is_default), false);
});

test('分镜图片和视频目录忽略缺少 modelRef 的旧记录，只按实际引用选取路由', () => {
  for (const [category, item] of [['image', imageModel(1)], ['video', videoModel(2, '720p')]]) {
    const legacy = { ...item, modelRef: undefined, model_id: item.modelId, category,
      capabilities: { supported_generation_modes: ['text_to_video'] } };
    assert.deepEqual(storyboardModels.normalizeStoryboardModelList([legacy], category, item.modelId), []);
    const options = storyboardModels.normalizeStoryboardModelList([legacy, item], category, item.modelRef);
    assert.deepEqual(options.map(option => option.value), [item.modelRef]);
  }
});

test('工作台图片编辑既无显选又无源模型时，按有效默认模型提交参考图', async () => {
  const source = { id: uuid(10) };
  const other = { ...imageModel(11), preferences: [{ usage: 'image', enabled: true, effectiveDefault: true }] };
  const preferred = imageModel(12, { modes: ['generate'], mask: false, asyncOperations: ['generate'] });
  const requestId = uuid(13);
  const job = { jobId: uuid(14), status: 'accepted' };
  const calls = mockFetch([catalog([other, preferred], [entry('image', preferred.modelRef)]), { size: 256 }, job]);
  const accepted = await apiSubmitImageEdit(source, { mode: 'multi_angle', internal_prompt: '切换视角', idempotency_key: requestId });
  assert.deepEqual(accepted, job);
  assert.deepEqual(calls.map(call => [call.url, call.options.method ?? 'GET']), [
    [path('image'), 'GET'], [`/api/v1/assets/${source.id}`, 'GET'], ['/api/v1/compute/images', 'POST'],
  ]);
  assert.deepEqual(JSON.parse(calls[2].options.body), {
    requestId, modelRef: preferred.modelRef, parameters: {
      imageAssetIds: [source.id], prompt: '切换视角',
    },
  });
});

test('分镜普通无蒙版编辑仍检查显式路由和模型能力', async () => {
  const source = { id: uuid(15) };
  const alternate = imageModel(16, { modes: ['generate', 'edit', 'outpaint'], geometry: true });
  const disabled = { ...imageModel(17), image: { ...imageModel(17).image, runnable: false } };
  const generateOnly = imageModel(19, { modes: ['generate'], mask: false });
  const ordinaryEdit = { mode: 'multi_angle', internal_prompt: '切换视角' };
  for (const [response, options, message] of [
    [catalog([alternate]), ordinaryEdit, /默认图片模型.*首页 API 配置/],
    [catalog([alternate], [entry('image', alternate.modelRef, false)]), ordinaryEdit, /默认图片模型.*首页 API 配置/],
    [catalog([alternate, disabled], [entry('image', disabled.modelRef)]), ordinaryEdit, /默认图片模型.*首页 API 配置/],
    [catalog([alternate, generateOnly], [entry('image', generateOnly.modelRef)]), ordinaryEdit, /默认图片模型不支持.*编辑操作.*首页 API 配置/],
    [() => Response.json({ error: { code: 'UNAVAILABLE', message: '读取暂不可用' } }, { status: 503 }),
      ordinaryEdit, /目录读取失败.*重试.*读取暂不可用/],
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
  const directory = catalog([preferred, sourceModel, explicitModel], [entry('image', preferred.modelRef)]);
  const calls = mockFetch([directory, directory, directory]);
  for (const modelRef of [undefined, explicitModel.modelRef]) {
    const selected = await resolveImageEditSelection(source, { mode: 'multi_angle', internal_prompt: '切换视角', modelRef });
    assert.equal(selected.modelRef, modelRef ?? sourceModel.modelRef);
    assert.equal(selected.localMask, null);
    assert.deepEqual(selected.parameters, { operation: 'edit', prompt: '切换视角', imageAssetId: source.id });
  }
  await assert.rejects(resolveImageEditSelection(source, { mode: 'multi_angle', internal_prompt: '切换视角', modelRef: ref(25) }), /指定的图片模型当前不可用/);
  assert.deepEqual(calls.map(call => call.url), Array(3).fill(path('image')));
});

test('智能超清仅按场景目录准入，供应商、场景及档位错误均终止在预检', async () => {
  const model = imageModel(21, { allowedSizes: ['4K'] });
  const directory = catalog([model], [entry('image', model.modelRef)]);
  const source = { id: uuid(24), modelRef: model.modelRef };
  const options = { mode: 'upscale', target_resolution: '4K' };
  const fallback = '当前无法使用智能超清，请稍后重试';
  for (const [scene, message] of [
    [undefined, fallback], [{ available: false }, fallback],
    [{ available: false, reason: 'PROVIDER_NOT_CONFIGURED' }, '请先配置 OneLinkAI API Key'],
    [{ available: false, reason: 'PROVIDER_DISABLED' }, 'OneLinkAI 服务已停用'],
    [{ available: false, reason: 'PROVIDER_AUTH_REJECTED' }, 'OneLinkAI API Key 验证失败，请检查或更换'],
    [{ available: false, reason: 'SCENE_NOT_ENABLED' }, '智能超清场景尚未启用'],
    [{ available: false, reason: 'SCENE_MODEL_UNAVAILABLE' }, '智能超清场景暂无可用模型'],
    [{ available: true, supportedSizes: ['2K', '3K'] }, /智能超清场景不支持 4K/],
    [{ available: true, supportedSizes: [] }, /智能超清场景不支持 4K/],
  ]) {
    const calls = mockFetch([{ ...directory, scenes: { 'image.smart_upscale': scene, 'image.inpaint': { available: true } } }]);
    await assert.rejects(apiSubmitImageEdit(source, options), { message, rejected: true, terminal: true });
    assert.deepEqual(calls.map(call => [call.options.method ?? 'GET', call.url]), [['GET', path('image')]]);
  }
});

test('扩图只读取平台场景状态，拒绝显选模型并忽略源图型号和个人默认', async () => {
  const source = { id: uuid(24), modelRef: ref(21) };
  const geometry = { left: 16, top: 0, right: 16, bottom: 0 };
  const options = { mode: 'outpaint', geometry };
  const directory = catalog([imageModel(23)], [entry('image', ref(23))]);
  const rejected = mockFetch([]);
  for (const modelRef of [ref(22), null]) {
    await assert.rejects(resolveImageEditSelection(source, { ...options, modelRef }), {
      message: '扩图由平台选模，请省略 modelRef', rejected: true, terminal: true,
    });
  }
  assert.equal(rejected.length, 0);
  for (const [reason, message] of [
    ['SCENE_NOT_ENABLED', '扩图场景尚未启用'],
    ['SCENE_MODEL_UNAVAILABLE', '扩图场景暂无可用模型'],
    ['PROVIDER_NOT_CONFIGURED', '请先配置 OneLinkAI API Key'],
    ['PROVIDER_DISABLED', 'OneLinkAI 服务已停用'],
    ['PROVIDER_AUTH_REJECTED', 'OneLinkAI API Key 验证失败，请检查或更换'],
  ]) {
    const calls = mockFetch([{ ...directory, scenes: { [OUTPAINT_SCENE]: { available: false, reason } } }]);
    await assert.rejects(resolveImageEditSelection(source, options), { message, rejected: true, terminal: true });
    assert.deepEqual(calls.map(call => call.url), [path('image')]);
  }

  const calls = mockFetch([{ ...catalog([]), scenes: { [OUTPAINT_SCENE]: { available: true } } }]);
  const selected = await resolveImageEditSelection(source, options);
  assert.deepEqual(selected, {
    routeMode: 'scene', sceneKey: OUTPAINT_SCENE, localMask: null,
    parameters: { operation: 'outpaint', prompt: OUTPAINT_DEFAULT_PROMPT, imageAssetId: source.id, geometry },
  });
  assert.deepEqual(calls.map(call => call.url), [path('image')]);
});

test('蒙版编辑严格按场景状态返回拒绝原因，普通图片模型可用也不放行', async () => {
  const source = { id: uuid(24), modelRef: ref(21) };
  const mask = new Blob(['mask'], { type: 'image/png' });
  const directory = catalog([imageModel(21)], [entry('image', ref(21))]);
  const fallback = '当前无法使用局部重绘，请稍后重试';
  for (const [reason, message] of [
    [undefined, fallback],
    ['UNKNOWN_SCENE_REASON', fallback],
    ['PROVIDER_NOT_CONFIGURED', '请先配置 OneLinkAI API Key'],
    ['PROVIDER_DISABLED', 'OneLinkAI 服务已停用'],
    ['PROVIDER_AUTH_REJECTED', 'OneLinkAI API Key 验证失败，请检查或更换'],
    ['SCENE_NOT_ENABLED', '局部重绘场景尚未启用'],
    ['SCENE_MODEL_UNAVAILABLE', '局部重绘场景暂无可用模型'],
  ]) {
    const calls = mockFetch([reason === undefined ? directory : {
      ...directory, scenes: { 'image.inpaint': { available: false, reason } },
    }]);
    await assert.rejects(resolveImageEditSelection(source, { mode: 'erase', mask }), { message, rejected: true, terminal: true });
    assert.deepEqual(calls.map(call => call.url), [path('image')]);
  }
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
  const env = { ...mediaFormats, element, Fragment: 'fragment', ...binding };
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
      getReferenceLimitMessage, validateSeedance20AudioReferences,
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

const { apiGenerateDramaShotMedia, apiGetDramaShotVideoEditRoutes, apiReadDramaStoryboard } = await import('../src/api/dramaStoryboard.js');
const { chooseBatchStoryboardVideoMode, dramaShotVideoInput, shotInputReferences } = await import('../src/utils/DramaShotMediaTasks.js');
const { applySeedanceReferencePreview } = await import('../src/components/assets/SeedanceMaterialView.js');
const { mergeStoryboardReferenceWithSubject } = await import('../src/utils/storyboardReferenceAdapter.js');
const { normalizeImageUrl } = await import('../src/utils/imageUrl.js');
const { dramaCreationChanges, dramaShotFieldChanges, writeDramaPrompt } = await import('../src/utils/DramaShotFields.js');
const customModel = (index, name, modes) => ({
  name, modelRef: 'custom:model:' + uuid(index), modelId: 'shared-id', providerKind: 'custom', providerName: '自定义卡' + index,
  video: { runnable: true, modes },
});
const textMode = { mode: 'text_to_video', supported: true,
  parameters: { resolutions: ['720p'], ratios: ['16:9'], durations: [3, 5, 8, 16], generateAudio: false } };
const fullMode = { mode: 'full', supported: true, parameters: {
  resolutions: ['1080p'], ratios: ['16:9'], durations: [4, 6, 8], referenceDurations: [6, 7], generateAudio: true,
  maxImages: 1, maxAudios: 1, maxVideos: 1, maxInputs: 3, referenceAudioRequiresVisual: true,
} };
const videoShot = { id: uuid(51), revision: 7, params: { duration: '5s' }, videoPrompt: '缓慢推镜', subjectIds: [] };

async function videoPanel(models, shot = videoShot, formState = shot.creationForm?.video ?? { refImages: [] }, chars = [], globalVoiceParams = {}) {
  const hooks = renderHooks();
  const { GenerateVideoPanel } = await components('GenerateVideoPanel', ['GenerateVideoPanel'], {
    ...componentNames, ...hooks, ...storyboardModels, ...videoCapabilities, ...references, resolveVideoModelRoute, buildVideoPromptMentions,
    getReferenceLimitMessage, validateSeedance20AudioReferences,
    apiGetWorkbenchVideoCapabilities, workbenchErrorMessage, applySeedanceReferencePreview, mergeStoryboardReferenceWithSubject, normalizeImageUrl,
    useAvailableModels: () => ({ models, defaultModel: models[0], loading: false }),
  });
  const messages = [];
  const render = () => hooks.render(GenerateVideoPanel, {
    shot, chars, globalVoiceParams, projectRatio: '16:9', formState, embedded: true, PanelPromptInput: 'prompt',
    buildStoryboardPrompt: () => shot.videoPrompt,
    onShowToast: (...args) => messages.push(args),
    onGenerate: async params => {
      const input = await dramaShotVideoInput(params, '16:9');
      await apiGenerateDramaShotMedia(shot.id, 'video', { ...input, requestId: uuid(52), baseRevision: shot.revision });
    },
  });
  const field = type => findNode(render(), node => node.type === type).props;
  const submit = async (model, modes = model.video.modes) => {
    const calls = mockFetch([{ modelRef: model.modelRef, available: true, modes, capabilitiesVersion: 'current' }, {}]);
    await field('GenerationSubmitButton').onClick();
    assert.deepEqual(messages, []);
    assert.deepEqual(calls.map(call => [call.options.method ?? 'GET', call.url]), [
      ['GET', '/api/v1/compute/video-capabilities/' + encodeURIComponent(model.modelRef)],
      ['POST', '/api/v1/drama-shots/' + shot.id + '/video-generations'],
    ]);
    const submitted = JSON.parse(calls[1].options.body);
    assert.equal(submitted.modelRef, model.modelRef);
    assert.equal(submitted.expectedCapabilitiesVersion, 'current');
    assert.equal(submitted.baseRevision, shot.revision);
    assert.equal(Object.hasOwn(submitted, 'promptOverride'), false);
    return submitted.parameters;
  };
  return { field, submit, messages };
}

async function workbookShot() {
  mockFetch([{ shots: [{
    ...videoShot, id: uuid(101), shotNumber: 9, sourceRow: { sheetNumber: 1, sheetName: '分镜', headerRow: 1, rowNumber: 10 },
    imagePrompt: '', videoPrompt: '', description: '清晨，渔船驶过水面。', durationSeconds: 5,
    framing: '中景', cameraMotion: '固定机位', angle: '平视拍摄', composition: '三分法构图',
    dialogues: [], audioClips: [], creationForm: { references: [] },
  }] }]);
  const { shots } = await apiReadDramaStoryboard(uuid(102), uuid(103));
  return shots[0];
}

test('工作簿镜头展示词为空时按画面描述提交文生视频，空白镜头仅有默认机位和时长仍拦截', async () => {
  const model = customModel(104, '分镜视频', [fullMode, textMode]);
  const shot = await workbookShot();
  const panel = await videoPanel([model], shot);
  assert.equal(panel.field('prompt').value, '');
  assert.deepEqual(await panel.submit(model), { mode: 'text_to_video', durationSeconds: 5, resolution: '720p', ratio: '16:9' });
  const blank = { ...shot, sourceRow: null, description: '   ' };
  const empty = await videoPanel([model], blank);
  const calls = mockFetch([]);
  await empty.field('GenerationSubmitButton').onClick();
  assert.match(empty.messages[0][0], /请输入文字/);
  assert.equal(chooseBatchStoryboardVideoMode(blank, empty.field('GenerationModelField').options[0]), null);
  assert.equal(calls.length, 0);
});

const voicedTextMode = { ...textMode, parameters: { ...textMode.parameters, generateAudio: true } };
const spokenLine = { role: '旁白', lines: '水面逐渐平静。' };

test('自定义文生视频按实际镜头正文和会提交的对白放行，忽略旧光影和对白字段', async () => {
  const shot = { ...await workbookShot(), description: '', lighting: '已删除', dialogues: [{ speaker: '旁白', text: '已删除' }] };
  const model = customModel(120, '可切换声音', [voicedTextMode]);
  const fixed = customModel(121, '无声音参数', [textMode]);
  for (const [fields, selected, sound] of [
    [{ lightShadow: '侧逆光' }, model, false], [{ ambientSound: '鸟鸣' }, model, false],
    [{ shotGoal: '抬头望月' }, model, false], [{ emotionalTone: '安静' }, model, false],
    [{ soundEffects: ['推门声'] }, model, false], [{ bgmMood: '悠扬' }, model, false],
    [{ narration: { segments: [spokenLine] } }, model, true],
    [{ narration: { segments: [spokenLine] } }, fixed, false],
  ]) {
    const current = { ...shot, ...fields };
    const panel = await videoPanel([selected], current, { ...shot.creationForm.video, sound });
    const submitted = await panel.submit(selected);
    assert.equal(submitted.mode, 'text_to_video');
    assert.equal(submitted.generateAudio, selected === model ? sound : undefined);
    assert.equal(chooseBatchStoryboardVideoMode(current, panel.field('GenerationModelField').options[0], undefined, sound).mode, 'text_to_video');
  }
  for (const [segments, sound] of [[[], true], [[spokenLine], false], [[{ role: '旁白', lines: '  ' }, { lines: '无角色' }], true]]) {
    const current = { ...shot, narration: { segments } };
    const panel = await videoPanel([model], current, { ...shot.creationForm.video, sound });
    const calls = mockFetch([]);
    await panel.field('GenerationSubmitButton').onClick();
    assert.match(panel.messages[0][0], /请输入文字/);
    assert.equal(chooseBatchStoryboardVideoMode(current, panel.field('GenerationModelField').options[0], undefined, sound), null);
    assert.equal(calls.length, 0);
  }
});

test('分镜同名多卡保留默认及手选引用，自定义名含 Seedance 时纯提示词仍只走文生视频', async () => {
  const name = 'Seedance 2.0';
  const a = customModel(53, name, [fullMode, textMode]);
  const b = customModel(54, name, [fullMode, textMode]);
  const one = { ...a, providerName: 'OneLinkAI', providerKind: 'onelink', modelRef: ref(55) };
  const models = [one, a, b];
  const panel = await videoPanel(models);
  const picker = panel.field('GenerationModelField');
  assert.equal(picker.value, name + '（OneLinkAI）');
  assert.deepEqual(picker.options.map(option => option.label), models.map(model => name + '（' + model.providerName + '）'));
  picker.onModelRefChange(b.modelRef);
  assert.equal(panel.field('GenerationModelField').value, name + '（自定义卡54）');
  assert.deepEqual(panel.field('GenerationOptionFields').durationOptions, ['5s', '8s']);
  assert.deepEqual(await panel.submit(b), { mode: 'text_to_video', durationSeconds: 5, resolution: '720p', ratio: '16:9' });
  assert.equal(chooseBatchStoryboardVideoMode(videoShot, picker.options[2]).mode, 'text_to_video');
  const images = models.map(model => ({ ...model, image: imageModel(55).image }));
  const choices = storyboardModels.normalizeStoryboardModelList(images, 'image', b.modelRef);
  assert.deepEqual(choices.map(({ value, label, is_default }) => [value, label, is_default]),
    models.map(model => [model.modelRef, name + '（' + model.providerName + '）', model === b]));
});

test('分镜镜头参考重叠只算一张，普通图、视频和音频按 full 提交，时长取交集', async () => {
  const references = ['image', 'video', 'audio'].map((mediaType, index) => ({
    mediaType, assetId: uuid(60 + index), ...(index === 0 && { role: '镜头参考' }),
  }));
  mockFetch([{ shots: [{ ...videoShot, durationSeconds: 5, dialogues: [], audioClips: [], creationForm: { references } }] },
    { materials: [], assets: references.map(({ assetId, mediaType }) => ({
      assetId, available: true, contentType: mediaType + '/test', originalUrl: 'https://mio.test/' + assetId,
    })) }]);
  const { shots: [shot] } = await apiReadDramaStoryboard(uuid(56), uuid(57));
  assert.equal(shot.mainRefs[0].assetId, shot.creationForm.video.refImages[0].assetId);
  const model = customModel(58, '自选视频', [textMode, fullMode]);
  const panel = await videoPanel([model], shot);
  const media = panel.field('ReferenceMediaEditor');
  assert.equal(media.showRefAudio, true);
  assert.equal(media.imageCountLabel, '1/1');
  assert.deepEqual(media.refSubjects, []);
  assert.deepEqual(panel.field('GenerationOptionFields').durationOptions, ['6s']);
  assert.equal(chooseBatchStoryboardVideoMode(shot, panel.field('GenerationModelField').options[0]).mode, 'full');
  assert.deepEqual(await panel.submit(model), {
    mode: 'full', durationSeconds: 6, resolution: '1080p', ratio: '16:9', generateAudio: true,
  });
  for (const duration of ['4s', '7s']) {
    const calls = mockFetch([{ available: true, modelRef: model.modelRef, modes: [fullMode], capabilitiesVersion: 'actual' }]);
    await assert.rejects(dramaShotVideoInput({ model: model.modelRef, mode: 'full', duration }, '16:9'), /不支持所选时长/);
    assert.equal(calls.length, 1);
  }
});

test('自定义主体模式只接收镜头已绑定主体，非文生模式没有声明画幅时省略比例', async () => {
  const subjectId = uuid(63);
  const shot = { ...videoShot, subjectIds: [subjectId],
    mainRefs: [{ id: subjectId, subjectId, assetId: uuid(64), type: 'char', url: 'https://mio.test/subject' }] };
  for (const [name, ratios] of [['Vidu', undefined], ['Veo', ['16:9']]]) {
    const subjectMode = { mode: 'reference_subjects', supported: true, parameters: {
      durations: [5], resolutions: ['1080p'], maxSubjects: 1, maxImages: 1, maxInputs: 1, ratios,
    } };
    const model = customModel(65, name, [textMode, subjectMode]);
    const panel = await videoPanel([model], shot);
    const choice = panel.field('GenerationModelField').options[0];
    assert.equal(chooseBatchStoryboardVideoMode(shot, choice).mode, 'reference_subjects');
    assert.deepEqual(await panel.submit(model), {
      mode: 'reference_subjects', durationSeconds: 5, resolution: '1080p', ...(ratios && { ratio: '16:9' }),
    });
    const image = { assetId: uuid(66), url: 'https://mio.test/ordinary' };
    const manual = await videoPanel([model], videoShot, { refImages: [image] });
    const calls = mockFetch([]);
    await manual.field('GenerationSubmitButton').onClick();
    assert.match(manual.messages[0][0], /不支持这些参考素材/);
    const unbound = await videoPanel([model]);
    unbound.field('ReferenceMediaEditor').onRefSubjectsChange([image]);
    await unbound.field('GenerationSubmitButton').onClick();
    assert.match(unbound.messages[0][0], /绑定参考主体/);
    assert.equal(calls.length, 0);
    assert.equal(chooseBatchStoryboardVideoMode({ ...videoShot, creationDraft: {
      references: [{ mediaType: 'image', assetId: image.assetId }],
    } }, choice), null);
  }
});

test('全能参考按定稿素材编号合并同图，保留手工图并拒绝真正超限，纯主体按主体数量限制', async () => {
  const subjectMode = { mode: 'reference_subjects', supported: true, parameters: {
    durations: [5], resolutions: ['720p'], maxSubjects: 1, maxImages: 1, maxInputs: 1,
  } };
  const nine = { ...fullMode, parameters: { ...fullMode.parameters, maxImages: 9, maxInputs: 9 } };
  const model = customModel(105, '分镜视频', [subjectMode, nine, textMode]);
  const [choice] = storyboardModels.normalizeStoryboardModelList([model], 'video', model.modelRef);
  const references = Array.from({ length: 9 }, (_, index) => ({ assetId: uuid(110 + index), mediaType: 'image' }));
  const shot = { ...videoShot, mainRefs: [{ id: uuid(106), subjectId: uuid(106), type: 'char' }], creationDraft: { references } };
  const imageUrl = 'https://mio.test/subject';
  const character = { id: uuid(106), name: '主角', imageUrl };
  const form = { refImages: references.map((item, index) => ({ ...item, url: 'https://mio.test/manual/' + index })) };
  const batch = (target, chars) => chooseBatchStoryboardVideoMode(target, choice, new Map(chars.map(item => [item.id, item])));
  for (const key of ['primaryAssetId', 'primary_asset_id']) {
    const chars = [{ ...character, [key]: references[0].assetId }];
    const panel = await videoPanel([model], shot, form, chars);
    const editor = panel.field('ReferenceMediaEditor');
    assert.equal(editor.imageCountLabel, '9/9');
    assert.equal(editor.refSubjects.length, 1);
    assert.equal(editor.refImages.length, 9);
    assert.equal((await panel.submit(model)).mode, 'full');
    assert.equal(batch(shot, chars).mode, 'full');
    const same = await videoPanel([model], shot, { refImages: [form.refImages[0]] }, chars);
    assert.equal((await same.submit(model)).mode, 'full');
    assert.equal(batch({ ...shot, creationDraft: { references: [references[0]] } }, chars).mode, 'full');
    const adding = await videoPanel([model], shot, { refImages: [] }, chars);
    const initial = adding.field('ReferenceMediaEditor');
    assert.equal(initial.onValidateReferenceAdd(form.refImages, 'image'), '');
    initial.onRefImagesChange(form.refImages);
    assert.equal(adding.field('ReferenceMediaEditor').imageCountLabel, '9/9');
    assert.equal((await adding.submit(model)).mode, 'full');
  }
  const chars = [{ ...character, primaryAssetId: uuid(107) }];
  const overflow = await videoPanel([model], shot, form, chars);
  const calls = mockFetch([]);
  await overflow.field('GenerationSubmitButton').onClick();
  assert.match(overflow.messages[0][0], /超出/);
  assert.equal(batch(shot, chars), null);
  const pair = { ...shot, mainRefs: [...shot.mainRefs, { id: uuid(108), subjectId: uuid(108), type: 'char' }], creationDraft: { references: [] } };
  const shared = [...chars, { ...chars[0], id: uuid(108), name: '配角' }];
  const two = await videoPanel([model], pair, { refImages: [] }, shared);
  await two.field('GenerationSubmitButton').onClick();
  assert.match(two.messages[0][0], /超出/);
  assert.equal(batch(pair, shared), null);
  assert.equal(calls.length, 0);
});

test('主参考列增删后直接单镜和批量提交，编辑与未展开镜头均按本次可用素材选择模式', async (t) => {
  const model = customModel(80, '自定义', [textMode, fullMode, {
    mode: 'reference_subjects', supported: true,
    parameters: { durations: [5], resolutions: ['720p'], maxSubjects: 1, maxImages: 1, maxInputs: 1 },
  }]);
  const subjectId = uuid(81);
  const chars = [{ id: subjectId, primaryAssetId: uuid(82), imageUrl: 'https://mio.test/final' },
    { id: uuid(83), primaryAssetId: null, imageUrl: null }];
  const subject = { id: subjectId, subjectId, type: 'char' };
  const ordinary = { id: uuid(84), url: 'https://mio.test/ref', type: 'image/jpeg' };
  const oldImage = { ...ordinary, role: '镜头参考', assetId: ordinary.id, mediaType: 'image' };
  const shots = Array.from({ length: 8 }, (_, index) => ({
    ...videoShot, id: uuid(90 + index), narration: { segments: [] },
    mainRefs: index === 2 ? [subject, oldImage] : index === 7 ? [subject] : [],
    subjectIds: index === 2 || index === 7 ? [subjectId] : [],
    creationDraft: { references: index === 2 ? [oldImage] : [] },
    creationForm: { video: { refImages: index === 2 ? [oldImage] : [] } },
  }));
  const shotsRef = { current: shots.slice(0, -1) };
  shots.push(await workbookShot());
  const videoFormStateRef = { current: {} };
  const heads = new Map();
  const firstPosted = deferred();
  const acceptFirst = deferred();
  const patches = [];
  const notices = [];
  const noop = () => {};
  const scope = {
    shotsRef, shots, episodeSnapshot: { shots }, storyboardBindingSubjects: chars, videoFormStateRef, globalVoiceParams: {},
    shotWriteHeadsRef: { current: heads }, archived: false, isGenerating: false,
    imagePanel: { shot: shots[6] }, imageFormStateRef: { current: {} }, setImageFormStateMap: noop, useCallback: fn => fn,
    scheduleCreationFormSave(shot, change) {
      const { creationForm } = dramaCreationChanges(shot.creationDraft, change);
      heads.set(shot.id, { revision: 8, creationDraft: creationForm });
    },
    projectId: uuid(86), generationEpisodeId: uuid(87), ownerId: uuid(88), projectRatio: '16:9',
    getLatestShot: id => shotsRef.current.find(shot => shot.id === id),
    setShots: noop, setVideoPanel: noop, setCreationPanel: noop, setVideoFormStateMap: noop,
    async flushCreationFormSave(id) {
      if (id !== shots[4].id) return;
      const { creationForm } = dramaCreationChanges(shots[4].creationDraft, { video: videoFormStateRef.current[id], panel: 'video' });
      // 第 8 版的保存回执归属于本次素材，等待期间的第 9 版不应用在这组参数上。
      heads.set(id, { revision: 9, creationDraft: { references: [] } });
      return { revision: 8, creationForm };
    },
    queueShotPatch: (shot, fields) => patches.push(fields(shot)), dramaCreationChanges, dramaShotFieldChanges,
    generatingImages: false, generatingVideos: false, setGeneratingVideos: noop, captureGenerationScope: () => () => true,
    getDramaShotMediaTasks: () => [], chooseBatchStoryboardVideoMode, shotInputReferences, writeDramaPrompt, dramaShotVideoInput,
    showToast: (...args) => notices.push(args),
    shotMediaTasks: { run: async (id, type, prepare, { onAccepted }) => {
      const command = await prepare();
      if (!command) return null;
      await apiGenerateDramaShotMedia(id, type, { ...command, requestId: crypto.randomUUID() });
      if (id === shots[0].id) {
        firstPosted.resolve();
        await acceptFirst.promise;
      }
      onAccepted();
      return { view: {} };
    } },
  };
  const page = await readFile(new URL('../src/pages/StoryboardPage.jsx', import.meta.url), 'utf8');
  const block = (start, end) => page.slice(page.indexOf(start), page.indexOf(end, page.indexOf(start)));
  scope.episodeSnapshotRef = { current: scope.episodeSnapshot };
  const { updateShot, startBatchVisual, handleImageFormStateChange } = new Function(...Object.keys(scope), [
    block('function areStoryboardValuesEqual(', 'function needsLiveMaterialPreview('),
    block('  const handleImageFormStateChange =', '  const handleVideoFormStateChange ='),
    block('  function updateShot(', '  async function mutateMediaCandidate('),
    block('  async function generateShotVisual(', '  useEffect('),
    block('  async function startBatchVisual(', '  /* ── 批量下载模式'),
    'return { updateShot, startBatchVisual, handleImageFormStateChange };',
  ].join('\n'))(...Object.values(scope));
  [[subject], [ordinary], [], [{ ...subject, subjectId: chars[1].id, id: chars[1].id, url: 'https://mio.test/draft' }]]
    .forEach((mainRefs, index) => updateShot(shots[index].id, { ...shots[index], mainRefs }));
  assert.deepEqual(patches[0].subjectIds, [subjectId]);
  assert.deepEqual(patches[1].creationForm.references, [{ assetId: ordinary.id, mediaType: 'image', role: '镜头参考' }]);
  assert.deepEqual(patches[2].subjectIds, []);
  assert.deepEqual(patches[2].creationForm.references, []);
  videoFormStateRef.current[shots[4].id] = { refImages: [{ ...ordinary, assetId: ordinary.id }] };
  const modes = ['reference_subjects', 'full', 'text_to_video', 'text_to_video', 'full', 'text_to_video', 'text_to_video', 'reference_subjects'];
  for (const [index, shot] of shotsRef.current.entries()) {
    const panel = await videoPanel([model], shot, videoFormStateRef.current[shot.id], chars);
    assert.equal((await panel.submit(model)).mode, modes[index]);
  }
  const calls = mockFetch(shots.flatMap(() => [{ available: true, modelRef: model.modelRef, modes: model.video.modes,
    capabilitiesVersion: 'current' }, {}]));
  const [choice] = storyboardModels.normalizeStoryboardModelList([model], 'video', model.modelRef);
  const batch = startBatchVisual('video', { model: model.modelRef }, choice);
  await firstPosted.promise;
  assert.equal(calls.length, 2);
  updateShot(shots[5].id, { ...shots[5], mainRefs: [subject] });
  heads.set(shots[5].id, { revision: 8, creationDraft: shots[5].creationDraft });
  shotsRef.current = shotsRef.current.map(shot => shot.id === shots[5].id ? { ...shot, revision: 8 } : shot);
  videoFormStateRef.current[shots[6].id] = { refImages: [] };
  handleImageFormStateChange({ refImages: [ordinary] });
  acceptFirst.resolve();
  await batch;
  assert.deepEqual(notices, [['已生成 9 个，失败 0 个，结果待确认 0 个', 'success']]);
  const submissions = calls.filter(call => call.options.method === 'POST');
  assert.equal(Object.hasOwn(JSON.parse(submissions.at(-1).options.body), 'promptOverride'), false);
  const batchModes = [...modes.slice(0, 5), 'reference_subjects', 'full', 'reference_subjects', 'text_to_video'];
  assert.deepEqual(submissions.map(call => {
    const { parameters, baseRevision } = JSON.parse(call.options.body);
    return [call.url, parameters.mode, baseRevision];
  }), shots.map((shot, index) => ['/api/v1/drama-shots/' + shot.id + '/video-generations', batchModes[index],
    [4, 5, 6].includes(index) ? 8 : 7]));

  const spoken = customModel(122, '可切换声音', [voicedTextMode]);
  const [spokenChoice] = storyboardModels.normalizeStoryboardModelList([spoken], 'video', spoken.modelRef);
  scope.episodeSnapshot.shots = [{ lightShadow: '逆光' }, { ambientSound: '流水声' }, { narration: { segments: [spokenLine] } }]
    .map((fields, index) => ({ ...shots.at(-1), id: uuid(123 + index), description: '', ...fields }));
  for (const sound of [true, false]) {
    const expected = scope.episodeSnapshot.shots.slice(0, sound ? 3 : 2);
    const requests = mockFetch(expected.flatMap(() => [{
      available: true, modelRef: spoken.modelRef, modes: spoken.video.modes, capabilitiesVersion: 'current',
    }, {}]));
    await startBatchVisual('video', { model: spoken.modelRef, sound }, spokenChoice);
    assert.deepEqual(requests.filter(call => call.options.method === 'POST').map(call => {
      const { parameters, promptOverride } = JSON.parse(call.options.body);
      return [call.url, parameters.mode, parameters.generateAudio, promptOverride];
    }), expected.map(target => ['/api/v1/drama-shots/' + target.id + '/video-generations', 'text_to_video', sound, undefined]));
    assert.equal(requests.length, expected.length * 2);
  }

  await t.test('同一条 17 秒音频在单镜与批量均被拦截，批量中的合法镜头只提交一次', async () => {
    const model = oneLinkVideo(180, 'doubao-seedance-2-5-260628', '视频模型乙', {
      maxAudios: 10, maxInputs: 16, referenceAudioRequiresVisual: false,
    });
    const [choice] = storyboardModels.normalizeStoryboardModelList([model], 'video', model.modelRef);
    const [text, full] = model.video.modes;
    const referenceAudioLimits = { maxAudios: 10, maxInputs: 16, requiresVisual: false,
      minDurationMs: 2000, maxDurationMs: 15000, contentTypes: ['audio/mpeg', 'audio/wav'] };
    const modes = [text, { ...full, parameters: { ...full.parameters, referenceAudioLimits } }];
    const caps = { available: true, modelRef: model.modelRef, modes, capabilitiesVersion: 'current' };
    const long = { ...audioRef(17), type: 'audio/mpeg' };
    const short = { ...audioRef(5), assetId: uuid(181), type: 'audio/mpeg' };
    const single = await videoPanel([model], videoShot, { refAudios: [long] });
    const singleCalls = mockFetch([caps]);
    await single.field('GenerationSubmitButton').onClick();
    const error = '参考音频单段时长需在 2 到 15 秒之间';
    assert.equal(single.messages[0][0], error);
    const capabilityUrl = '/api/v1/compute/video-capabilities/' + encodeURIComponent(model.modelRef);
    assert.deepEqual(singleCalls.map(call => call.url), [capabilityUrl]);

    const [first, second] = [long, short].map(({ assetId }, index) => ({
      ...videoShot, id: uuid(182 + index),
      creationDraft: { references: [{ assetId, mediaType: 'audio' }] },
      creationForm: { video: { refAudios: [index ? short : { assetId }] } },
    }));
    scope.episodeSnapshot.shots = [first, second];
    videoFormStateRef.current[first.id] = { refAudios: [short, long] };
    const respond = ({ url }) => Response.json(url === capabilityUrl ? caps : {});
    const requests = mockFetch(Array(4).fill(respond));
    const before = notices.length;
    await startBatchVisual('video', { model: model.modelRef, sound: true }, choice);
    assert.deepEqual(notices.slice(before), [
      [error, 'error', { compact: true }],
      [`已生成 1 个，失败 1 个，结果待确认 0 个；${error}`, 'warning', { compact: true }],
    ]);
    assert.deepEqual(requests.map(call => [call.options.method ?? 'GET', call.url]), [
      ['GET', capabilityUrl], ['GET', capabilityUrl], ['POST', '/api/v1/drama-shots/' + second.id + '/video-generations'],
    ]);
    const body = JSON.parse(requests[2].options.body);
    assert.equal(body.parameters.mode, 'full');
    assert.equal(Object.hasOwn(body, 'audioReferences'), false);

    scope.episodeSnapshot.shots = [{ ...first, creationForm: null }];
    delete videoFormStateRef.current[first.id];
    const missing = mockFetch([caps]);
    await startBatchVisual('video', { model: model.modelRef, sound: true }, choice);
    assert.match(notices.at(-2)[0], /无法读取参考音频时长/);
    assert.deepEqual(missing.map(call => call.url), [capabilityUrl]);
  });
});

test('批量音频校验中止时保留 AbortError，无约束的模式不补读时长', async () => {
  const parameters = { ...fullMode.parameters, referenceAudioLimits: {
    maxAudios: 1, minDurationMs: 2000, maxDurationMs: 15000, contentTypes: ['audio/mpeg'],
  } };
  const params = { audioReferences: [{ assetId: uuid(184) }], videoCapability: {
    modelRef: ref(185), capabilitiesVersion: 'current', mode: { ...fullMode, parameters },
  } };
  const calls = mockFetch([]);
  const controller = new AbortController();
  const pending = dramaShotVideoInput(params, '16:9', controller.signal);
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  const unlimited = { ...params, videoCapability: { ...params.videoCapability, mode: fullMode } };
  assert.equal((await dramaShotVideoInput(unlimited, '16:9')).parameters.mode, 'full');
  assert.equal(calls.length, 0);
});

test('自定义首尾帧按实际槽位提交，缺模式不降级，音频按所选模式的视觉要求拦截', async () => {
  const model = customModel(67, '镜头模板', [textMode, fullMode,
    { ...textMode, mode: 'first_frame' }, { ...textMode, mode: 'start_end' }]);
  const frame = { assetId: uuid(68) };
  const panel = await videoPanel([model], videoShot, { referenceMode: 'frame', refFirstFrame: frame, refLastFrame: frame });
  assert.equal((await panel.submit(model)).mode, 'start_end');
  const unsupported = await videoPanel([model], videoShot, { referenceMode: 'frame', refLastFrame: frame });
  const calls = mockFetch([]);
  await unsupported.field('GenerationSubmitButton').onClick();
  assert.match(unsupported.messages[0][0], /首尾帧组合/);
  const audio = await videoPanel([model], videoShot, { refAudios: [{ assetId: uuid(69), type: 'audio/mpeg' }] });
  await audio.field('GenerationSubmitButton').onClick();
  assert.match(audio.messages[0][0], /同时添加参考图或参考视频/);
  assert.equal(calls.length, 0);
});

test('OneLink 已绑定认证主体继续走 full，手工认证视频仍禁止提交', async () => {
  const model = { ...customModel(70, 'Seedance 2.0', [fullMode, textMode]), providerKind: 'onelink', modelRef: ref(71) };
  const material = { materialId: uuid(72) };
  const bound = await videoPanel([model], { ...videoShot, mainRefs: [material] });
  assert.equal((await bound.submit(model)).mode, 'full');
  const subjectId = uuid(73);
  const chars = [{ id: subjectId, name: '角色甲', imageUrl: null, materialId: material.materialId }];
  mockFetch([{ shots: [{ ...videoShot, durationSeconds: 5, subjectIds: [subjectId], dialogues: [], audioClips: [], creationForm: { references: [] } }] }]);
  const { shots: [shot] } = await apiReadDramaStoryboard(uuid(74), uuid(75));
  assert.deepEqual(shot.mainRefs, [{ id: subjectId, subjectId, type: 'subject' }]);
  const renamed = { ...model, name: '视频模型甲' };
  const bySubjectId = await videoPanel([renamed], shot, shot.creationForm.video, chars);
  assert.equal((await bySubjectId.submit(renamed)).mode, 'full');
  const choice = bySubjectId.field('GenerationModelField').options[0];
  assert.equal(chooseBatchStoryboardVideoMode(shot, choice, new Map([[subjectId, chars[0]]])).mode, 'full');
  const empty = { ...chars[0], materialId: null };
  assert.equal(chooseBatchStoryboardVideoMode(shot, choice, new Map([[subjectId, empty]])).mode, 'text_to_video');
  const emptySubject = await videoPanel([renamed], shot, shot.creationForm.video, [empty]);
  assert.equal((await emptySubject.submit(renamed)).mode, 'text_to_video');
  const custom = customModel(76, 'Seedance 2.0', [fullMode, textMode]);
  const isolated = await videoPanel([custom], shot, shot.creationForm.video, chars);
  assert.deepEqual(isolated.field('ReferenceMediaEditor').refSubjects, []);
  assert.equal((await isolated.submit(custom)).mode, 'text_to_video');
  const manual = await videoPanel([model], videoShot, { refVideos: [material] });
  const calls = mockFetch([]);
  await manual.field('GenerationSubmitButton').onClick();
  assert.deepEqual(manual.messages, [['请从分镜主体引用使用已认证的素材。', 'warning']]);
  assert.equal(calls.length, 0);
});

const oneLinkVideo = (index, modelId, name, parameters) => ({
  providerKind: 'onelink', modelRef: ref(index), modelId, name, providerName: 'OneLinkAI',
  video: { runnable: true, modes: [textMode, { ...fullMode, parameters: { ...fullMode.parameters, ...parameters } }] },
});
const audioRef = duration => ({ assetId: uuid(151), name: '旁白.mp3', duration });
const imageRef = { assetId: uuid(152) };

test('模型引用、原始型号、展示名独立，旧型号或展示名不能抢占分镜默认', async () => {
  const first = customModel(153, '默认视频', [textMode]);
  const second = oneLinkVideo(154, 'doubao-seedance-2.0', '视频模型甲', { maxSubjects: 2 });
  for (const model of [second.modelId, second.name]) {
    const panel = await videoPanel([first, second], videoShot, { model, refImages: [] });
    const picker = panel.field('GenerationModelField');
    assert.equal(picker.modelId, first.modelRef);
    const option = picker.options.find(item => item.value === second.modelRef);
    assert.equal(option.rawModelId, second.modelId);
    assert.equal(option.label, second.name);
    assert.deepEqual(option.capabilities.modesByMode.full, second.video.modes[1].parameters);
  }
});

test('OneLink 改展示名不影响文生视频、音频入口、纯音频资格与按单型号约束校验', async () => {
  for (const [modelId, label, requiresVisual, maxAudios, maxInputs] of [
    ['doubao-seedance-2.0', 'Seedance 2.0', true, 3, 15],
    ['doubao-seedance-2-5-260628', 'Seedance 2.5', false, 10, 16],
  ]) {
    for (const name of [label, '视频模型甲']) {
      const model = oneLinkVideo(155, modelId, name, { referenceAudioRequiresVisual: requiresVisual, maxAudios, maxInputs });
      const [text, full] = model.video.modes;
      const modes = [text, { ...full, parameters: { ...full.parameters, referenceAudioLimits: {
        maxAudios, maxInputs, requiresVisual, minDurationMs: 2000, maxDurationMs: 15000,
        contentTypes: ['audio/mpeg', 'audio/wav'], ...(requiresVisual && { maxTotalDurationMs: 15000 }),
      } } }];
      const mounted = mockFetch([]);
      const empty = await videoPanel([model]);
      const editor = empty.field('ReferenceMediaEditor');
      assert.equal(editor.showRefAudio, true);
      assert.equal(editor.maxRefAudios, maxAudios);
      assert.equal(mounted.length, 0);
      assert.equal((await empty.submit(model, modes)).mode, 'text_to_video');

      const audioOnly = await videoPanel([model], videoShot, { refAudios: [audioRef(2)] });
      if (requiresVisual) {
        const calls = mockFetch([]);
        await audioOnly.field('GenerationSubmitButton').onClick();
        assert.match(audioOnly.messages[0][0], /不能单独使用音频/);
        assert.equal(calls.length, 0);
      } else {
        assert.equal((await audioOnly.submit(model, modes)).mode, 'full');
      }
      const short = await videoPanel([model], videoShot, { refImages: [imageRef], refAudios: [audioRef(1)] });
      const calls = mockFetch([{ modelRef: model.modelRef, available: true, modes, capabilitiesVersion: 'current' }]);
      await short.field('GenerationSubmitButton').onClick();
      assert.match(short.messages[0][0], /单段时长需在 2 到 15 秒/);
      assert.deepEqual(calls.map(call => call.url), ['/api/v1/compute/video-capabilities/' + encodeURIComponent(model.modelRef)]);
      assert.equal(short.field('GenerationSubmitButton').disabled, false);
    }
  }
});

test('非音频模型改名 Seedance 不开放音频，残留音频仍可移除且不能提交', async () => {
  const model = oneLinkVideo(156, 'video-kling-v3-omni', 'Seedance 2.5', { maxAudios: 0 });
  const empty = await videoPanel([model]);
  assert.equal(empty.field('ReferenceMediaEditor').showRefAudio, false);
  assert.equal((await empty.submit(model)).mode, 'text_to_video');
  const oldAudio = await videoPanel([model], videoShot, { refAudios: [audioRef(3)] });
  assert.equal(oldAudio.field('ReferenceMediaEditor').showRefAudio, true);
  const calls = mockFetch([]);
  await oldAudio.field('GenerationSubmitButton').onClick();
  assert.match(oldAudio.messages[0][0], /不支持音频参考/);
  assert.equal(calls.length, 0);
});

test('自动口播需要匹配当前音色的配音片段，关闭声音或必须伴随视觉素材时保持文生视频', async () => {
  const model = oneLinkVideo(157, 'doubao-seedance-2-5-260628', '视频模型甲', {
    referenceAudioRequiresVisual: false, maxInputs: 16, maxAudios: 10, resolutions: ['720p'], durations: [5], referenceDurations: [5],
  });
  const [text, full] = model.video.modes;
  const modes = [text, { ...full, parameters: { ...full.parameters, referenceAudioLimits: {
    maxAudios: 10, maxInputs: 16, requiresVisual: false, minDurationMs: 2000, maxDurationMs: 15000,
    contentTypes: ['audio/mpeg', 'audio/wav'],
  } } }];
  const line = { role: '旁白', lines: '清晨到了' };
  const audioByVoice = { [uuid(158)]: { assetId: uuid(159), durationMs: 3000 } };
  const voiced = { ...line, voiceRef: uuid(158), audioByVoice };
  for (const [segment, sound, globalVoices, expected] of [
    [line, true, {}, 'text_to_video'],
    [voiced, false, {}, 'text_to_video'],
    [voiced, true, {}, 'full'],
    [{ ...voiced, audioByVoice: { [uuid(158)]: { assetId: uuid(159), durationMs: 1000 } } }, true, {}, 'text_to_video'],
    [{ ...line, voiceRef: uuid(158) }, true, {}, 'text_to_video'],
    [{ ...voiced, voiceRef: uuid(164) }, true, {}, 'text_to_video'],
    [line, true, { 旁白: { voice_id: uuid(158) } }, 'text_to_video'],
    [{ ...line, audioByVoice }, true, { 旁白: { voice_id: uuid(158) } }, 'full'],
  ]) {
    const shot = { ...videoShot, narration: { segments: [segment] } };
    const panel = await videoPanel([model], shot, { refImages: [], sound }, [], globalVoices);
    assert.equal((await panel.submit(model, modes)).mode, expected);
    const choice = panel.field('GenerationModelField').options[0];
    const plan = chooseBatchStoryboardVideoMode(shot, choice, undefined, sound, globalVoices);
    const calls = mockFetch([{ modelRef: model.modelRef, available: true, modes, capabilitiesVersion: 'current' }]);
    const input = await dramaShotVideoInput({ model: model.modelRef, ...plan, sound }, '16:9');
    assert.equal(input.parameters.mode, expected);
    assert.equal(calls.length, 1);
  }
  const shot = { ...videoShot, narration: { segments: [voiced] } };
  const short = { ...voiced, audioByVoice: { [uuid(158)]: { assetId: uuid(159), durationMs: 1000 } } };
  const mixed = await videoPanel([model], { ...videoShot, narration: { segments: [short, voiced] } });
  assert.equal((await mixed.submit(model, modes)).mode, 'full');
  for (const [hasPrompt, availableModes] of [[false, modes], [true, modes.slice(1)]]) {
    const calls = mockFetch([{ modelRef: model.modelRef, available: true, modes: availableModes, capabilitiesVersion: 'current' }]);
    await assert.rejects(dramaShotVideoInput({ model: model.modelRef, mode: 'full',
      automaticSpeech: { durations: [1000], hasPrompt },
    }, '16:9'), /配音片段无法用作参考/);
    assert.deepEqual(calls.map(call => call.options.method ?? 'GET'), ['GET']);
  }
  for (const refs of [{ refImages: [imageRef] }, { refAudios: [audioRef(2)] }]) {
    const withRefs = await videoPanel([model], { ...videoShot, narration: { segments: [short] } }, refs);
    assert.equal((await withRefs.submit(model, modes)).mode, 'full');
  }
  for (const selected of [
    oneLinkVideo(160, 'doubao-seedance-2.0', '视频模型甲', { referenceAudioRequiresVisual: true }),
    customModel(161, 'Seedance 2.5', model.video.modes),
  ]) {
    const panel = await videoPanel([selected], shot);
    assert.equal((await panel.submit(selected)).mode, 'text_to_video');
  }
});

test('自定义型号同用方舟协议时均保留分镜通用参数，不因名称获得编辑、认证或专属时长规则', async () => {
  const ids = ['doubao-seedance-2.0', 'video-kling-v3-omni', 'video-vidu-q2', 'speech-2.8-turbo', 'vendor/qa-model-001'];
  const fourK = { mode: 'video_ref', supported: true, parameters: {
    resolutions: ['4K'], maxInputs: 4, maxVideos: 1, durations: [8], referenceDurations: [8], ratios: ['16:9'], generateAudio: true,
  } };
  const models = ids.map((modelId, index) => {
    const model = customModel(170 + index, 'Seedance 2.0', [textMode, fullMode, fourK]);
    return { ...model, modelId, video: { ...model.video, adaptation: { profile: 'volcengine-ark-videos' } } };
  });
  const calls = mockFetch([catalog(models, [entry('video', models[0].modelRef)])]);
  assert.deepEqual(await apiGetDramaShotVideoEditRoutes(), { routes: { '1080p': null, '4k': null }, errors: {} });
  assert.deepEqual(calls.map(call => call.url), [path('video')]);

  const subjectId = uuid(175);
  const shot = { ...videoShot, subjectIds: [subjectId], mainRefs: [{ type: 'subject', id: subjectId, subjectId }] };
  const chars = [{ id: subjectId, materialId: uuid(176), imageUrl: null }];
  const panel = await videoPanel(models, shot, {
    refImages: [imageRef], refVideos: [{ assetId: uuid(177) }], refAudios: [audioRef(1)],
  }, chars);
  for (const model of models) {
    panel.field('GenerationModelField').onModelRefChange(model.modelRef);
    const picker = panel.field('GenerationModelField');
    assert.equal(picker.modelId, model.modelRef);
    const selected = picker.options.find(item => item.value === model.modelRef);
    assert.equal(selected.rawModelId, model.modelId);
    assert.deepEqual(selected.capabilities.modesByMode.full, fullMode.parameters);
    assert.deepEqual(panel.field('ReferenceMediaEditor').refSubjects, []);
    assert.deepEqual(await panel.submit(model), {
      mode: 'full', durationSeconds: 6, resolution: '1080p', ratio: '16:9', generateAudio: true,
    }, model.modelId);
  }
});

test('撞名自定义模型没有单型号音频约束时不套用时长校验，读取期间双击只提交一次', async () => {
  const model = { ...customModel(162, 'Seedance 2.0', [textMode, fullMode]), modelId: 'doubao-seedance-2.0' };
  const panel = await videoPanel([model], videoShot, { refImages: [imageRef], refAudios: [audioRef(1)] });
  const pending = deferred();
  const calls = mockFetch([() => pending.promise, {}]);
  const { onClick } = panel.field('GenerationSubmitButton');
  const first = onClick();
  await onClick();
  assert.equal(panel.field('GenerationSubmitButton').disabled, true);
  assert.equal(calls.length, 1);
  pending.resolve(Response.json({ modelRef: model.modelRef, available: true, modes: model.video.modes, capabilitiesVersion: 'checked' }));
  await first;
  assert.deepEqual(panel.messages, []);
  assert.deepEqual(calls.map(({ options }) => options.method ?? 'GET'), ['GET', 'POST']);
  const body = JSON.parse(calls[1].options.body);
  assert.equal(body.expectedCapabilitiesVersion, 'checked');
  assert.equal(body.parameters.mode, 'full');
  assert.equal(body.modelRef, model.modelRef);
  assert.equal('videoCapability' in body, false);
  assert.equal(panel.field('GenerationSubmitButton').disabled, false);
});

test('带音频的能力读取失败禁止提交且释放按钮', async () => {
  const model = oneLinkVideo(163, 'doubao-seedance-2.0', '视频模型甲', {});
  const panel = await videoPanel([model], videoShot, { refImages: [imageRef], refAudios: [audioRef(3)] });
  const calls = mockFetch([() => Response.json({ error: { code: 'VIDEO_UNAVAILABLE' } }, { status: 503 })]);
  await panel.field('GenerationSubmitButton').onClick();
  assert.deepEqual(panel.messages, [['视频服务暂不可用，请稍后重试', 'error']]);
  assert.equal(calls.length, 1);
  assert.equal(panel.field('GenerationSubmitButton').disabled, false);
});

test('视频分镜切换模型后保留 MOV 参考，不兼容时拦截请求，切回后允许同一引用', async () => {
  const mov = { assetId: uuid(281), url: '/raw', contentType: 'video/quicktime', type: 'video' };
  const makeModel = (index, video) => ({
    ...customModel(index, '模型' + index, [textMode, { ...fullMode, parameters: {
      ...fullMode.parameters, allowedInputMedia: { image: ['image/jpeg'], video, audio: [] },
    } }]), providerKind: 'onelink',
  });
  const models = [makeModel(282, ['video/quicktime']), makeModel(283, ['video/mp4']), customModel(284, '自选', [fullMode])];
  const panel = await videoPanel(models, videoShot, { refImages: [], refVideos: [mov] });
  assert.equal(panel.field('GenerationSubmitButton').disabled, false);
  panel.field('GenerationModelField').onModelRefChange(models[1].modelRef);
  const editor = panel.field('ReferenceMediaEditor');
  assert.deepEqual(editor.inputFormats.active.video, ['video/mp4']);
  assert.equal(editor.refVideos[0].assetId, mov.assetId);
  assert.equal(mediaFormats.firstFormatIssue(editor.refVideos, editor.inputFormats.active.video), '当前模型不支持 MOV');
  const blocked = panel.field('GenerationSubmitButton');
  assert.equal(blocked.disabled, true);
  const calls = mockFetch([]);
  await blocked.onClick();
  assert.equal(calls.length, 0);
  for (const model of [models[0], models[2]]) {
    panel.field('GenerationModelField').onModelRefChange(model.modelRef);
    assert.equal(panel.field('ReferenceMediaEditor').refVideos[0].assetId, mov.assetId);
    assert.equal(panel.field('GenerationSubmitButton').disabled, false);
  }
});

test('分镜参考素材编辑器按将要使用的模式收窄文件框和选材范围', async () => {
  const hooks = renderHooks();
  const { ReferenceMediaEditor } = await components('ReferenceMediaEditor', ['ReferenceMediaEditor'], {
    ...hooks, useCallback: callback => callback, PanelUploadSlot: 'panel', FrameUploadSlot: 'frame',
    CurrentShotImagePickerPopover: 'picker',
  });
  const media = { image: ['image/heif'], video: ['video/webm'], audio: ['audio/mp4'] };
  const modes = {
    full: { allowedInputMedia: media }, text_to_video: { allowedInputMedia: { image: [], video: [], audio: [] } },
    first_frame: { allowedInputMedia: { image: ['image/jpeg'] } },
    start_end: { allowedInputMedia: { image: ['image/png'] } },
  };
  const inputFormats = videoCapabilities.storyboardInputFormats(modes, 'text_to_video');
  const render = inputFormats => hooks.render(ReferenceMediaEditor, {
    referenceMode: 'all', inputFormats, showRefImages: true, showRefVideo: true, showRefAudio: true,
  });
  for (const [validationType, accept] of [['image', 'image/heif,.heif'], ['video', 'video/webm,.webm'], ['audio', 'audio/mp4,.m4a']]) {
    const slot = findNode(render(inputFormats), node => node.props?.validationType === validationType);
    assert.equal(slot.props.accept, accept);
    assert.equal(slot.props.allowedInputFormats, media[validationType]);
    assert.equal(findNode(render({}), node => node.props?.validationType === validationType).props.accept, validationType + '/*');
  }
  const frames = videoCapabilities.storyboardInputFormats(modes, 'first_frame', { assetId: uuid(235) }, null);
  const frame = hooks.render(ReferenceMediaEditor, { referenceMode: 'frame', inputFormats: frames });
  assert.deepEqual(findNode(frame, node => node.props?.label === '首帧图').props.allowedInputFormats, ['image/jpeg']);
  assert.deepEqual(findNode(frame, node => node.props?.label === '尾帧图（可选）').props.allowedInputFormats, ['image/png']);
});

test('分镜与主体原件元数据参与批量预检，拒绝不兼容输入，提交不泄漏预览信息', async () => {
  const { dramaShotImageInput } = await import('../src/utils/DramaShotMediaTasks.js');
  const { normalizeSubjectImageModels } = await import('../src/components/subject/SubjectModelAdapter.js');
  const model = imageModel(285);
  model.image.parameters.allowedInputImageTypes = ['image/png'];
  const [subject] = normalizeSubjectImageModels([model]);
  const [choice] = storyboardModels.normalizeStoryboardModelList([model], 'image');
  assert.deepEqual(subject.allowedInputImageTypes, choice.imageParameters.allowedInputImageTypes);
  const ref = { assetId: uuid(286), contentType: 'image/webp', url: '/original', thumbnailUrl: '/thumb.png' };
  const draft = { references: [{ assetId: ref.assetId, mediaType: 'image' }] };
  const shot = { mainRefs: [], creationForm: { image: { refImages: [ref] } } };
  const inputReferences = shotInputReferences(shot, draft);
  const args = { model: model.modelRef, imageParameters: choice.imageParameters, inputReferences };
  assert.throws(() => dramaShotImageInput(args), /当前模型不支持 WebP/);
  assert.equal(mediaFormats.firstFormatIssue(inputReferences, subject.allowedInputImageTypes), '当前模型不支持 WebP');
  const videoCapability = { modelRef: model.modelRef, mode: { mode: 'full', parameters: {
    ...fullMode.parameters, allowedInputMedia: { image: [], video: [], audio: [] },
  } } };
  await assert.rejects(dramaShotVideoInput({ inputReferences, videoCapability }), /当前模型不支持 WebP/);
  const frameInputs = shotInputReferences(shot, { ...draft, firstFrameAssetId: ref.assetId }, null, null, { providerKind: 'custom' });
  assert.equal(frameInputs[0].contentType, 'image/webp');
  const payload = dramaShotImageInput({ ...args, imageParameters: { allowedInputImageTypes: ['image/webp'] } });
  assert.equal(payload.modelRef, model.modelRef);
  assert.doesNotMatch(JSON.stringify(payload), /inputReferences|original|contentType|allowedInputImageTypes/);
});
