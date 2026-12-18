import * as mediaFormats from '../src/utils/MediaInputFormats.js';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { transformWithOxc } from 'vite';
import { act, createElement } from 'react';
import { createTestViteServer } from './lib/create-test-vite-server.mjs';
import { mountMedia } from './lib/media-dom.mjs';
import { flush, hookFixture } from './lib/workbench-hook-harness.mjs';
import { deferred, mockFetch, request, storage } from './lib/mio-contract-harness.mjs';
import { OUTPAINT_SCENE, SMART_UPSCALE_SCENE } from '../src/utils/MediaEditPolicy.js';
import { getProviderModelMessage, IMAGE_EDIT_SCENES, resolvePublicErrorMessage } from '../src/utils/ProviderModelMessages.js';

const api = await import('../src/api/creation.js');
const { apiReadEditedImage, apiSubmitImageEdit } = await import('../src/api/ImageEdit.js');
const assets = await import('../src/api/assets.js');
const voices = await import('../src/api/voices.js');
const references = await import('../src/api/WorkbenchReferences.js');
const parameters = await import('../src/utils/WorkbenchParameters.js');
const history = await import('../src/utils/WorkbenchHistory.js');
const pending = await import('../src/utils/CreationPendingStore.js');
const { readWorkbenchPending, writeWorkbenchPending } = pending;
const { assetPickerCertifiedTypes } = await import('../src/components/assets/AssetPickerData.js');
const { getModelReferenceLimits, getReferenceLimitLabels, getReferenceLimitMessage, trimFilesToModelReferenceLimits } =
  await import('../src/components/creation/CreationFileUtils.js');
const { videoEditPayload } = await import('../src/api/VideoEdit.js');
const { getClonePresentation } = await import('../src/utils/VoiceClonePolicy.js');

const uuid = n => 'a0000000-0000-4000-8000-' + n.toString(16).padStart(12, '0');
const body = call => JSON.parse(call.options.body);
const imageSpec = {
  allowedAspectRatios: ['1:1'], allowedSizes: ['1024x1024'], defaultSize: null, maxN: 4, maxReferenceImages: 2,
};
const imageProtocol = {
  modes: ['generate', 'edit', 'outpaint'], mask: { format: 'png' }, references: { maxImages: 2 },
  async: { operations: ['generate'], maxQueries: 30, maxAgeSeconds: 900 },
};
const legacyImageFields = {
  operation: 'outpaint', async: true, maskAssetId: uuid(12), geometry: { left: 32 },
  quality: 'high', background: 'opaque', moderation: 'low', output_format: 'jpeg', output_compression: 80, user: 'old-user',
};
const baseVideoSpec = {
  ratios: ['16:9'], resolutions: ['720p'], durations: [4, 8], referenceDurations: [4], audioSettings: [],
  maxImages: 3, maxVideos: 3, maxAudios: 3, maxInputs: 6, maxSubjects: 0, maxSubjectImages: 0,
  generateAudio: true, maxPromptCodepoints: 5000, certifiedImages: false, certifiedVideos: false,
};
const videoMode = (mode, overrides = {}) => ({ mode, supported: true, parameters: { ...baseVideoSpec, ...overrides } });
const audioSpec = {
  speed: { min: 0.5, max: 2, default: 1 }, volume: { min: 0.1, max: 10, default: 1 },
  pitch: { min: -12, max: 12, default: 0 }, formats: ['mp3', 'wav'], defaultFormat: 'mp3',
  textMaxCodePoints: 8, textMaxBytes: 16, emotions: ['happy'],
  textMarkers: { pause: true, interjections: ['laughs'], segmentedEmotion: false },
  voiceModify: { pitch: { min: -100, max: 100 }, formats: ['mp3'], soundEffects: ['lofi_telephone'] },
};
const element = (type, props, ...children) => ({ type, props, children });
function find(node, accepts) {
  if (Array.isArray(node)) {
    for (const child of node) { const match = find(child, accepts); if (match) return match; }
  } else if (node && typeof node === 'object') {
    if (accepts(node)) return node;
    return find(node.children, accepts);
  }
}

async function components(path, names, imports) {
  const source = (await readFile(new URL(path, import.meta.url), 'utf8'))
    .replace(/^import[\s\S]*? from ['"][^'"]+['"];\n/gm, '').replace(/export (default )?/g, '');
  const { code } = await transformWithOxc(source, 'Component.jsx', { jsx: { runtime: 'classic', pragma: 'element', pragmaFrag: 'Fragment' } });
  const env = { element, Fragment: 'fragment', ...imports };
  return new Function(...Object.keys(env), code + '\nreturn {' + names.join(',') + '};')(...Object.values(env));
}

test('图片目录五字段与协议元数据分别生效，工作台只提交五个公开字段', async () => {
  const spec = parameters.imageCapabilities({ image: {
    parameters: imageSpec,
    adaptation: { metadata: { image: imageProtocol } },
  } });
  assert.deepEqual(spec, {
    ...imageSpec, operations: ['generate', 'edit'], allowMaskPng: true, allowOutpaintGeometry: false,
    async: imageProtocol.async, requiresAsync: true,
  });
  const editOnlyAsync = { ...imageProtocol, geometry: { unit: 'pixels', edges: ['left', 'top', 'right', 'bottom'] },
    async: { ...imageProtocol.async, operations: ['edit'] } };
  const second = parameters.imageCapabilities({ image: { parameters: imageSpec, adaptation: { metadata: { image: editOnlyAsync } } } });
  assert.deepEqual(second.operations, ['generate', 'edit', 'outpaint']);
  assert.equal(second.allowOutpaintGeometry, true);
  assert.equal(second.requiresAsync, false);
  const single = parameters.imageCapabilities({ image: { parameters: { ...imageSpec, maxN: 1, maxReferenceImages: 0 } } });
  assert.deepEqual(single.operations, []);
  assert.equal(single.async, null);
  assert.equal(parameters.imageCapabilities({ image: { parameters: null } }), null);
  assert.equal(parameters.imageReferenceAllowed(spec), true);
  assert.equal(parameters.imageReferenceAllowed(single), false);
  const oldFields = { ...legacyImageFields, imageAssetId: uuid(2) };
  assert.deepEqual(parameters.imageParameterIssues(single, oldFields), []);
  assert.deepEqual(parameters.imagePayloadParameters({ prompt: '山', n: 1, ...oldFields }, single), { prompt: '山' });
  assert.deepEqual(parameters.imagePayloadParameters({ prompt: '山', ...oldFields }, spec), { prompt: '山' });
  assert.throws(() => parameters.imagePayloadParameters({ prompt: '山', size: '1536x1024' }, spec), /size/);
  assert.throws(() => parameters.imagePayloadParameters({ prompt: '山', size: imageSpec.allowedSizes[0] }, { ...spec, allowedSizes: null }), /size/);
  assert.throws(() => parameters.imagePayloadParameters({ prompt: '山', aspect_ratio: '4:3' }, spec), /aspect_ratio/);
  assert.throws(() => parameters.imagePayloadParameters({ prompt: '山', n: 2 }, single), /参数 n/);
  assert.throws(() => parameters.imagePayloadParameters({ prompt: '山', n: 0 }, spec), /参数 n/);
  assert.throws(() => parameters.imagePayloadParameters({ prompt: '山', imageAssetIds: [uuid(1), uuid(1)] }, spec), /重复/);
  assert.throws(() => parameters.imagePayloadParameters({ prompt: '山', imageAssetIds: [uuid(3), uuid(1), uuid(2)] }, spec), /上限/);
  assert.throws(() => parameters.imagePayloadParameters({ prompt: '山', imageAssetIds: [uuid(1)] }, single), /上限/);
  const allowed = { prompt: '山', aspect_ratio: '1:1', size: '1024x1024', n: 4, imageAssetIds: [uuid(2), uuid(1)] };
  assert.deepEqual(parameters.imageParameterIssues(spec, { ...allowed, ...legacyImageFields }), []);
  assert.deepEqual(parameters.imagePayloadParameters({ ...allowed, ...oldFields }, spec), allowed);

  const calls = mockFetch([{ jobId: uuid(7), status: 'accepted' }]);
  await api.apiSubmitWorkbenchImage({
    requestId: uuid(9), modelRef: 'model-a', source: 'ignore', session_id: 'ignore',
    parameters: { ...allowed, ...legacyImageFields, imageAssetId: uuid(3), attachmentUrl: 'blob:ignore', save_to_assets: true },
  });
  assert.equal(calls[0].url, '/api/v1/compute/images');
  assert.deepEqual(body(calls[0]), { requestId: uuid(9), modelRef: 'model-a', parameters: allowed });
});

test('参考上限只取所选模型，添加时只校验新增类型，切模按明确的零上限裁剪', () => {
  const model = 'happyhorse-1.1-video-edit';
  const caps = { max_reference_images: 1, max_reference_videos: 0 };
  const grouped = { 'happyhorse-1.1': { max_reference_images: 5 } };
  assert.equal(getModelReferenceLimits(grouped, model), null);
  assert.equal(getModelReferenceLimits({ ...grouped, [model]: caps }, model), caps);
  const images = [{ type: 'image/png' }, { type: 'image/jpeg' }];
  const audio = { type: 'audio/mpeg' };
  const files = [...images, { type: 'video/mp4' }, audio];
  assert.deepEqual(getReferenceLimitLabels(files), []);
  assert.deepEqual(trimFilesToModelReferenceLimits(files), files);
  assert.deepEqual(getReferenceLimitLabels(files, caps, images), ['参考视频']);
  assert.equal(getReferenceLimitMessage(files, caps), '参考图、参考视频已达该模型的上限');
  assert.deepEqual(trimFilesToModelReferenceLimits(files, caps), [images[0], audio]);
});

test('能力控件、认证图片和认证视频显隐由当前接口返回决定', async () => {
  const { imageParameterOptions, videoParameterOptions } = await components(
    '../src/components/creation/CreationParameterOptions.jsx', ['imageParameterOptions', 'videoParameterOptions'],
    { Button: 'button', CreationParameterGroup: 'option-group', VIDEO_MODE_LABELS: parameters.VIDEO_MODE_LABELS },
  );
  let changed;
  const patch = (field, value) => { changed = [field, value]; };
  const image = parameters.imageCapabilities({ image: { parameters: imageSpec } });
  const imageOptions = imageParameterOptions({ spec: image, values: {}, patch });
  assert.deepEqual(imageOptions.countOptions, [1, 2, 3, 4]);
  assert.equal(imageOptions.showCount, true);
  const v = videoMode('full', { certifiedVideos: true, ratios: [], audioSettings: ['origin'] });
  assert.deepEqual(parameters.videoModes({ available: false, modes: [v] }), []);
  assert.deepEqual(parameters.videoModes({ available: true, modes: [v] }), [v]);
  assert.equal(parameters.videoReferenceControls(v).certifiedVideos, true);
  assert.equal(parameters.videoReferenceControls(v).certifiedImages, false);
  assert.deepEqual(assetPickerCertifiedTypes(['image', 'video', 'audio'], { certifiedImages: false, certifiedVideos: true, model: 'unrelated-model' }), ['video']);
  assert.deepEqual(assetPickerCertifiedTypes(['image', 'video'], { certifiedImages: false, certifiedVideos: false, model: 'doubao-seedance-2.0' }), []);
  assert.deepEqual(assetPickerCertifiedTypes(['image', 'video'], { model: 'doubao-seedance-2.0' }), []);
  assert.deepEqual(assetPickerCertifiedTypes(['image', 'video', 'audio'], { includeSeedanceLibrary: true }), ['image', 'video']);
  assert.deepEqual(assetPickerCertifiedTypes(['image', 'video'], { certifiedImages: true, certifiedVideos: false, includeSeedanceLibrary: true }), ['image']);
  const video = videoParameterOptions({ modes: [videoMode('first_frame'), v], mode: v, values: {}, patch });
  assert.equal(video.params.showRatio, false);
  assert.deepEqual(video.refMode.options.map(option => [option.value, option.icon]), [['first_frame', 'frame'], ['full', undefined]]);
  const sound = find(video.params.extraSettings, node => node.props?.label === '声音设置');
  const group = sound.type(sound.props);
  assert.deepEqual(group.props.options, [{ value: '', label: '默认' }, { value: 'origin', label: '保留原声' }]);
  group.props.onChange('origin');
  assert.deepEqual(changed, ['audioSetting', 'origin']);
  group.props.onChange('');
  assert.deepEqual(changed, ['audioSetting', undefined]);
});

test('单张模型沿用图片胶囊与浮层，显示实际默认尺寸并选中 1 张', async () => {
  const { imageParameterOptions } = await components('../src/components/creation/CreationParameterOptions.jsx',
    ['imageParameterOptions'], { Button: 'button', CreationParameterGroup: 'option-group' });
  let opened = false;
  const { ParamsSelector } = await components('../src/components/creation/CreationImageParamsSelector.jsx', ['ParamsSelector'], {
    RatioIcon: 'ratio-icon', FONT: 'test-font', useCreationPopoverBounds: () => null, useEffect() {},
    useRef: current => ({ current }), useState: () => [opened, update => { opened = update(opened); }],
  });
  const spec = parameters.imageCapabilities({ image: { parameters: { ...imageSpec, maxN: 1,
    defaultSize: '1920x1080', allowedSizes: ['1920x1080', '1024x1024'] }, adaptation: { metadata: { image: imageProtocol } } } });
  const sent = {};
  const options = imageParameterOptions({ spec, values: {}, patch: (key, value) => { sent[key] = value; } });
  const collapsed = ParamsSelector(options);
  const trigger = find(collapsed, node => node.props?.['aria-label'] === '图片参数');
  assert.equal(trigger.props['aria-expanded'], false);
  assert.ok(find(trigger, node => node.children.includes('1920x1080')));
  assert.ok(find(trigger, node => node.children.includes('1张')));
  assert.deepEqual(sent, {});
  trigger.props.onClick();
  const panel = find(ParamsSelector(options), node => node.props?.style?.width === '320px');
  assert.ok(panel);
  assert.ok(find(panel, node => node.children.includes('数量')));
  assert.ok(find(panel, node => node.type === 'button' && node.children.includes('1张')).props.style.boxShadow.includes('inset'));
  assert.equal(find(panel, node => node.type === 'button' && node.children.includes('2张')), undefined);
  assert.equal(options.extraSettings, undefined);
  assert.doesNotMatch(JSON.stringify(panel), /图片操作|自定义|PNG 蒙版|扩图|画质|背景|审核|输出格式|压缩质量|异步生成/);
  find(panel, node => node.type === 'button' && node.children.includes('1024x1024')).props.onClick();
  assert.deepEqual(sent, { size: '1024x1024' });
  assert.deepEqual(parameters.imagePayloadParameters({ ...sent, prompt: 'p' }, spec), { size: '1024x1024', prompt: 'p' });

  const restored = { n: 4 };
  const stale = imageParameterOptions({ spec, values: restored, patch: (key, value) => { restored[key] = value; } });
  assert.equal(stale.count, 1);
  assert.match(parameters.imageParameterIssues(spec, restored)[0], /（4），请重新选择数量/);
  find(ParamsSelector(stale), node => node.type === 'button' && node.children.includes('1张')).props.onClick();
  assert.deepEqual(parameters.imageParameterIssues(spec, restored), []);
  assert.deepEqual(parameters.imagePayloadParameters({ ...restored, prompt: 'p' }, spec), { prompt: 'p' });
});

test('图片目录无比例和分辨率选项时仍可选择默认，清除旧值后提交省略对应字段', async () => {
  const { imageParameterOptions } = await components('../src/components/creation/CreationParameterOptions.jsx', ['imageParameterOptions'], {});
  const { ParamsSelector } = await components('../src/components/creation/CreationImageParamsSelector.jsx', ['ParamsSelector'], {
    RatioIcon: 'ratio-icon', FONT: 'test-font', useCreationPopoverBounds: () => null, useEffect() {},
    useRef: current => ({ current }), useState: () => [true, () => {}],
  });
  const spec = parameters.imageCapabilities({ image: { parameters: {
    allowedAspectRatios: [], allowedSizes: null, defaultSize: null, maxN: 1, maxReferenceImages: 0,
  } } });
  const values = { aspect_ratio: '1:1', size: '1024x1024' };
  assert.equal(parameters.imageParameterIssues(spec, values).length, 2);
  const patch = (key, value) => {
    assert.equal(value, undefined);
    delete values[key];
  };
  const panel = find(ParamsSelector(imageParameterOptions({ spec, values, patch })), node => node.props?.style?.width === '320px');
  const groups = panel.children.filter(group => group?.type === 'div');
  assert.deepEqual(groups.map(group => group.children[0].children[0]), ['比例', '分辨率', '数量']);
  for (const group of groups.slice(0, 2)) {
    const [choices] = group.children[1].children;
    assert.equal(choices.length, 1);
    const [choice] = choices;
    assert.ok(choice.children.includes('默认'));
    choice.props.onClick();
  }
  assert.deepEqual(values, {});
  assert.deepEqual(parameters.imageParameterIssues(spec, values), []);
  assert.deepEqual(parameters.imagePayloadParameters({ ...values, prompt: '山' }, spec), { prompt: '山' });
});

test('工作台切到单张模型时清除多张选择，普通参考图入口随数量开放', async () => {
  const { selectWorkbenchModel } = await import('../src/components/creation/useWorkbenchModels.js');
  const models = [
    { modelRef: 'multi', image: { parameters: imageSpec } },
    { modelRef: 'single', image: { parameters: { ...imageSpec, maxN: 1, maxReferenceImages: 0 },
      adaptation: { metadata: { image: imageProtocol } } } },
  ];
  let slot = 0;
  const state = [];
  const { CreationInputCard } = await components('../src/components/creation/CreationInputCard.jsx', ['CreationInputCard'], {
    ...parameters, ...mediaFormats, selectWorkbenchModel, CreationInputSurface: 'creation-input', ALLOWED_IMAGE_EXTS: ['.png'],
    captureCreationDraftScope: () => ({}), useRef: current => ({ current }), useEffect() {}, useCallback: callback => callback,
    useWorkbenchVideoCapabilities: () => ({}), useCreationPromptInteraction: () => ({}), interjectionLabels: () => [],
    useWorkbenchReferences: () => ({ items: [] }),
    useState(initial) {
      const index = slot++;
      if (!(index in state)) state[index] = typeof initial === 'function' ? initial() : initial;
      return [state[index], update => { state[index] = typeof update === 'function' ? update(state[index]) : update; }];
    },
  });
  const render = () => {
    slot = 0;
    return CreationInputCard({ genType: 'image', modelDirectory: { models, defaultModel: models[0] } });
  };
  const first = render().props;
  assert.equal(first.upload.hideMediaUpload, false);
  first.controls.imageParams.patch('n', 4);
  const multi = render();
  assert.equal(multi.props.controls.imageParams.values.n, 4);
  multi.props.controls.onModelChange('single');
  const single = render();
  const { spec, values } = single.props.controls.imageParams;
  assert.equal(spec.maxN, 1);
  assert.equal(single.props.upload.hideMediaUpload, true);
  assert.deepEqual(values, {});
  assert.deepEqual(parameters.imagePayloadParameters({ ...values, prompt: 'p' }, spec), { prompt: 'p' });
  assert.equal(find(single, node => node.type === 'input' && node.props?.type === 'file'), undefined);
});

test('配音保留原两行、合法零滑杆、能力内的标记与效果器', async () => {
  const { CreationParamsControls } = await components('../src/components/creation/CreationParamsControls.jsx',
    ['CreationParamsControls'], { CreationDubbingAdvancedToolbar: 'actions' });
  const { CreationDubbingParams } = await components('../src/components/creation/CreationInputSurface.jsx',
    ['CreationDubbingParams'], { DubbingAdjust: 'adjust', CreationDubbingAdvancedToolbar: 'effects', Button: 'Button',
      paramsChevron: 'arrow.svg', useState: initial => [initial, () => {}] });
  const { DubbingAdjust, DubbingRangeControl } = await components('../src/components/creation/CreationDubbingAdjust.jsx', ['DubbingAdjust', 'DubbingRangeControl'], {
    FONT: 'test-font', useCreationPopoverBounds: () => null, useEffect() {},
    useRef: current => ({ current }), useState: () => [true, () => {}],
  });
  const settings = { paramsExpanded: true, pitch: 0, ranges: { pitch: { min: -3, max: 2, default: 1 } },
    promptCharacterCount: 4, promptCharacterLimit: audioSpec.textMaxCodePoints,
    showEmotion: false, showPause: true, showInterjections: true, effectSpec: null };
  const controls = CreationParamsControls({ genType: 'dubbing', dubbingParams: settings,
    DubbingAdjust: 'dubbing-params', GenTypeSelector: 'type', ModelSelector: 'model' });
  const actions = find(controls, node => node.type === 'actions');
  assert.equal(actions.props.showEmotion, false);
  assert.equal(actions.props.showPause, true);
  assert.equal(actions.props.showInterjections, true);
  const lower = CreationDubbingParams(find(controls, node => node.type === 'dubbing-params').props);
  assert.equal(find(lower, node => node.type === 'effects'), undefined);
  assert.ok(find(lower, node => node.children.includes(audioSpec.textMaxCodePoints)));
  const menu = DubbingAdjust(find(lower, node => node.type === 'adjust').props);
  const pitch = find(menu, node => node.type === DubbingRangeControl);
  assert.equal(pitch.props.value, 0);
  const range = find(DubbingRangeControl(pitch.props), node => node.props?.type === 'range');
  assert.deepEqual([range.props.min, range.props.max, range.props.value], [-3, 2, 0]);
});

test('首尾帧从输入弹窗透传为单选图片且关闭清理；认证来源对该次选择禁用', async () => {
  const { CreationInputOverlays } = await components('../src/components/creation/CreationInputOverlays.jsx', ['CreationInputOverlays'], {
    CreationAssetPickerModal: 'workbenchPicker', DubbingVoiceModal: 'voiceModal',
  });
  const { CreationAssetPickerModal } = await components('../src/components/creation/CreationAssetPickerModal.jsx', ['CreationAssetPickerModal'], { AssetPickerModal: 'picker' });
  let cleared = 0;
  const tree = CreationInputOverlays({ frameAssetTarget: 'lastFrame', certifiedImages: true, certifiedVideos: true,
    assetPickerOpen: true, onFrameAssetTargetClear: () => cleared++, onAssetConfirm: () => false });
  const pickerProps = CreationAssetPickerModal(find(tree, node => node.type === 'workbenchPicker').props).props;
  assert.equal(pickerProps.selectionMode, 'single');
  assert.equal(pickerProps.accept, 'image');
  assert.equal(pickerProps.certifiedImages, false);
  assert.equal(pickerProps.certifiedVideos, false);
  assert.equal(pickerProps.onConfirm([]), false);
  pickerProps.onClose();
  assert.equal(cleared, 1);
});

test('全能参考允许仅凭提示词提交 full，仍拦截空提示词和要求画面的纯音频', async () => {
  const full = videoMode('full', { referenceAudioRequiresVisual: true });
  assert.deepEqual(parameters.videoParameterIssues({ mode: 'full', references: [] }, full), []);
  const payload = parameters.videoPayloadParameters({ mode: 'full', prompt: '山谷' }, full);
  const calls = mockFetch([{ id: uuid(8), state: 'accepted' }]);
  await api.apiSubmitWorkbenchVideo({ requestId: uuid(4), modelRef: 'v-model', expectedCapabilitiesVersion: 'v1', parameters: payload });
  assert.deepEqual(body(calls[0]).parameters, { mode: 'full', prompt: '山谷' });
  assert.throws(() => parameters.videoPayloadParameters({ mode: 'full', prompt: ' ' }, full), /请输入视频提示词/);
  const audio = { assetId: uuid(3), mediaType: 'audio' };
  assert.throws(() => parameters.videoPayloadParameters({ ...payload, references: [audio] }, full), /音频参考需要同时添加/);
});

test('视频参考按顺序混用单源资产和认证素材；模式及上限由声明约束', async () => {
  const video = videoMode('full', { certifiedVideos: true });
  const media = { [uuid(2)]: { mediaType: 'video' } };
  const raw = { mode: 'full', prompt: '走路', durationSeconds: 4,
    references: [{ assetId: uuid(1), mediaType: 'image', role: 'reference_image', url: 'https://temporary.test/ignored' },
      { materialId: uuid(2), title: '本地显示名称' }, { assetId: uuid(3), mediaType: 'audio' }] };
  const allowed = parameters.videoPayloadParameters(raw, video, media);
  const calls = mockFetch([{ id: uuid(8), state: 'accepted' }]);
  await api.apiSubmitWorkbenchVideo({ requestId: uuid(4), modelRef: 'v-model', expectedCapabilitiesVersion: 'v1', source: 'ignore', parameters: allowed });
  assert.deepEqual(body(calls[0]), {
    requestId: uuid(4), modelRef: 'v-model', expectedCapabilitiesVersion: 'v1',
    parameters: { mode: 'full', prompt: '走路', durationSeconds: 4, references: [
      { assetId: uuid(1), mediaType: 'image', role: 'reference_image' }, { materialId: uuid(2) }, { assetId: uuid(3), mediaType: 'audio' },
    ] },
  });
  assert.throws(() => parameters.packVideoReference({ assetId: uuid(1), materialId: uuid(2) }), /一种素材|一个已就绪/);
  assert.throws(() => parameters.videoPayloadParameters(raw, videoMode('full'), media), /认证/);
  const mixed = { mode: 'video_ref', prompt: '镜头', references: [
    { assetId: uuid(1), mediaType: 'video' }, { assetId: uuid(4), mediaType: 'video' },
    { assetId: uuid(2), mediaType: 'image' }, { assetId: uuid(3), mediaType: 'audio' },
  ] };
  assert.equal(parameters.videoPayloadParameters(mixed, videoMode('video_ref')).references.length, 4);
  assert.throws(() => parameters.videoPayloadParameters(mixed, videoMode('video_ref', { maxVideos: 1 })), /数量/);
  for (const mode of ['video_ref', 'video_edit']) {
    assert.throws(() => parameters.videoPayloadParameters({ ...mixed, mode, references: mixed.references.slice(2) }, videoMode(mode)), /至少需要一段参考视频/);
  }
});

test('视频能力过期重读一次，禁止悄悄重发并给四类认证错误明确提示', async () => {
  const modelRef = 'one/link';
  const calls = mockFetch([
    () => Response.json({ error: { code: 'VIDEO_CAPABILITIES_STALE', message: 'VIDEO_CAPABILITIES_STALE' } }, { status: 409 }),
    { available: true, capabilitiesVersion: 'new' },
  ]);
  await assert.rejects(api.submitVersionedVideo({ modelRef, requestId: uuid(1), expectedCapabilitiesVersion: 'old',
    parameters: { mode: 'text_to_video', prompt: '文字' } }, { reload: async ref => api.apiGetWorkbenchVideoCapabilities(ref) }),
  { code: 'VIDEO_CAPABILITIES_STALE', message: /重新发送/ });
  assert.deepEqual(calls.map(call => [call.options.method ?? 'GET', call.url]), [
    ['POST', '/api/v1/compute/videos'], ['GET', '/api/v1/compute/video-capabilities/one%2Flink'],
  ]);
  for (const code of ['VIDEO_MATERIAL_MODE_UNSUPPORTED', 'MATERIAL_NOT_FOUND', 'MATERIAL_NOT_ACTIVE', 'MATERIAL_VERIFICATION_UNAVAILABLE']) {
    assert.match(api.workbenchErrorMessage({ code, message: code }), /认证素材/);
  }
});

test('工作台能力过期重读一次后透出原始拒绝说明，不重新提交', async () => {
  const code = 'VIDEO_CAPABILITIES_STALE';
  const calls = mockFetch([
    () => Response.json({ error: { code, message: 'stale' } }, { status: 409 }),
    { available: true, capabilitiesVersion: 'new' },
  ]);
  await assert.rejects(api.submitVersionedVideo({
    modelRef: 'one/link', requestId: uuid(1), expectedCapabilitiesVersion: 'old',
    parameters: { mode: 'text_to_video', prompt: '文字' },
  }, { reload: api.apiGetWorkbenchVideoCapabilities }), { code, message: 'stale' });
  assert.deepEqual(calls.map(call => call.options.method ?? 'GET'), ['POST', 'GET']);
});

test('工作台区分本地 HTTP 默认提示与服务端同名说明，保留错误对象原文', async () => {
  const code = 'VIDEO_UNAVAILABLE';
  const raw = '请求失败（503）';
  for (const [message, expected] of [[undefined, '视频服务暂不可用，请稍后重试'], [raw, raw], ['SAFETY_BLOCKED', 'SAFETY_BLOCKED']]) {
    const calls = mockFetch([() => Response.json({ error: { code, message } }, { status: 503 })]);
    await assert.rejects(api.apiGetWorkbenchVideoCapabilities('model'), error => {
      assert.equal(error.message, message ?? raw);
      assert.equal(api.workbenchErrorMessage(error), expected);
      return error.status === 503 && error.code === code;
    });
    assert.equal(calls.length, 1);
  }
});

test('工作台扩图仅在缺少公开说明或收到同名码时补场景提示', async () => {
  const code = 'IMAGE_INPUT_INVALID';
  for (const [message, expected] of [
    [undefined, '图片或扩图范围无效，请检查原图和画布范围'],
    ['请求失败（400）', '请求失败（400）'],
    [code, '图片或扩图范围无效，请检查原图和画布范围'],
    ['扩图边距超出上限', '扩图边距超出上限'],
    ['SAFETY_BLOCKED', 'SAFETY_BLOCKED'],
  ]) {
    const calls = mockFetch([() => Response.json({ error: { code, message } }, { status: 400 })]);
    await assert.rejects(api.apiSubmitWorkbenchImage({
      requestId: uuid(9), sceneKey: OUTPAINT_SCENE,
      parameters: { prompt: '延展背景', geometry: { left: 20, right: 0, top: 0, bottom: 0 }, imageAssetIds: [uuid(10)] },
    }), { status: 400, code, message: expected });
    assert.equal(calls.length, 1);
  }
});

test('工作台智能超清和指定模型提交缺少说明时按各自上下文兜底，二次解析保留场景', async () => {
  const cases = [
    [{ sceneKey: SMART_UPSCALE_SCENE }, 'IMAGE_OPERATION_UNSUPPORTED', '智能超清场景不支持当前图片比例和画质组合'],
    [{ modelRef: 'image' }, 'IMAGE_INPUT_INVALID', '图片参数或参考素材不受当前模型支持，请核对后再试。'],
  ];
  for (const [target, code, expected] of cases) {
    const calls = mockFetch([() => Response.json({ error: { code } }, { status: 400 })]);
    await assert.rejects(api.apiSubmitWorkbenchImage({
      requestId: uuid(9), ...target, parameters: { prompt: '高山', imageAssetIds: [uuid(10)] },
    }), error => {
      assert.equal(error.message, expected);
      assert.equal(api.workbenchErrorMessage(error), expected);
      return error.status === 400 && error.code === code;
    });
    assert.equal(calls.length, 1);
  }
});

test('工作台提交被明确拒绝时反馈具体原因，能力重读失败和切换模型均不重发', async t => {
  globalThis.localStorage = storage();
  const hook = await hookFixture('../../src/components/creation/useCreationGeneration.js', 'useCreationGeneration',
    { ...api, ...pending, ...request });
  t.after(hook.unmount);
  const reports = [];
  const props = { userId: 'workbench', onReport: (...args) => reports.push(args) };
  const modelRef = 'custom:model:' + uuid(1);
  const audio = { modelRef, voiceRef: uuid(2), text: '你好' };
  const video = { modelRef, expectedCapabilitiesVersion: 'old', parameters: { mode: 'text_to_video', prompt: '山谷' } };
  const reject = (code, status) => () => Response.json({ error: { code, message: code, requestId: uuid(4) } }, { status });
  for (const [input, code, status, expected] of [
    [audio, 'VOICE_NOT_FOUND', 404, /音色.*配音模型.*重新选择/],
    [audio, 'AUDIO_CONCURRENCY_LIMIT', 429, /配音并发.*上限/],
    [audio, 'CUSTOM_PROVIDER_DISABLED', 403, /自定义服务商.*已关闭/],
    [audio, 'PROVIDER_DISABLED', 409, /^此服务商已停用$/],
    [video, 'CUSTOM_PROVIDER_LOOPBACK_DISABLED', 403, /未开启.*回环/],
    [video, 'VIDEO_INPUT_INVALID', 400, /视频参数或参考素材/],
    [video, 'VIDEO_MODE_UNSUPPORTED', 400, /不支持当前视频模式/],
    [video, 'VIDEO_QUOTA_EXCEEDED', 429, /视频并发.*上限/],
  ]) {
    const calls = mockFetch([reject(code, status)]);
    const type = input === audio ? 'audio' : 'video';
    assert.equal(await hook.render(props).submit(type, () => input), false);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].options.method, 'POST');
    assert.equal(body(calls[0]).modelRef, modelRef);
    assert.equal(hook.render(props).submitting, null);
    assert.equal(reports.length, 1);
    assert.match(reports.pop()[1], expected);
  }
  let scope;
  const capabilities = await hookFixture('../../src/components/creation/useWorkbenchModels.js', 'useWorkbenchVideoCapabilities', {
    ...api, ...request, useMemo: create => (scope ??= create()),
  });
  t.after(capabilities.unmount);
  const disabled = mockFetch([{ available: true, modelRef, capabilitiesVersion: 'old', modes: [] },
    reject('VIDEO_CAPABILITIES_STALE', 409), { available: false, modelRef, unavailableReason: 'PROVIDER_DISABLED' }]);
  const { reload } = capabilities.render(modelRef);
  await flush();
  assert.equal(await hook.render(props).submit('video', () => video, reload), false);
  assert.equal(capabilities.render(modelRef).error, '此服务商已停用');
  assert.equal(reports.pop()[1], '视频模型能力已变化，此服务商已停用');
  assert.deepEqual(disabled.map(call => call.options.method ?? 'GET'), ['GET', 'POST', 'GET']);
  for (const reason of [new TypeError('连接中断'), new DOMException('切换模型', 'AbortError')]) {
    const calls = mockFetch([reject('VIDEO_CAPABILITIES_STALE', 409), () => { throw reason; }]);
    assert.equal(await hook.render(props).submit('video', () => video, api.apiGetWorkbenchVideoCapabilities), false);
    assert.deepEqual(calls.map(call => call.options.method ?? 'GET'), ['POST', 'GET']);
    assert.equal(hook.render(props).submitting, null);
    if (reason.name === 'AbortError') assert.deepEqual(reports, []);
    else assert.match(reports.pop()[1], /视频模型能力.*读取失败/);
    assert.deepEqual(hook.render(props).jobs, []);
  }
});

test('配音统一提交、取消、恢复、作品查询与合法零，分段标记原文保持并明确校验', async () => {
  assert.deepEqual(parameters.audioParameterIssues({ pitch: 0, voiceModify: { pitch: 0 } }, audioSpec), []);
  assert.match(parameters.audioParameterIssues({ pitch: 0.5 }, audioSpec)[0], /pitch/);
  assert.match(parameters.audioParameterIssues({ voiceModify: {} }, audioSpec)[0], /voiceModify/);
  assert.throws(() => parameters.validateAudioText('😀😀😀😀😀', audioSpec), /字节/);
  assert.throws(() => parameters.validateAudioText('甲{开心}乙', audioSpec), /分段情绪/);
  const calls = mockFetch([{ jobId: uuid(4) }, {}, {}, { items: [], nextCursor: null }, { recordId: uuid(5) }]);
  await api.apiSubmitWorkbenchAudio({ requestId: uuid(3), modelRef: 'audio', voiceRef: uuid(2), text: '甲<#1#>乙',
    parameters: { pitch: 0, voiceModify: { pitch: 0, private: 'ignore' }, remoteUrl: 'blob:ignore' }, source: 'ignore' });
  await api.apiCancelWorkbenchAudio(uuid(4));
  await api.apiRecoverWorkbenchJob('audio', uuid(4));
  await api.apiListWorkbenchAudioRecords({ before: uuid(5), limit: 5 });
  await api.apiGetWorkbenchAudioRecord(uuid(5));
  assert.deepEqual(body(calls[0]), { requestId: uuid(3), modelRef: 'audio', voiceRef: uuid(2), text: '甲<#1#>乙',
    mode: 'standard', parameters: { pitch: 0, voiceModify: { pitch: 0 } } });
  assert.deepEqual(calls.slice(1, 3).map(body), [{}, {}]);
  assert.match(calls[3].url, /\/audio\/records\?before=.*&limit=5$/);
  assert.equal(calls[4].url, '/api/v1/audio/records/' + uuid(5));
});

test('录音样本复用 signed PUT 和 complete，克隆只传脚本标识；删除音色无正文也无 Content-Type', async () => {
  const file = new File(['fake WAV sample for transport'], 'voice.wav');
  const assetId = uuid(10);
  const headers = { 'x-cos-acl': 'private', 'x-cos-forbid-overwrite': 'true' };
  const calls = mockFetch([
    { assetId, uploadUrl: 'https://cos.test/put', uploadHeaders: headers },
    () => new Response('', { status: 200 }),
    { assetId, status: 'ready' },
    { jobId: uuid(20), voiceRef: uuid(21), status: 'queued' },
    () => new Response(null, { status: 204 }),
    { favorite: false }, { status: 'connected', count: 0 },
  ]);
  const input = { requestId: uuid(2), modelRef: 'clone', name: '  旁白  ', file, scriptId: 'S10',
    sampleAuthorization: true, tags: ['电台播音', '电台播音', '教学'], notes: '说明',
    recordingText: '不得传输', auditionText: '不得传输' };
  await voices.apiCloneRecordedVoice(input);
  await voices.apiDeleteCustomVoice(uuid(21));
  await voices.apiSetVoiceFavorite(uuid(22), false);
  await voices.apiRefreshVoices();
  assert.deepEqual(body(calls[0]), { filename: 'voice.wav', contentType: 'audio/wav', size: file.size });
  assert.deepEqual(calls[1].options.headers, headers);
  assert.equal(calls[1].options.credentials, 'omit');
  assert.deepEqual(body(calls[2]), {});
  assert.deepEqual(body(calls[3]), { requestId: uuid(2), modelRef: 'clone', sampleAssetId: assetId, name: '旁白',
    sampleAuthorization: true, previewTextVersion: 'voice_preview_zh_v1', scriptId: 'S10', scriptVersion: 'recording_zh_v1',
    tags: ['电台播音', '教学'], notes: '说明' });
  assert.equal(calls[4].options.method, 'DELETE');
  assert.equal(calls[4].options.body, undefined);
  assert.equal(calls[4].options.headers.has('Content-Type'), false);
  assert.deepEqual(body(calls[5]), { favorite: false });
  assert.deepEqual(body(calls[6]), {});
  assert.throws(() => voices.buildVoiceClonePayload({ ...input, scriptId: 'S00' }), /脚本/);
  assert.throws(() => voices.buildVoiceClonePayload({ ...input, sampleAuthorization: false }), /授权/);
});

test('重新编辑用 historyId 一次重签有序资产和认证身份，失效项可见，remote-only 仍可作为参考', async () => {
  const asset = uuid(1), remote = uuid(2), unavailable = uuid(3), historyId = uuid(4);
  const calls = mockFetch([{ assets: [{ assetId: asset, available: true, originalUrl: 'https://cos.test/ref', size: 67 },
    { assetId: unavailable, available: false }], materials: [{ materialId: remote, available: true, previewUnavailable: true }] }]);
  const item = { historyId, mediaType: 'video', sourceSnapshot: { modelRef: 'gone', parameters: { mode: 'full', prompt: '旧', obsoleteOption: true, references: [
    { assetId: asset, mediaType: 'image' }, { materialId: remote }, { assetId: unavailable, mediaType: 'audio' },
  ] } } };
  const restored = await history.restoreWorkbenchSnapshot(item, {
    resolve: assets.resolveAssets, getMaterial: async () => ({ state: 'active', assetType: 'image' }),
  });
  assert.deepEqual(body(calls[0]), { historyId, assetIds: [asset, unavailable], materialIds: [remote] });
  assert.deepEqual(restored.references.map(ref => [ref.assetId ?? ref.materialId, ref.available]), [[asset, true], [remote, true], [unavailable, false]]);
  assert.equal(restored.references[1].previewUnavailable, true);
  assert.equal(restored.references[1].assetId, undefined);
  assert.match(parameters.videoParameterIssues(restored.parameters, videoMode('full'), { [remote]: { mediaType: 'image' } })[0], /obsoleteOption/);
  assert.equal(restored.modelRef, 'gone');
  const audio = await history.restoreWorkbenchSnapshot({ historyId, mediaType: 'audio',
    sourceSnapshot: { modelRef: 'tts', voiceRef: uuid(7), text: '你好{开心}', mode: 'standard', parameters: { pitch: 0 } } }, {
    resolve: () => assert.fail('无引用不能发空 resolve'), getVoice: async () => { throw Object.assign(new Error('not found'), { status: 404 }); },
  });
  assert.equal(audio.voice.generationAvailable, false);
  assert.equal(audio.parameters.pitch, 0);
  assert.equal(audio.prompt, '你好{开心}');
});

test('旧图片历史只回填公开参数，按 historyId 重签原参考图并保留顺序', async () => {
  const historyId = uuid(8), first = uuid(2), second = uuid(1);
  const settings = { aspect_ratio: '1:1', size: '1024x1024', n: 2 };
  const item = { historyId, mediaType: 'image', displayPrompt: null, sourceSnapshot: { modelRef: 'image-model', parameters: {
    prompt: '跟随参考图顺序', ...settings, imageAssetIds: [first, second, first], ...legacyImageFields,
  } } };
  const secondAsset = { assetId: second, available: true, originalUrl: 'https://cos.test/2' };
  const calls = mockFetch([{ assets: [secondAsset,
    { assetId: first, available: true, originalUrl: 'https://cos.test/1' }], materials: [] }, { assets: [secondAsset], materials: [] }]);
  const next = await history.restoreWorkbenchSnapshot(item, { resolve: assets.resolveAssets });
  assert.equal(next.modelRef, 'image-model');
  assert.equal(next.prompt, '跟随参考图顺序');
  assert.deepEqual(next.parameters, settings);
  assert.deepEqual(next.references.map(ref => [ref.assetId, ref.available, ref.inputHistoryId, ref.slot]), [
    [first, true, historyId, undefined], [second, true, historyId, undefined],
  ]);
  assert.deepEqual(body(calls[0]), { historyId, assetIds: [first, second], materialIds: [] });
  const savedSingle = { ...item, sourceSnapshot: { modelRef: 'image-model', parameters: {
    ...legacyImageFields, prompt: '旧单图参考', n: 1, imageAssetId: second,
  } } };
  const single = await history.restoreWorkbenchSnapshot(savedSingle, { resolve: assets.resolveAssets });
  assert.deepEqual(single.parameters, { n: 1 });
  assert.deepEqual(single.references.map(ref => [ref.assetId, ref.available]), [[second, true]]);
  assert.deepEqual(body(calls[1]), { historyId, assetIds: [second], materialIds: [] });
  assert.deepEqual(history.workbenchSnapshotSlots('image', { maskAssetId: legacyImageFields.maskAssetId }), []);
  assert.equal(item.sourceSnapshot.parameters.operation, 'outpaint');
});

test('智能超清历史的通用重新编辑提示缺少可复用参数且不发起请求', async () => {
  const calls = mockFetch([]);
  const card = { historyId: uuid(8), mediaType: 'image', displayPrompt: null,
    sourceSnapshot: { sceneKey: 'image.smart_upscale', parameters: { prompt: '提高清晰度', size: '4K', imageAssetIds: [uuid(2)] } },
  };
  assert.deepEqual(await history.restoreWorkbenchSnapshot(card, { resolve: assets.resolveAssets }), {
    parameters: {}, references: [], prompt: '', unavailable: '这条历史缺少可重用的生成参数，请核对后手动编辑',
  });
  assert.equal(calls.length, 0);
});

test('按 taskId 和原输出索引归组，历史清空的 0 与视频时长 0 均保留', async () => {
  const rows = [{ historyId: uuid(1), taskId: uuid(7), outputIndex: 2 }, { historyId: uuid(2), taskId: uuid(8), outputIndex: 0 },
    { historyId: uuid(3), taskId: uuid(7), outputIndex: 0 }];
  const groups = history.groupWorkbenchHistory([...rows, rows[2]]);
  assert.deepEqual(groups.map(group => group.outputs.map(item => item.outputIndex)), [[0, 2], [0]]);
  assert.equal(history.toWorkbenchCard({ ...rows[1], mediaType: 'video', preview: { durationSeconds: 0 } }).duration, 0);
  const calls = mockFetch([{ clearedCount: 0 }]);
  assert.deepEqual(await assets.apiClearAssetHistory({ requestId: uuid(9), mediaType: 'video' }), { clearedCount: 0 });
  assert.deepEqual(body(calls[0]), { requestId: uuid(9), source: 'workbench', mediaType: 'video' });
});

test('工作台历史仅批量补签缺预览的行，分页、原索引和按 historyId 重新编辑保留', async t => {
  const row = n => ({
    historyId: uuid(100 + n), taskId: uuid(200 + n), outputIndex: 0, assetId: uuid(300 + n),
    mediaType: 'video', available: true, displayName: `作品 ${n}`,
  });
  const listPreview = {
    originalUrl: 'https://cos.test/original.mp4', thumbnailUrl: 'https://cos.test/thumbnail.jpg',
    posterUrl: 'https://cos.test/poster.jpg', previewVideoUrl: 'https://cos.test/preview.mp4',
    hlsUrl: `/api/v1/compute/media/${uuid(402)}/hls`,
  };
  const firstPage = Object.entries(listPreview).map(([field, url], index) => ({ ...row(index), preview: { [field]: url } }));
  firstPage.push({ ...row(10), preview: { originalUrl: listPreview.originalUrl, hlsUrl: listPreview.hlsUrl } });
  const referenceId = uuid(401);
  const ready = { ...row(5), preview: { ...listPreview, expiresIn: 300 },
    sourceSnapshot: { modelRef: 'model-a', parameters: { prompt: '历史提示词', firstFrame: { assetId: referenceId } } } };
  const missingShared = { ...row(6), assetId: ready.assetId, preview: null };
  const missing = { ...row(7), preview: { originalUrl: '  ', downloadUrl: 'https://cos.test/attachment' } };
  const unavailable = { ...row(8), available: false, preview: null };
  const missingDuplicate = { ...row(9), assetId: missing.assetId, preview: null };
  const mixedPage = [ready, missingShared, missing, unavailable, missingDuplicate];
  const resolvedUrl = 'https://cos.test/resolved.mp4';
  const referenceUrl = 'https://cos.test/resigned-frame.jpg';
  const cursorToken = 'opaque+cursor/=';
  const calls = mockFetch([
    { items: firstPage, nextCursor: cursorToken },
    { items: mixedPage, nextCursor: null },
    { assets: [{ assetId: missing.assetId, available: true, originalUrl: resolvedUrl },
      { assetId: ready.assetId, available: false }], materials: [] },
    { assets: [{ assetId: referenceId, available: true, originalUrl: referenceUrl }], materials: [] },
  ]);
  const cursor = await hookFixture('../../src/components/assets/useAssetCursor.js', 'useAssetCursor', request);
  const hook = await hookFixture('../../src/components/creation/useWorkbenchHistory.js', 'useWorkbenchHistory', {
    ...assets, ...history, ...request, useAssetCursor: cursor.render, apiGetAudioVoice: voices.apiGetAudioVoice,
    apiGetLiveMaterialAsset: () => assert.fail('历史仅包含普通首帧资产'),
  });
  const server = await createTestViteServer({ server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom' });
  t.after(() => server.close());
  const { default: Card } = await server.ssrLoadModule('/src/components/creation/CreationVideoResultCard.jsx');
  const dom = mountMedia(t);
  const hoverSource = async card => {
    await dom.render(createElement(Card, { ...card, key: card.historyId }));
    assert.equal(dom.all('video').length, 0);
    await dom.fire(dom.root.firstChild, 'mouseover');
    return dom.all('video')[0].src;
  };
  t.after(() => { hook.unmount(); cursor.unmount(); });
  const args = { userId: 'user-a', mediaType: 'video', report: (_kind, message) => assert.fail(message) };
  hook.render(args);
  await flush();
  let view = hook.render(args);
  assert.equal(view.error, null);
  assert.equal(calls.length, 1);
  assert.deepEqual(view.items, firstPage);
  assert.equal(view.nextCursor, cursorToken);
  assert.equal(view.cards[0].videoUrl, firstPage[0].preview.originalUrl);
  assert.equal(await hoverSource(view.cards.find(card => card.preview.hlsUrl && !card.preview.originalUrl)), listPreview.hlsUrl);
  assert.equal(await hoverSource(view.cards.at(-1)), listPreview.originalUrl);

  view.loadMore();
  await flush();
  view = hook.render(args);
  assert.equal(view.error, null);
  assert.equal(view.nextCursor, null);
  assert.deepEqual(calls.slice(0, 3).map(call => [call.options.method ?? 'GET', call.url]), [
    ['GET', '/api/v1/asset-history?mediaType=video&source=workbench&limit=20'],
    ['GET', '/api/v1/asset-history?mediaType=video&source=workbench&cursor=opaque%2Bcursor%2F%3D&limit=20'],
    ['POST', '/api/v1/assets/resolve'],
  ]);
  assert.deepEqual(body(calls[2]), { assetIds: [missingShared.assetId, missing.assetId], materialIds: [] });
  assert.deepEqual(view.items.map(item => item.historyId), [...firstPage, ...mixedPage].map(item => item.historyId));
  assert.deepEqual(view.items.slice(0, firstPage.length + 1), [...firstPage, ready]);
  assert.deepEqual(view.items.find(item => item.historyId === missingShared.historyId), { ...missingShared, available: false });
  assert.deepEqual(view.items.find(item => item.historyId === unavailable.historyId), unavailable);
  assert.deepEqual(view.cards.slice(-5).map(card => [card.historyId, card.outputIndex, card.videoUrl]), [
    [ready.historyId, 0, listPreview.previewVideoUrl], [missingShared.historyId, 0, undefined], [missing.historyId, 0, resolvedUrl],
    [unavailable.historyId, 0, undefined], [missingDuplicate.historyId, 0, resolvedUrl],
  ]);

  const readyCard = view.cards.find(card => card.historyId === ready.historyId);
  assert.equal(readyCard.previewVideoUrl, listPreview.previewVideoUrl);
  assert.equal(readyCard.originalUrl, listPreview.originalUrl);
  for (const denied of [{ ...ready, available: false }, { ...ready, preview: { ...listPreview, available: false } }]) {
    const card = history.toWorkbenchCard(denied);
    assert.equal(card.status, 'unavailable');
    assert.equal(card.preview, null);
    assert.equal(card.videoUrl ?? card.posterUrl ?? card.previewVideoUrl ?? card.originalUrl, undefined);
  }
  const created = dom.created.length;
  let opens = 0;
  const renderCard = patch => dom.render(createElement(Card, { ...readyCard, key: readyCard.historyId, onCardClick: () => opens++, ...patch }));
  await renderCard();
  assert.equal(dom.all('img')[0].src, listPreview.posterUrl);
  assert.equal(dom.created.slice(created).filter(node => node.tagName === 'VIDEO').length, 0);
  await dom.fire(dom.root.firstChild, 'mouseover');
  const [video] = dom.all('video');
  assert.equal(video.src, listPreview.previewVideoUrl);
  assert.equal(video.getAttribute('poster'), listPreview.posterUrl);
  assert.equal(video.plays, 1);
  await renderCard({ previewVideoUrl: 'https://cos.test/new', posterUrl: 'https://cos.test/late' });
  assert.equal(dom.all('video')[0], video);
  assert.equal(video.src, 'https://cos.test/new');
  await dom.fire(dom.root.firstChild, 'mouseout');
  assert.equal(dom.all('video').length, 0);
  await renderCard({ previewVideoUrl: null, videoUrl: null });
  assert.doesNotMatch(dom.root.textContent, /生成失败/);
  await dom.fire(dom.root.firstChild, 'click');
  assert.equal(opens, 1);
  assert.equal(await view.reedit(readyCard), true);
  assert.equal(calls.length, 4);
  assert.deepEqual([calls[3].options.method, calls[3].url], ['POST', '/api/v1/assets/resolve']);
  assert.deepEqual(body(calls[3]), { historyId: ready.historyId, assetIds: [referenceId], materialIds: [] });
  const { prefill } = hook.render(args);
  assert.equal(prefill.prompt, ready.sourceSnapshot.parameters.prompt);
  assert.deepEqual(prefill.references.map(ref => [ref.slot, ref.inputHistoryId, ref.originalUrl]), [['firstFrame', ready.historyId, referenceUrl]]);
});

test('工作台视频参考槽仅悬浮播放，选择、认证和历史保留预览分工，草稿和模型只用身份', async t => {
  const server = await createTestViteServer({ server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom' });
  t.after(() => server.close());
  const { default: Card } = await server.ssrLoadModule('/src/components/creation/CreationFileCard.jsx');
  const { toAssetPickerMedia, toAssetPickerMaterial } = await import('../src/components/assets/AssetPickerData.js');
  const { referenceFromPicker, referenceForDraft, useWorkbenchReferences } = await import('../src/components/creation/useWorkbenchReferences.js');
  const assetId = uuid(71), materialId = uuid(72);
  const preview = { available: true, originalUrl: 'https://cos.test/full', thumbnailUrl: 'https://cos.test/small',
    posterUrl: 'https://cos.test/still', previewVideoUrl: 'https://cos.test/light' };
  const ordinary = referenceFromPicker(toAssetPickerMedia({ assetId, mediaType: 'video' }, preview, 'library'));
  const certified = referenceFromPicker(toAssetPickerMaterial({ materialId, assetType: 'video' }, preview, { type: 'real' }));
  const { toCanvasAsset } = await import('../src/components/canvas/CanvasAssets.js');
  const { getCanvasVideoPoster } = await import('../src/components/canvas/CanvasMediaSources.js');
  const noThumb = toAssetPickerMaterial({ materialId, assetType: 'video' }, { ...preview, thumbnailUrl: null }, { type: 'real' });
  assert.equal(getCanvasVideoPoster(toCanvasAsset(noThumb, 'video')), preview.posterUrl);
  const calls = mockFetch([{ assets: [{ ...preview, assetId }], materials: [] }]);
  const [restored] = await history.resolveWorkbenchSnapshotReferences({
    historyId: uuid(73), mediaType: 'video', sourceSnapshot: { parameters: { references: [{ assetId, mediaType: 'video' }] } },
  }, { resolve: assets.resolveAssets });
  assert.equal(body(calls[0]).historyId, uuid(73));
  for (const ref of [ordinary, certified, restored]) {
    for (const key of ['originalUrl', 'thumbnailUrl', 'posterUrl', 'previewVideoUrl']) assert.equal(ref[key], preview[key]);
    assert.doesNotMatch(JSON.stringify(referenceForDraft(ref)), /https:|Url/);
  }
  assert.deepEqual(references.videoReferenceParameters([ordinary, certified]), { references: [{ assetId, mediaType: 'video' }, { materialId }] });
  const dom = mountMedia(t);
  let slots;
  function References() {
    slots = useWorkbenchReferences('video', assert.fail);
    return slots.items.map(file => createElement(Card, { key: file._uid, file }));
  }
  await dom.render(createElement(References));
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const replace = entry => act(async () => slots.replace([entry]));
  await replace({ ...ordinary, posterUrl: null, thumbnailUrl: null });
  assert.equal(dom.all('img').length, 0);
  await replace(certified);
  assert.equal(dom.all('img')[0].src, preview.posterUrl);
  assert.equal(dom.created.filter(node => node.tagName === 'VIDEO').length, 0);
  await replace({ ...ordinary, originalUrl: null, previewVideoUrl: null });
  await dom.fire(dom.root.firstChild, 'mouseover');
  await act(async () => t.mock.timers.tick(500));
  assert.equal(dom.all('video').length, 0);
  assert.ok(dom.all('img').every(image => image.src === preview.posterUrl));
  await dom.fire(dom.root.firstChild, 'mouseout');
  for (const ref of [restored, { ...ordinary, previewVideoUrl: null }]) {
    await replace(ref);
    assert.equal(dom.all('video').length, 0);
    await dom.fire(dom.root.firstChild, 'mouseover');
    await act(async () => t.mock.timers.tick(500));
    const [video] = dom.all('video');
    assert.equal(video.src, ref.previewVideoUrl ?? preview.originalUrl);
    assert.notEqual(video.getAttribute('preload'), 'auto');
    await dom.fire(video, 'loadeddata');
    assert.equal(video.plays, 0);
    await dom.fire(dom.root.firstChild, 'mouseout');
  }
  for (const revoked of [{ ...ordinary, available: false }, { ...certified, previewUnavailable: true }]) {
    await replace(revoked);
    assert.equal(dom.all('video').length + dom.all('img').length, 0);
    assert.doesNotMatch(JSON.stringify(slots.items[0]), /https:/);
    assert.equal(slots.items[0].materialId ?? slots.items[0].assetId, revoked.materialId ?? revoked.assetId);
  }
  await replace({ _uid: 'local', file: new File(['x'], 'a.mp4', { type: 'video/mp4' }), mediaType: 'video' });
  assert.match(dom.all('video')[0].src, /^blob:/);
  assert.equal(calls.length, 1);
});

test('详情将作品与带 historyId 的首尾帧、混合引用分别重签，失效项占原槽且取消不会返回旧内容', async () => {
  const id = { history: uuid(40), output: uuid(41), frame: uuid(42), video: uuid(43), audio: uuid(44), material: uuid(45) };
  const modelRef = 'onelink:model:' + uuid(46);
  const { resolveAssets } = assets;
  const hook = await hookFixture('../../src/components/creation/useWorkbenchHistory.js', 'useWorkbenchHistory', {
    ...history, resolveAssets, ...request, useAssetCursor: () => ({ items: [] }),
    apiGetLiveMaterialAsset: async () => ({ state: 'active', assetType: 'image' }),
  });
  const card = { historyId: id.history, assetId: id.output, available: true, mediaType: 'video', sourceSnapshot: {
    modelRef, parameters: { mode: 'start_end', firstFrame: { assetId: id.frame }, lastFrame: { assetId: id.frame },
      references: [{ assetId: id.video, mediaType: 'video' }, { materialId: id.material }, { assetId: id.audio, mediaType: 'audio' }] },
  } };
  const { refreshCard } = hook.render({ userId: 'user-a', mediaType: 'video',
    models: [{ modelRef, name: '当前目录的显示名', modelId: 'video-model' }] });
  const output = { assets: [{ assetId: id.output, available: true, originalUrl: 'https://cos.test/output' }], materials: [] };
  const inputs = { assets: [
    { assetId: id.audio, available: false },
    { assetId: id.frame, available: true, originalUrl: 'https://cos.test/frame' },
    { assetId: id.video, available: true, previewVideoUrl: 'https://cos.test/reference' },
  ], materials: [{ materialId: id.material, available: true, previewUnavailable: true }] };
  const calls = mockFetch([output, inputs]);
  const details = await refreshCard(card, new AbortController().signal, { includeReferences: true });
  assert.deepEqual(body(calls[0]), { assetIds: [id.output], materialIds: [] });
  assert.deepEqual(body(calls[1]), { historyId: id.history, assetIds: [id.frame, id.video, id.audio], materialIds: [id.material] });
  assert.equal(details.videoUrl, 'https://cos.test/output');
  assert.equal(details.model, '当前目录的显示名');
  assert.equal(details.modelRef, modelRef);
  assert.equal(history.toWorkbenchCard(card).model, modelRef);
  assert.equal(details.firstFrame.previewUrl, 'https://cos.test/frame');
  assert.equal(details.lastFrame.assetId, id.frame);
  assert.deepEqual(details.historyReferences.map(item => item.assetId ?? item.materialId), [id.frame, id.frame, id.video, id.material, id.audio]);
  assert.equal(details.refVideos[0].previewUrl, 'https://cos.test/reference');
  assert.equal(details.refAudios[0].available, false);
  assert.equal(details.refImages[0].available, true);
  assert.equal(details.refImages[0].previewUrl, undefined);
  assert.doesNotMatch(JSON.stringify(card.sourceSnapshot), /cos\.test/);

  const transient = mockFetch([output, () => Response.json({ error: { message: '稍后再试' } }, { status: 503 })]);
  const fallback = await refreshCard(card, new AbortController().signal, { includeReferences: true });
  assert.equal(fallback.videoUrl, 'https://cos.test/output');
  assert.equal(fallback.lastFrame.readError, true);
  assert.equal(fallback.refAudios[0].available, false);
  assert.equal(transient.length, 2);

  const waiting = deferred();
  mockFetch([output, () => waiting.promise]);
  const controller = new AbortController();
  const opened = refreshCard(card, controller.signal, { includeReferences: true });
  await flush();
  controller.abort();
  waiting.resolve(Response.json(inputs));
  await assert.rejects(opened, { name: 'AbortError' });
  hook.unmount();
});

test('图片和配音任务的恢复资格按 GET 布尔值，图片曾在提交态也得出同一结果并保留输出 0', async () => {
  const jobId = uuid(1), audioId = uuid(2);
  const submitted = { jobId, status: 'submitted', recoverable: false };
  const blocked = { jobId, status: 'unknown', errorCode: 'IMAGE_QUERY_UNKNOWN', recoverable: false };
  const recoverable = { ...blocked, recoverable: true };
  const audio = { jobId: audioId, status: 'unknown', errorCode: 'AUDIO_SUBMIT_UNKNOWN', recoverable: false };
  const outputs = [{ index: 0, assetId: uuid(3) }, { index: 4, assetId: uuid(4) }];
  const calls = mockFetch([submitted, blocked, blocked, recoverable, audio,
    { ...audio, status: 'materializing', errorCode: 'AUDIO_UPLOAD_FAILED', recoverable: true },
    { jobId, status: 'partial', recoverable: false, outputs }]);
  const getJob = async (type, id) => api.readWorkbenchJob(type, await api.apiGetWorkbenchJob(type, id));
  const polled = await api.waitForWorkbenchJob('image', { jobId, status: 'accepted' }, { intervalMs: 0 });
  const fresh = await getJob('image', jobId);
  assert.deepEqual(polled, fresh);
  assert.equal(fresh.recoverable, false);
  assert.equal(Object.hasOwn(fresh, 'hasAsyncIdentity'), false);
  assert.equal((await getJob('image', jobId)).recoverable, true);
  assert.equal((await getJob('audio', audioId)).recoverable, false);
  assert.equal((await getJob('audio', audioId)).recoverable, true);
  assert.deepEqual((await getJob('image', jobId)).outputs, outputs);
  assert.deepEqual(calls.map(call => [call.options.method ?? 'GET', call.url]), [
    ...Array(4).fill(['GET', '/api/v1/compute/images/' + jobId]),
    ...Array(2).fill(['GET', '/api/v1/audio/jobs/' + audioId]),
    ['GET', '/api/v1/compute/images/' + jobId],
  ]);

  const ownerStorage = storage();
  writeWorkbenchPending('user-a', fresh, ownerStorage);
  assert.deepEqual(readWorkbenchPending('user-a', ownerStorage).map(job => [job.id, job.recoverable]), [[jobId, false]]);
  assert.deepEqual(readWorkbenchPending('other', ownerStorage), []);
});

test('工作台任务卡正文和悬浮提示共用视频、图片与配音任务说明，保留上游原因并隐藏裸码', async () => {
  const { CreationTaskCard } = await components('../src/components/creation/CreationTaskCard.jsx', ['CreationTaskCard'], {
    TextButton: 'TextButton', FONT: 'font', canCancelWorkbenchAudio: api.canCancelWorkbenchAudio, workbenchErrorMessage: api.workbenchErrorMessage,
  });
  const reason = '视频提示词共 3542 字，超出当前模型 3000 字上限，请精简后重试';
  for (const [type, code, message, expected] of [
    ['video', 'VIDEO_INPUT_INVALID', reason, reason],
    ['video', 'VIDEO_INPUT_INVALID', 'VIDEO_INPUT_INVALID', '视频参数或参考素材无效，请核对当前模式的要求'],
    ['image', 'IMAGE_INPUT_INVALID', 'SAFETY_BLOCKED', 'SAFETY_BLOCKED'],
    ['image', 'IMAGE_INPUT_INVALID', undefined, '图片参数或参考素材不受当前模型支持，请核对后再试。'],
    ['audio', 'AUDIO_TEXT_INVALID', '请输入试听文本', '请输入试听文本'],
    ['audio', 'AUDIO_FORMAT_INVALID', null, '当前配音模型不支持所选输出格式，请更换格式'],
    ['image', 'UNMAPPED_TASK_ERROR', null, '操作失败，请稍后重试'],
  ]) {
    const job = api.readWorkbenchJob(type, type === 'video'
      ? { id: uuid(50), state: 'failed', error: { code, message } }
      : { jobId: uuid(50), status: 'rejected', errorCode: code, errorMessage: message });
    assert.equal(job.errorCode, code);
    assert.equal(job.errorMessage, message ?? null);
    const card = CreationTaskCard({ job });
    assert.equal(card.props.title, expected);
    assert.ok(find(card, node => node.type === 'span' && node.children.includes(expected)));
    assert.equal(api.workbenchErrorMessage({ code, message }), expected);
  }
});

test('任务卡区分图片查询受阻与其他 unknown，查询和恢复操作服从状态与资格', async () => {
  const { CreationTaskCard } = await components('../src/components/creation/CreationTaskCard.jsx', ['CreationTaskCard'], {
    TextButton: 'TextButton', FONT: 'font', canCancelWorkbenchAudio: api.canCancelWorkbenchAudio, workbenchErrorMessage: api.workbenchErrorMessage,
  });
  const queryMessage = '查询受阻，上游结果待确认';
  const submissionMessage = '提交结果待确认';
  const cases = [
    ['image', 'unknown', 'IMAGE_QUERY_UNKNOWN', false, queryMessage],
    ['image', 'unknown', 'IMAGE_QUERY_UNKNOWN', true, queryMessage, '尝试恢复原任务'],
    ['image', 'unknown', 'IMAGE_SUBMISSION_UNKNOWN', false, submissionMessage],
    ['audio', 'unknown', 'IMAGE_QUERY_UNKNOWN', false, submissionMessage],
    ['image', 'failed', 'IMAGE_QUERY_UNKNOWN', false, '生成失败'],
    ['image', 'materialization_failed', 'IMAGE_STORAGE_UNAVAILABLE', false, '结果保存失败'],
    ['image', 'materialization_failed', 'IMAGE_STORAGE_UNAVAILABLE', true, '结果保存失败', '恢复原任务'],
    ['audio', 'materializing', 'AUDIO_UPLOAD_FAILED', true, '结果保存待恢复', '恢复原任务'],
  ];
  for (const [type, status, errorCode, recoverable, message, recoveryLabel] of cases) {
    const job = api.readWorkbenchJob(type, { jobId: uuid(50), status, errorCode, recoverable });
    const actions = [];
    const card = CreationTaskCard({ job, onAction: (...action) => actions.push(action) });
    assert.deepEqual(find(card, node => node.type === 'span').children, [message]);
    const query = find(card, node => node.type === 'TextButton' && node.children.includes('查询原任务'));
    const recovery = find(card, node => node.type === 'TextButton' && node.children.some(text => text.includes('恢复原任务')));
    assert.equal(Boolean(query), status === 'unknown');
    assert.equal(recovery?.children[0], recoveryLabel);
    query?.props.onClick();
    recovery?.props.onClick();
    assert.deepEqual(actions, [
      ...(status === 'unknown' ? [[job, 'get']] : []),
      ...(recoveryLabel ? [[job, 'recover']] : []),
    ]);
  }
});

test('视频查询回执不符只查询原任务，部分保存超限保留已成功的产物', async t => {
  globalThis.localStorage = storage();
  const { CreationTaskCard } = await components('../src/components/creation/CreationTaskCard.jsx', ['CreationTaskCard'], {
    TextButton: 'TextButton', FONT: 'font', ...api,
  });
  const hook = await hookFixture('../../src/components/creation/useCreationGeneration.js', 'useCreationGeneration',
    { ...api, ...pending, ...request });
  t.after(hook.unmount);
  const props = { userId: 'workbench', onReport: (_, message) => assert.fail(message) };
  const id = uuid(51);
  const unknown = { id, state: 'unknown', error: { code: 'VIDEO_QUERY_IDENTITY_INVALID' }, recovery: { available: false } };
  const calls = mockFetch([unknown, unknown, { ...unknown, error: { code: 'VIDEO_QUERY_STATUS_UNKNOWN' } }]);
  const input = { modelRef: 'custom:model:' + uuid(2), expectedCapabilitiesVersion: 'v1',
    parameters: { mode: 'text_to_video', prompt: '风景' } };
  assert.equal(await hook.render(props).submit('video', () => input), true);
  await flush();
  const render = () => {
    const { jobs, control } = hook.render(props);
    const card = CreationTaskCard({ job: jobs[0], onAction: control });
    assert.deepEqual(find(card, node => node.type === 'span').children, ['查询受阻，上游结果待确认']);
    assert.equal(find(card, node => node.children?.includes('恢复原任务')), undefined);
    return card;
  };
  const card = render();
  assert.ok(find(card, node => node.type === 'span' && /回执与原任务不符.*勿重复生成/.test(node.children[0])));
  await find(card, node => node.type === 'TextButton' && node.children.includes('查询原任务')).props.onClick();
  await flush();
  assert.ok(find(render(), node => node.type === 'span' && /请查询原任务.*勿重复生成/.test(node.children[0])));
  const path = '/api/v1/compute/videos';
  assert.deepEqual(calls.map(call => [call.options.method ?? 'GET', call.url]), [
    ['POST', path], ['GET', path + '/' + id], ['GET', path + '/' + id],
  ]);
  const outputs = [{ index: 0, assetId: uuid(53) }, { index: 1, errorCode: 'VIDEO_MATERIALIZATION_LIMIT' }];
  const job = api.readWorkbenchJob('video', { id: uuid(54), state: 'partial', outputs, recovery: { available: true } });
  assert.deepEqual(job.outputs, outputs);
  const partial = CreationTaskCard({ job });
  assert.ok(find(partial, node => node.type === 'span' && /保存次数上限.*原任务.*勿重复生成/.test(node.children[0])));
  assert.ok(find(partial, node => node.children?.includes('恢复原任务')));
});

test('视频结果保存失败和配音提交未知在任务卡沿原编号恢复或查询', async t => {
  globalThis.localStorage = storage();
  const { CreationTaskCard } = await components('../src/components/creation/CreationTaskCard.jsx', ['CreationTaskCard'], {
    TextButton: 'TextButton', FONT: 'font', ...api,
  });
  const hook = await hookFixture('../../src/components/creation/useCreationGeneration.js', 'useCreationGeneration',
    { ...api, ...pending, ...request });
  t.after(hook.unmount);
  const published = [];
  const props = { userId: 'workbench', onReport: (_, message) => assert.fail(message), onPublished: job => published.push(job.id) };
  const audio = { jobId: uuid(50), status: 'unknown', errorCode: 'AUDIO_SUBMIT_UNKNOWN', recoverable: false };
  const video = { id: uuid(51), state: 'materialization_failed', error: { code: 'VIDEO_MATERIALIZATION_FAILED' },
    recovery: { available: true } };
  const completed = { id: video.id, state: 'completed', outputs: [{ assetId: uuid(52), index: 0 }] };
  const calls = mockFetch([audio, audio, audio, video, video, { id: video.id, state: 'materializing' }, completed]);
  const modelRef = 'custom:model:' + uuid(2);
  for (const [type, input, label, detail] of [
    ['audio', { modelRef, voiceRef: uuid(1), text: '你好' }, '查询原任务', /配音提交结果待确认.*勿重复发送/],
    ['video', { modelRef, expectedCapabilitiesVersion: 'v1', parameters: { mode: 'text_to_video', prompt: '风景' } },
      '恢复原任务', /视频结果保存失败.*勿重复生成/],
  ]) {
    assert.equal(await hook.render(props).submit(type, () => input), true);
    await flush();
    const state = hook.render(props);
    const job = state.jobs.find(entry => entry.type === type);
    const card = CreationTaskCard({ job, onAction: state.control });
    assert.ok(find(card, node => node.type === 'span' && detail.test(node.children[0])));
    if (type === 'audio') assert.equal(find(card, node => node.children?.includes('恢复原任务')), undefined);
    await find(card, node => node.type === 'TextButton' && node.children.includes(label)).props.onClick();
    await flush();
  }
  const audioBase = '/api/v1/audio/jobs', videoBase = '/api/v1/compute/videos';
  assert.deepEqual(calls.map(call => [call.options.method ?? 'GET', call.url]), [
    ['POST', audioBase], ['GET', audioBase + '/' + audio.jobId], ['GET', audioBase + '/' + audio.jobId],
    ['POST', videoBase], ['GET', videoBase + '/' + video.id], ['POST', videoBase + '/' + video.id + '/recover'],
    ['GET', videoBase + '/' + video.id],
  ]);
  assert.deepEqual(body(calls[5]), {});
  assert.deepEqual(published, [video.id]);
  assert.deepEqual(readWorkbenchPending('workbench').map(entry => entry.id), [audio.jobId]);
});

test('视频恢复冲突仅关闭原任务的恢复入口，保留查询且不重发', async t => {
  globalThis.localStorage = storage();
  const { CreationTaskCard } = await components('../src/components/creation/CreationTaskCard.jsx', ['CreationTaskCard'], {
    TextButton: 'TextButton', FONT: 'font', ...api,
  });
  const hook = await hookFixture('../../src/components/creation/useCreationGeneration.js', 'useCreationGeneration',
    { ...api, ...pending, ...request });
  t.after(hook.unmount);
  const reports = [];
  const props = { userId: 'user-a', onReport: (...parts) => reports.push(parts) };
  const result = { id: uuid(54), state: 'materialization_failed', error: { code: 'VIDEO_MATERIALIZATION_FAILED' },
    recovery: { available: true } };
  writeWorkbenchPending('user-a', api.readWorkbenchJob('video', result));
  const conflict = () => Response.json({ error: { code: 'RESULT_CONFLICT', message: 'RESULT_CONFLICT' } }, { status: 409 });
  const calls = mockFetch([result, conflict, { ...result, recovery: { available: false } }]);
  hook.render(props);
  await flush();
  const ready = hook.render(props);
  await ready.control(ready.jobs[0], 'recover');
  assert.deepEqual(reports, [['warning', '原任务当前无法恢复，可继续查询原状态']]);
  await ready.control(ready.jobs[0], 'recover');
  const current = hook.render(props);
  const card = CreationTaskCard({ job: current.jobs[0], onAction: current.control });
  assert.equal(find(card, node => node.children?.includes('恢复原任务')), undefined);
  await find(card, node => node.type === 'TextButton' && node.children.includes('查询原任务')).props.onClick();
  await flush();
  assert.equal(hook.render(props).jobs[0].recoverable, false);
  const path = '/api/v1/compute/videos/' + result.id;
  assert.deepEqual(calls.map(call => [call.options.method ?? 'GET', call.url]), [
    ['GET', path], ['POST', path + '/recover'], ['GET', path],
  ]);
});

test('视频恢复冲突后立即离页，重新挂载只查原任务，确认终态后清理待查编号', async () => {
  const fixture = () => hookFixture('../../src/components/creation/useCreationGeneration.js', 'useCreationGeneration',
    { ...api, ...pending, ...request });
  const props = { userId: 'user-a', onReport() {}, onPublished() {} };
  const denied = () => Response.json({ error: { code: 'RESULT_CONFLICT', message: 'RESULT_CONFLICT' } }, { status: 409 });
  for (const result of [
    { id: uuid(55), state: 'materialization_failed', error: { code: 'VIDEO_MATERIALIZATION_FAILED' } },
    { id: uuid(56), state: 'partial', outputs: [{ index: 0, assetId: uuid(57) }, { index: 1, errorCode: 'VIDEO_MATERIALIZATION_LIMIT' }] },
  ]) {
    globalThis.localStorage = storage();
    const initial = { ...result, recovery: { available: true } };
    writeWorkbenchPending(props.userId, api.readWorkbenchJob('video', initial));
    const calls = mockFetch([initial, denied, { ...result, recovery: { available: false } }]);
    const first = await fixture();
    first.render(props);
    await flush();
    const ready = first.render(props);
    await ready.control(ready.jobs[0], 'recover');
    first.unmount();
    assert.deepEqual(readWorkbenchPending(props.userId).map(job => [job.id, job.recoveryDenied, job.recoverable]),
      [[result.id, true, false]]);
    const second = await fixture();
    second.render(props);
    await flush();
    const restored = second.render(props);
    assert.equal(restored.jobs[0].id, result.id);
    assert.equal(restored.jobs[0].recoverable, false);
    await restored.control(restored.jobs[0], 'recover');
    second.unmount();
    assert.deepEqual(readWorkbenchPending(props.userId), []);
    const final = await fixture();
    final.render(props);
    await flush();
    final.unmount();
    const path = '/api/v1/compute/videos/' + result.id;
    assert.deepEqual(calls.map(call => [call.options.method ?? 'GET', call.url]), [
      ['GET', path], ['POST', path + '/recover'], ['GET', path],
    ]);
  }
});

test('图片任务恢复冲突后随刷新查询原编号，服务端撤销的恢复资格不会重新打开', async () => {
  const jobId = uuid(53);
  const result = { jobId, status: 'unknown', errorCode: 'IMAGE_QUERY_UNKNOWN', outputs: [], recoverable: true };
  const expired = { ...result, recoverable: false };
  const fixture = () => hookFixture('../../src/components/creation/useCreationGeneration.js', 'useCreationGeneration', { ...api, ...pending, ...request });
  const props = { userId: 'user-a', onReport() {}, onPublished() {} };
  globalThis.localStorage = storage();
  writeWorkbenchPending('user-a', { ...api.readWorkbenchJob('image', result), hasAsyncIdentity: true });
  const calls = mockFetch([result, () => Response.json({ error: { code: 'RESULT_CONFLICT', message: '已过期' } }, { status: 409 }), expired]);
  const first = await fixture();
  first.render(props);
  await flush();
  let loaded = first.render(props);
  await loaded.control(loaded.jobs[0], 'recover');
  assert.equal(readWorkbenchPending('user-a')[0].recoveryDenied, true);
  first.unmount();
  const second = await fixture();
  second.render(props);
  await flush();
  loaded = second.render(props);
  assert.equal(loaded.jobs[0].id, jobId);
  assert.equal(loaded.jobs[0].recoverable, false);
  await loaded.control(loaded.jobs[0], 'recover');
  assert.deepEqual(calls.map(call => [call.options.method ?? 'GET', call.url]), [
    ['GET', '/api/v1/compute/images/' + jobId],
    ['POST', '/api/v1/compute/images/' + jobId + '/recover'],
    ['GET', '/api/v1/compute/images/' + jobId],
  ]);
  assert.deepEqual(body(calls[1]), {});
  second.unmount();
});

test('工作台普通重绘跟踪原任务失败时保留具体说明、场景中文兜底与上游原因', async t => {
  globalThis.localStorage = storage();
  const hook = await hookFixture('../../src/components/creation/useCreationGeneration.js', 'useCreationGeneration', {
    ...api, ...pending, ...request, IMAGE_EDIT_SCENES, resolvePublicErrorMessage,
  });
  t.after(hook.unmount);
  const props = { userId: 'user-a', onReport: (_kind, message) => assert.fail(message) };
  const code = 'IMAGE_INPUT_INVALID';
  const cases = [
    ['蒙版必须为 PNG 格式', '蒙版必须为 PNG 格式'],
    [code, '图片参数无效，请检查输入后重试'],
    ['SAFETY_BLOCKED', 'SAFETY_BLOCKED'],
  ];
  for (const [index, [errorMessage, message]] of cases.entries()) {
    const jobId = uuid(92 + index);
    const calls = mockFetch([{ jobId, status: 'failed', errorCode: code, errorMessage }]);
    const { followEdit } = hook.render(props);
    await assert.rejects(followEdit('image', { jobId, status: 'accepted' }, {
      kind: 'image', mode: 'inpaint', sourceId: uuid(90),
    }), { terminal: true, code, message });
    assert.deepEqual(calls.map(call => call.url), [`/api/v1/compute/images/${jobId}`]);
    assert.deepEqual(readWorkbenchPending('user-a'), []);
  }
});

test('工作台智能超清回写只查原 jobId，收到终态失败后结清编辑记录并提示比例或档位', async () => {
  const jobId = uuid(53), assetId = uuid(54), requestId = uuid(55);
  const accepted = { jobId, status: 'accepted', outputs: [] };
  const failed = { ...accepted, status: 'failed', errorCode: 'IMAGE_OPERATION_UNSUPPORTED' };
  const calls = mockFetch([{ scenes: { [SMART_UPSCALE_SCENE]: { available: true, supportedSizes: ['4K'] } } }, { size: 1024 }, accepted, failed]);
  const hook = await hookFixture('../../src/components/creation/useCreationGeneration.js', 'useCreationGeneration', {
    ...api, ...pending, ...request, IMAGE_EDIT_SCENES, resolvePublicErrorMessage,
  });
  globalThis.localStorage = storage();
  const settled = [];
  const props = { userId: 'user-a', onReport: (_kind, message) => assert.fail(message),
    onEdited: () => assert.fail('失败任务无法回写图片'), settleImageEdit: claim => settled.push(claim) };
  try {
    const { followEdit } = hook.render(props);
    const receipt = await apiSubmitImageEdit({ id: assetId, width: 1280, height: 720 }, {
      mode: 'upscale', target_resolution: '4K', idempotency_key: requestId,
    });
    await assert.rejects(followEdit('image', receipt, { kind: 'image', mode: 'upscale', sourceId: assetId,
      journal: { scope: 'workbench', requestId } }), { terminal: true, message: '智能超清场景不支持当前图片比例和画质组合' });
    assert.deepEqual(calls.map(call => [call.options.method ?? 'GET', call.url]), [
      ['GET', '/api/v1/providers/models?category=image'], ['GET', `/api/v1/assets/${assetId}`],
      ['POST', '/api/v1/compute/images'], ['GET', `/api/v1/compute/images/${jobId}`],
    ]);
    assert.deepEqual(settled, [{ owner: 'user-a', scope: 'workbench', requestId, sourceId: assetId, mode: 'upscale', jobId }]);
    assert.deepEqual(readWorkbenchPending('user-a'), []);
  } finally { hook.unmount(); }
});

test('原外壳从空态到结果态只承载一个输入 Dock，任务在结果网格内', async () => {
  const { CreationWorkspace } = await components('../src/components/creation/CreationWorkspace.jsx', ['CreationWorkspace'], {
    useState: initial => [initial, () => {}], CREATION_TABS: [], CreationToolbar: 'toolbar',
    CreationResultState: 'grid', CreationEmptyState: 'empty', CreationInputDock: 'dock',
  });
  let renders = 0;
  const props = { loggedIn: true, tab: 'image', grid: { cards: [], jobs: [] }, renderInput: () => { renders++; return '输入区'; } };
  const empty = CreationWorkspace(props);
  assert.ok(find(empty, node => node.type === 'empty'));
  assert.ok(find(empty, node => node.props?.className?.includes('bg-[#161616]')));
  assert.equal(find(empty, node => node.type === 'grid'), undefined);
  const job = { type: 'image', id: uuid(52), status: 'accepted' };
  const active = CreationWorkspace({ ...props, grid: { ...props.grid, jobs: [job] } });
  assert.deepEqual(find(active, node => node.type === 'grid').props.jobs, [job]);
  assert.ok(find(active, node => node.props?.style?.background === 'linear-gradient(to bottom, transparent, #161616)'));
  for (const view of [empty, active]) {
    let docks = 0;
    find(view, node => { if (node.type === 'dock') docks++; return false; });
    assert.equal(docks, 1);
  }
  assert.equal(renders, 2);
});

test('视频原图预检先于上传，保留 3600 万像素边界；专用媒体请求闭集', async () => {
  const pending = deferred();
  const localFile = new File(['png'], 'frame.png', { type: 'image/png' });
  const calls = mockFetch([{ assetId: uuid(1), uploadUrl: 'https://cos.test/put', uploadHeaders: {} },
    () => new Response('', { status: 200 }), { assetId: uuid(1), status: 'ready' }]);
  const task = references.prepareWorkbenchReferences('video', [{ file: localFile, slot: 'firstFrame', mediaType: 'image' }], {
    preflight: async originals => { assert.equal(originals[0].file, localFile); await pending.promise; },
  });
  await Promise.resolve();
  assert.equal(calls.length, 0);
  pending.resolve();
  assert.deepEqual(references.videoReferenceParameters(await task), { firstFrame: { assetId: uuid(1) } });
  assert.deepEqual(videoEditPayload({ mode: 'frame_extract', timestamp: 0 }), {
    operation: 'frames.extract', parameters: { mode: 'timestamps', timestamps: [0], maxFrames: 1 },
  });
  assert.deepEqual(videoEditPayload({ mode: 'trim', start_time: 0, end_time: 2, duration: 3 }), {
    operation: 'video.trim', parameters: { startSeconds: 0, endSeconds: 2 },
  });
  assert.throws(() => videoEditPayload({ mode: 'upscale' }), /请选择可用的超清档位/);
  assert.deepEqual(videoEditPayload({ mode: 'upscale', resolution: '4K' }), { sceneKey: 'video.smart_upscale_4k' });
});

test.before(() => request.setAuthSession({ userId: 'user-a', sessionId: 'session-a' }));

test('多图真实结果层跨页按任务渲染一张卡，选中稀疏输出后使用对应 historyId', async () => {
  let selection;
  const { CreationResultState, WorkbenchImageGroup } = await components(
    '../src/components/creation/CreationResultState.jsx', ['CreationResultState', 'WorkbenchImageGroup'], {
      useRef: current => ({ current }), useEffect: () => {}, useState: initial => [selection ?? initial, value => { selection = value; }],
      TextButton: 'text-button', Button: 'button', ListLoading: 'list-loading',
      CreationAudioResultCard: 'audio', CreationImageResultCard: 'image-card', CreationVideoResultCard: 'video',
    },
  );
  const firstPage = [{ historyId: uuid(10), taskId: uuid(1), outputIndex: 2, mediaType: 'image', available: true },
    { historyId: uuid(11), taskId: uuid(2), outputIndex: 0, mediaType: 'image', available: true }];
  const later = [{ historyId: uuid(12), taskId: uuid(1), outputIndex: 0, mediaType: 'image', available: true }];
  const groups = history.groupWorkbenchHistory([...firstPage, ...later]).map(item => ({ ...item, outputs: item.outputs.map(history.toWorkbenchCard) }));
  let saving;
  const tree = CreationResultState({ groups, cards: groups.flatMap(item => item.outputs), makeImageEditAction: () => {}, onSave: card => { saving = card.historyId; } });
  const grid = find(tree, node => node.props?.style?.gridTemplateColumns?.includes('240px'));
  assert.equal(grid.children.at(-1).length, 2);
  const grouped = find(grid, node => node.type === WorkbenchImageGroup);
  assert.deepEqual(grouped.props.group.outputs.map(card => card.outputIndex), [0, 2]);
  assert.equal(find(WorkbenchImageGroup(grouped.props), node => node.type === 'image-card').props.historyId, later[0].historyId);
  find(WorkbenchImageGroup(grouped.props), node => node.props?.['aria-label'] === '查看第 3 张图片').props.onClick();
  find(WorkbenchImageGroup(grouped.props), node => node.type === 'image-card').props.onToggleFavorite();
  assert.equal(saving, firstPage[0].historyId);
});

test('同一主体有多图，首尾帧可使用同一图片，草稿重签故障保留原文本、参数和身份', async () => {
  const image = uuid(1);
  const videoRefs = references.videoReferenceParameters([
    { assetId: uuid(1), subject: '领队', mediaType: 'image' },
    { assetId: uuid(2), subject: '领队', mediaType: 'image' },
  ]);
  assert.deepEqual(videoRefs, { subjects: [{ name: '领队', images: [{ assetId: uuid(1) }, { assetId: uuid(2) }] }] });
  const subjects = videoMode('reference_subjects', { maxSubjects: 1, maxSubjectImages: 2, maxImages: 2 });
  assert.throws(() => parameters.videoPayloadParameters({ mode: 'reference_subjects', prompt: '走路' }, subjects), /至少一个主体参考/);
  assert.deepEqual(parameters.videoPayloadParameters({ ...videoRefs, mode: 'reference_subjects', prompt: '走路 [@领队]' }, subjects).subjects, videoRefs.subjects);
  assert.throws(() => parameters.videoPayloadParameters({ mode: 'reference_subjects', prompt: '走路', subjects: [{ name: '字'.repeat(60), images: [{ assetId: image }] }] }, subjects), /128 字节/);
  const last = { firstFrame: { assetId: image }, lastFrame: { assetId: image }, mode: 'start_end', prompt: '循环' };
  assert.deepEqual(parameters.videoPayloadParameters(last, videoMode('start_end')), last);
  const { resolveWorkbenchDraft } = await import('../src/components/creation/WorkbenchDraft.js');
  const draft = { modelRef: 'sample', prompt: '不能覆盖的原稿', parameters: { ratio: '16:9' }, references: [{ assetId: image, mediaType: 'image' }] };
  const restored = await resolveWorkbenchDraft(draft, { readReference: async () => {
    throw Object.assign(new Error('暂时无法重签'), { status: 503 });
  } });
  assert.equal(restored.prompt, draft.prompt);
  assert.deepEqual(restored.parameters, draft.parameters);
  assert.equal(restored.references[0].assetId, image);
  assert.equal(restored.references[0].available, false);
  const retried = await resolveWorkbenchDraft(restored, { readReference: async item => ({ ...item, available: true, originalUrl: 'https://cos.test/retry' }) });
  assert.equal(retried.references[0].available, true);
  assert.equal(retried.references[0].readError, '');
});

test('新旧图片草稿只恢复比例、尺寸、张数和普通参考图，蒙版不进入素材解析', async () => {
  const { migrateWorkbenchDraft, resolveWorkbenchDraft } = await import('../src/components/creation/WorkbenchDraft.js');
  const first = uuid(2), second = uuid(1);
  const settings = { aspect_ratio: '1:1', size: '1024x1024', n: 1 };
  const local = new File(['picture'], 'reference.png', { type: 'image/png' });
  const oldMask = new File(['mask'], 'mask.png', { type: 'image/png' });
  oldMask.slot = 'mask';
  const variants = [
    [{ prompt: '记住提示词', modelRef: 'image-model', parameters: { ...settings, ...legacyImageFields }, references: [
      { _uid: 'asset-1', assetId: first, mediaType: 'image', inputHistoryId: uuid(9) },
      { _uid: 'mask', file: oldMask, assetId: legacyImageFields.maskAssetId, mediaType: 'image', slot: 'mask' },
      { _uid: 'local', file: local, mediaType: 'image' },
      { _uid: 'asset-2', assetId: second, mediaType: 'image' },
      { _uid: 'asset-duplicate', assetId: first, mediaType: 'image' },
    ] }, [first, local, second]],
    [{ prompt: '记住提示词', modelRef: 'image-model', ratio: '1:1', resolution: '1024x1024', count: '1张',
      files: [local, oldMask, { asset_id: second, assetType: 'image' }], firstFrameFile: oldMask }, [local, second]],
    [{ modelRef: 'image-model', parameters: { prompt: '记住提示词', ...settings, ...legacyImageFields, imageAssetId: second } }, [second]],
  ];
  for (const [draft, identities] of variants) {
    const visited = [];
    const restored = await resolveWorkbenchDraft(migrateWorkbenchDraft(draft, 'image'), {
      readReference: async item => { visited.push(item.assetId ?? item.file); return { ...item, available: true }; },
      readVoice: () => assert.fail('图片草稿无需读取音色'),
    });
    assert.equal(restored.modelRef, 'image-model');
    assert.equal(restored.prompt, '记住提示词');
    assert.deepEqual(restored.parameters, settings);
    assert.deepEqual(visited, identities);
    assert.deepEqual(restored.references.map(item => item.assetId ?? item.file), identities);
  }
  assert.deepEqual(migrateWorkbenchDraft({ ratio: '', resolution: '', count: '' }, 'image').parameters, {});
});

test('三种音色查询与试听身份兼容，标签和备注使用 Unicode 码点', async () => {
  const base = { requestId: uuid(1), modelRef: 'clone', sampleAssetId: uuid(2), sampleAuthorization: true, scriptId: 'S09', name: '试听', tags: ['😀'.repeat(12)], notes: '😀'.repeat(200) };
  const clone = voices.buildVoiceClonePayload(base);
  assert.equal([...clone.tags[0]].length, 12);
  assert.equal([...clone.notes].length, 200);
  assert.throws(() => voices.buildVoiceClonePayload({ ...base, tags: ['😀'.repeat(13)] }), /12/);
  assert.throws(() => voices.buildVoiceClonePayload({ ...base, notes: '😀'.repeat(201) }), /200/);
  const calls = mockFetch([{ items: [], nextCursor: 'next-a' }, { items: [], nextCursor: null }, { items: [], nextCursor: null },
    { assets: [{ assetId: uuid(3), available: false }], materials: [] }]);
  for (const source of ['system', 'voice_cloning', 'voice_generation']) {
    await voices.apiListAudioVoices({ search: '声线', source, favorite: false, limit: 3, cursor: source === 'system' ? 'opaque' : undefined });
  }
  assert.deepEqual(calls.slice(0, 3).map(call => new URL(call.url, 'https://mio.test').searchParams.get('source')),
    ['system', 'voice_cloning', 'voice_generation']);
  assert.match(calls[0].url, /favorite=false&limit=3&cursor=opaque/);
  await assert.rejects(voices.apiResolveVoicePreview(uuid(3)), /暂不可用/);
  assert.deepEqual(body(calls[3]).assetIds, [uuid(3)]);
});

test('刷新后在对应音色卡恢复原克隆任务，未知配音可以请求停止，控制动作按同一编号去重', async () => {
  const cloneId = uuid(31), voiceRef = uuid(32), audioId = uuid(33), otherVoice = uuid(34);
  const clone = { jobId: cloneId, voiceRef, kind: 'clone', status: 'materializing', recoverable: true, errorCode: 'AUDIO_UPLOAD_FAILED' };
  const ready = { ...clone, status: 'ready', recoverable: false, errorCode: null, outputs: [{ index: 0, assetId: uuid(35) }] };
  const audio = { jobId: audioId, voiceRef: otherVoice, kind: 'tts', status: 'unknown', cancelRequested: false };
  const cancelled = { ...audio, cancelRequested: true };
  const voice = { voiceRef, source: 'voice_cloning', cloneStatus: 'pending', name: '原克隆音色', generationAvailable: false };
  const recoveredVoice = { ...voice, cloneStatus: 'ready', generationAvailable: true };
  const recoverGate = deferred();
  globalThis.localStorage = storage();
  writeWorkbenchPending('user-a', api.readWorkbenchJob('clone', { ...clone, status: 'queued', recoverable: false }));
  writeWorkbenchPending('user-a', api.readWorkbenchJob('audio', audio));
  assert.equal(readWorkbenchPending('user-a')[0].voiceRef, voiceRef);
  const calls = mockFetch([clone, audio, () => recoverGate.promise, ready, recoveredVoice, cancelled, cancelled]);
  const hook = await hookFixture('../../src/components/creation/useCreationGeneration.js', 'useCreationGeneration',
    { ...api, ...pending, ...request });
  const props = { userId: 'user-a', onPublished: () => assert.fail('克隆与未知配音都不发布到瀑布流'),
    onReport: (_kind, message) => assert.fail(message) };
  hook.render(props);
  await flush();
  assert.equal(calls.length, 2);

  const state = [];
  let position = 0;
  const useState = initial => {
    const index = position++;
    if (!(index in state)) state[index] = typeof initial === 'function' ? initial() : initial;
    return [state[index], value => { state[index] = typeof value === 'function' ? value(state[index]) : value; }];
  };
  const { AccountDubbingVoiceModal } = await components('../src/components/creation/CreationDubbingVoiceModal.jsx',
    ['AccountDubbingVoiceModal'], {
      useState, useEffect() {}, useRef: value => ({ current: value }), useCallback: callback => callback,
      useCustomVoiceStore: selector => selector({ jobs: [{ id: cloneId, voiceRef }] }),
      useAssetCursor: () => ({ items: [voice, { ...voice, voiceRef: otherVoice, name: '另一音色',
        cloneStatus: 'failed', errorCode: 'AUDIO_UPSTREAM_REJECTED', errorMessage: '请上传清晰的单人录音' }] }),
      ...voices, getProviderModelMessage, getAuthSessionGeneration: request.getAuthSessionGeneration,
      createPortal: node => node, document: { body: {} }, Button: 'Button', Select: 'Select', Checkbox: 'Checkbox',
      DubbingVoiceFilters: 'DubbingVoiceFilters', DubbingVoiceCard: 'DubbingVoiceCard',
      getLanguageFilterOptions: query => query, getLanguageDisplayName: value => value,
    });
  const { DubbingVoiceCard } = await components('../src/components/creation/DubbingVoiceCard.jsx', ['DubbingVoiceCard'], {
    useState: value => [typeof value === 'function' ? value() : value, () => {}], useEffect() {}, useRef: value => ({ current: value }),
    Button: 'Button', FavoriteIcon: 'FavoriteIcon', LoaderCircle: 'LoaderCircle', getClonePresentation, resolvePublicErrorMessage,
    getVoicePreviewState: () => ({ status: 'idle' }),
  });
  const renderVoices = (extraJobs = []) => {
    position = 0;
    const current = hook.render(props);
    return AccountDubbingVoiceModal({ cloneJobs: [...current.jobs.filter(job => job.type === 'clone'), ...extraJobs],
      onRecoverClone: job => current.control(job, 'recover'), showToast: (_kind, message) => assert.fail(message) });
  };
  find(renderVoices(), node => node.props?.role === 'tab' && node.children.includes('我的音色')).props.onClick();
  const cards = renderVoices();
  const voiceIds = [];
  find(cards, node => {
    if (node.type === 'DubbingVoiceCard') voiceIds.push(node.props.voice.id);
    return false;
  });
  assert.deepEqual(voiceIds, [voiceRef, otherVoice]);
  const failedCard = tree => find(tree, node => node.props?.voice?.id === otherVoice).props;
  const status = props => find(DubbingVoiceCard(props), node => node.props?.role === 'status').props.title;
  assert.equal(failedCard(cards).onRecover, undefined);
  assert.equal(status(failedCard(cards)), '生成失败 · 请上传清晰的单人录音');
  const failedJob = { voiceRef: otherVoice, status: 'failed', errorMessage: '音频过短' };
  assert.equal(status(failedCard(renderVoices([failedJob]))), '生成失败 · 音频过短');
  assert.equal(status(failedCard(renderVoices([{ ...failedJob, errorMessage: null }]))), '生成失败 · 请上传清晰的单人录音');
  assert.equal(status({ voice: { ...failedCard(cards).voice, errorMessage: null } }), '生成失败 · 配音请求被服务商拒绝，请检查模型、音色和参数');
  assert.equal(status({ voice: { ...failedCard(cards).voice, cloneStatus: 'ready' } }), '已就绪');
  const row = find(cards, node => node.props?.voice?.id === voiceRef);
  const button = find(DubbingVoiceCard(row.props), node => node.children?.includes('恢复原克隆任务'));
  const event = { stopPropagation() {} };
  const first = button.props.onClick(event);
  await flush();
  const duplicate = button.props.onClick(event);
  await flush();
  assert.equal(calls.length, 3);
  recoverGate.resolve(Response.json(ready));
  await Promise.all([first, duplicate]);
  await flush();
  const updated = find(renderVoices(), node => node.props?.voice?.id === voiceRef);
  assert.equal(updated.props.voice.cloneStatus, 'ready');
  assert.equal(updated.props.onRecover, undefined);
  assert.deepEqual(readWorkbenchPending('user-a').map(job => job.type), ['audio']);

  const { CreationTaskCard } = await components('../src/components/creation/CreationTaskCard.jsx', ['CreationTaskCard'], {
    TextButton: 'TextButton', FONT: 'font', canCancelWorkbenchAudio: api.canCancelWorkbenchAudio, workbenchErrorMessage: api.workbenchErrorMessage,
  });
  const current = hook.render(props);
  const audioJobs = current.jobs.filter(job => job.type === 'audio');
  const stop = find(CreationTaskCard({ job: audioJobs[0], onAction: current.control }), node => node.children?.includes('停止配音'));
  await stop.props.onClick();
  await flush();
  await current.control(audioJobs[0], 'cancel');
  const next = hook.render(props);
  const notices = CreationTaskCard({ job: next.jobs.find(job => job.type === 'audio'), onAction: next.control });
  assert.ok(find(notices, node => node.children?.includes('已请求停止')));
  assert.equal(find(notices, node => node.children?.includes('停止配音')), undefined);
  assert.deepEqual(calls.map(call => [call.options.method ?? 'GET', call.url]), [
    ['GET', '/api/v1/audio/jobs/' + cloneId], ['GET', '/api/v1/audio/jobs/' + audioId],
    ['POST', '/api/v1/audio/jobs/' + cloneId + '/recover'], ['GET', '/api/v1/audio/jobs/' + cloneId],
    ['GET', '/api/v1/audio/voices/' + voiceRef],
    ['POST', '/api/v1/audio/jobs/' + audioId + '/cancel'], ['GET', '/api/v1/audio/jobs/' + audioId],
  ]);
  for (const call of calls.filter(item => item.options.method === 'POST')) assert.deepEqual(body(call), {});
  hook.unmount();
});

test('本地引用替换、移除和卸载释放预览，卸载后迟到结果不重新创建 ObjectURL', async () => {
  const opened = [], released = [];
  const hook = await hookFixture('../../src/components/creation/useWorkbenchReferences.js', 'useWorkbenchReferences', {
    ...mediaFormats, mediaFile: file => file, checkImageReferenceSizes: parameters.checkImageReferenceSizes,
    URL: { createObjectURL: () => { const url = 'blob:' + opened.length; opened.push(url); return url; },
      revokeObjectURL: url => released.push(url) },
  });
  const file = new File(['image'], 'first.png', { type: 'image/png' });
  const report = () => assert.fail('不应出现上传提示');
  const view = hook.render('image', report);
  assert.equal(view.addFiles([file], () => {}), true);
  const [entry] = hook.render('image', report).items;
  const { referenceForDraft } = await import('../src/components/creation/useWorkbenchReferences.js');
  assert.doesNotMatch(JSON.stringify(referenceForDraft(entry)), /blob:/);
  view.remove(entry._uid);
  assert.deepEqual(released, ['blob:0']);
  view.replace([{ ...entry, _uid: 'replacement' }]);
  hook.unmount();
  view.replace([{ ...entry, _uid: 'late' }]);
  assert.deepEqual(opened, ['blob:0', 'blob:1']);
  assert.deepEqual(released, opened);
});

test('工作台切模型保留 WebP，按钮、快捷发送、选材与恢复后预检使用同一限制', async t => {
  const { selectWorkbenchModel } = await import('../src/components/creation/useWorkbenchModels.js');
  const { referenceForDraft } = await import('../src/components/creation/useWorkbenchReferences.js');
  const models = [['webp', ['image/webp']], ['png', ['image/png']], ['text', []], ['custom', undefined]]
    .map(([modelRef, allowedInputImageTypes]) => ({ modelRef, image: { parameters: { ...imageSpec, allowedInputImageTypes } } }));
  const photo = { _uid: 'original', mediaType: 'image', assetId: uuid(34), size: 120, name: '改名.jpg', contentType: 'image/webp' };
  const warnings = [];
  const report = (...args) => warnings.push(args);
  const { mediaFile } = await import('../src/api/WorkbenchUpload.js');
  const refs = await hookFixture('../../src/components/creation/useWorkbenchReferences.js', 'useWorkbenchReferences', {
    ...mediaFormats, mediaFile, checkImageReferenceSizes: parameters.checkImageReferenceSizes,
  });
  t.after(refs.unmount);
  refs.render('image', report).replace([photo]);
  const { items } = refs.render('image', report);
  const hook = await hookFixture('../../src/components/creation/CreationInputCard.jsx', 'CreationInputCard', {
    ...parameters, ...mediaFormats, selectWorkbenchModel, referenceForDraft, element, Fragment: 'fragment',
    CreationInputSurface: 'creation-input', CreationFileCard: 'reference', ALLOWED_IMAGE_EXTS: ['.jpg', '.webp'],
    captureCreationDraftScope: () => ({}), readCreationDraft: async () => null, saveCreationDraft() {},
    getAuthRequestSignal: signal => signal, useWorkbenchVideoCapabilities: () => ({}), interjectionLabels: () => [],
    useWorkbenchReferences: refs.render, useCreationPromptInteraction: () => ({
      hasContent: true, getPromptSnapshot: () => ({ text: '创作' }),
    }),
  });
  t.after(hook.unmount);
  const render = () => hook.render({ genType: 'image', modelDirectory: { models, defaultModel: models[0] },
    showToast: report, onSubmit: () => assert.fail('不兼容的图片不得提交') }).props;
  render();
  await flush();
  assert.equal(render().send.disabled, false);
  const surface = await hookFixture('../../src/components/creation/CreationInputSurface.jsx', 'CreationInputSurface', {
    element, Fragment: 'fragment', ComposerSurface: 'surface', CreationUploadArea: 'upload', CreationParamsControls: 'controls',
    CreationSendButton: 'send', CreationPromptEditor: 'editor', CreationInputOverlays: 'overlays', GenTypeSelector: 'type',
    ModelSelector: 'model', ParamsSelector: 'params', RefModeSelector: 'mode', VideoParamsSelector: 'video',
  });
  const drop = find(surface.render(render()), node => node.type === 'surface').props.onDrop;
  const calls = mockFetch([]);
  drop({ dataTransfer: { files: [new File(['photo'], 'new.PNG')] }, preventDefault() {} });
  assert.deepEqual(warnings.pop(), ['warning', '当前模型不支持 PNG']);
  assert.equal(render().prompt.files.length, 1);
  assert.equal(calls.length, 0);
  for (const model of ['png', 'text']) {
    render().controls.onModelChange(model);
    const state = render();
    assert.equal(state.prompt.files[0], items[0]);
    assert.equal(state.prompt.renderFileCard(photo, 0).props.formatIssue, '当前模型不支持 WebP');
    assert.deepEqual(state.overlays.allowedInputFormats, model === 'text' ? [] : ['image/png']);
    assert.equal(state.send.disabled, true);
    await state.send.onClick();
    assert.deepEqual(warnings.at(-1), ['warning', '当前模型不支持 WebP']);
    await assert.rejects(references.prepareWorkbenchReferences('image', items,
      { allowedInputFormats: state.overlays.allowedInputFormats }), /不支持 WebP/);
  }
  for (const model of ['webp', 'custom']) {
    render().controls.onModelChange(model);
    assert.equal(render().prompt.files[0], items[0]);
    assert.equal(render().send.disabled, false);
    assert.equal(render().upload.formatIssues.size, 0);
  }
});

test('工作台上传与首尾帧的原生文件框随模型能力变化，缺省保留原入口', async () => {
  const { CreationUploadArea } = await components('../src/components/creation/CreationUploadArea.jsx',
    ['CreationUploadArea'], { ...mediaFormats, useEffect() {}, useRef: current => ({ current }), useState: initial => [initial, () => {}] });
  const allowedInputFormats = { image: ['image/heic'], video: ['video/quicktime'], audio: [] };
  const getInput = tree => find(tree.type(tree.props), node => node.type === 'input').props;
  const props = { genType: 'video', uploadProps: { acceptAttr: '.jpg,.mp4' } };
  assert.equal(getInput(CreationUploadArea(props)).accept, '.jpg,.mp4');
  assert.equal(getInput(CreationUploadArea({ ...props, allowedInputFormats })).accept, 'image/heic,.heic,video/quicktime,.mov');
  const frames = CreationUploadArea({ ...props, refMode: 'frame', allowedInputFormats });
  const first = find(frames.type(frames.props), node => node.props?.label === '首帧');
  assert.equal(getInput(first).accept, 'image/heic,.heic');
});

test('复刻目录限制实际上传样本，拒绝时不申请签名，视觉目录保留输入类型和人话报错', async () => {
  const { apiGetModels } = await import('../src/api/config.js');
  const parameters = { allowedSampleTypes: ['audio/mpeg', 'audio/mp4'] };
  const metadata = { allowedInputImageTypes: ['image/webp'] };
  const calls = mockFetch([{ items: [{ modelRef: 'clone', parameters }] }, { items: [{ adaptation: { metadata } }] }]);
  const { items: [model] } = await api.apiListWorkbenchAudioModels('clone');
  assert.equal(calls[0].url, '/api/v1/audio/models?operation=clone');
  await assert.rejects(voices.apiCloneRecordedVoice({ requestId: uuid(2), modelRef: model.modelRef,
    capabilities: model.parameters, sampleAuthorization: true, scriptId: 'S01', name: '配音',
    file: new File(['wave'], 'voice.wav', { type: 'audio/wav' }) }), /当前模型不支持 WAV 录音样本/);
  assert.equal(calls.length, 1);
  const { items: [chat] } = await apiGetModels({ category: 'chat' });
  assert.deepEqual(chat.adaptation.metadata, metadata);
  for (const [code, hint] of [['ASSET_INPUT_INVALID', /素材/], ['AUDIO_SAMPLE_FORMAT_INVALID', /录音样本格式/]]) {
    assert.match(getProviderModelMessage(code), hint);
    assert.equal(api.workbenchErrorMessage({ code, message: code }), getProviderModelMessage(code));
  }
});

test('录音面板切换复刻模型时按最终 WAV 校验，保留临时录音和授权', async t => {
  const policy = await import('../src/utils/VoiceClonePolicy.js');
  const models = [['wav', ['audio/wav']], ['mp3', ['audio/mpeg']]]
    .map(([modelRef, allowedSampleTypes]) => ({ name: modelRef, modelRef, parameters: { allowedSampleTypes } }));
  const submissions = [];
  let recorder;
  class MediaRecorder {
    mimeType = 'audio/webm';
    start() { recorder = this; }
  }
  const hook = await hookFixture('../../src/components/creation/CreationVoiceRecordingStep.jsx', 'CreationVoiceRecordingStep', {
    ...policy, element, Fragment: 'fragment', Button: 'button', ModelSelector: 'selector', micIcon: '', switchIcon: '',
    navigator: { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [] }) } }, MediaRecorder, window: { MediaRecorder },
    useWorkbenchAudioModels(operation) { assert.equal(operation, 'clone'); return { models }; },
  });
  t.after(hook.unmount);
  const render = () => hook.render({ onGenerate: value => submissions.push(value) });
  const button = () => find(render(), node => node.props?.variant === 'primary').props;
  await find(render(), node => node.props?.['aria-label'] === '开始录音').props.onClick();
  recorder.ondataavailable({ data: new Blob(['test']) });
  recorder.onstop();
  find(render(), node => node.props?.type === 'checkbox').props.onChange({ target: { checked: true } });
  assert.equal(button().disabled, false);
  const change = find(render(), node => node.type === 'selector').props.onChange;
  change('mp3');
  assert.equal(button().disabled, true);
  assert.match(find(render(), node => node.props?.role === 'alert').children.join(''), /不支持 WAV/);
  button().onClick();
  assert.equal(submissions.length, 0);
  change('wav');
  assert.equal(button().disabled, false);
  button().onClick();
  assert.equal(submissions[0].audio.type, 'audio/webm');
  assert.deepEqual(submissions[0].capabilities.allowedSampleTypes, ['audio/wav']);
});

test('工作台视频按生效模式重算格式，切回后原引用可以再次提交', async t => {
  const { selectWorkbenchModel } = await import('../src/components/creation/useWorkbenchModels.js');
  const { referenceForDraft } = await import('../src/components/creation/useWorkbenchReferences.js');
  const model = { modelRef: 'video' };
  const photo = { _uid: 'heic', assetId: uuid(800), mediaType: 'image', contentType: 'image/heic' };
  const mode = (name, image) => videoMode(name, { allowedInputMedia: { image, video: [], audio: [] } });
  const capability = { available: true, modes: [mode('full', ['image/heic']), mode('first_frame', ['image/png'])] };
  const hook = await hookFixture('../../src/components/creation/CreationInputCard.jsx', 'CreationInputCard', {
    ...parameters, ...mediaFormats, ...references, selectWorkbenchModel, referenceForDraft, element, Fragment: 'fragment',
    CreationInputSurface: 'creation-input', CreationFileCard: 'reference', TextButton: 'button',
    ALLOWED_IMAGE_EXTS: [], ALLOWED_VIDEO_EXTS: [], ALLOWED_AUDIO_EXTS: [],
    captureCreationDraftScope: () => ({}), readCreationDraft: async () => null, saveCreationDraft() {},
    getAuthRequestSignal: signal => signal, useWorkbenchVideoCapabilities: () => ({ capability }), interjectionLabels: () => [],
    useWorkbenchReferences: () => ({ items: [photo] }), useCreationPromptInteraction: () => ({
      hasContent: true, getPromptSnapshot: () => ({ text: '提示词' }),
    }),
  });
  t.after(hook.unmount);
  const render = () => hook.render({ genType: 'video', modelDirectory: { models: [model], defaultModel: model } }).props;
  render();
  await flush();
  assert.equal(render().send.disabled, false);
  render().controls.videoParams.patch('mode', 'first_frame');
  const state = render();
  assert.deepEqual(state.overlays.allowedInputFormats.image, ['image/png']);
  assert.equal(state.upload.formatIssues.get(photo._uid), '当前模型不支持 HEIC');
  assert.equal(state.send.disabled, true);
  state.controls.videoParams.patch('mode', 'full');
  assert.equal(render().prompt.files[0], photo);
  assert.equal(render().send.disabled, false);
});

test('恢复原工作台任务时网络、408、429、5xx 连续退避至 30 秒，读取成功立刻恢复 3 秒', async t => {
  globalThis.localStorage = storage();
  const props = { userId: 'recover-backoff', onReport: (_, message) => assert.fail(message) };
  const jobId = uuid(831);
  const active = { jobId, status: 'processing' };
  writeWorkbenchPending(props.userId, api.readWorkbenchJob('image', active));
  const unavailable = status => () => Response.json({ error: { message: '稍后重试' } }, { status });
  const calls = mockFetch([() => { throw new TypeError('offline'); }, unavailable(408), unavailable(429),
    unavailable(501), unavailable(599), active, unavailable(503), active, { jobId, status: 'completed' }]);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const hook = await hookFixture('../../src/components/creation/useCreationGeneration.js', 'useCreationGeneration',
    { ...api, ...pending, ...request });
  t.after(hook.unmount);
  hook.render(props);
  await flush();
  assert.equal(calls.length, 1);
  for (const delay of [6000, 12000, 24000, 30000, 30000, 3000, 6000, 3000]) {
    const before = calls.length;
    t.mock.timers.tick(delay - 1);
    await flush();
    assert.equal(calls.length, before);
    t.mock.timers.tick(1);
    await flush();
    assert.equal(calls.length, before + 1);
  }
  assert.ok(calls.every(call => (call.options.method ?? 'GET') === 'GET' && call.url === '/api/v1/compute/images/' + jobId));
  assert.equal(hook.render(props).jobs[0].status, 'completed');
  assert.deepEqual(readWorkbenchPending(props.userId), []);
});

test('编辑任务已完成但结果读取连续失败时仍退避至 30 秒，原任务回写成功后停止', async t => {
  globalThis.localStorage = storage();
  const jobId = uuid(833), assetId = uuid(834);
  const done = { jobId, status: 'completed', outputs: [{ index: 0, assetId }] };
  const published = [];
  const props = {
    userId: 'edit-backoff', onReport: (_, message) => assert.fail(message),
    onEdited: (job, signal) => apiReadEditedImage(job.outputs[0].assetId, { historyOnly: true, signal }),
    onPublished: job => published.push(job.id),
  };
  writeWorkbenchPending(props.userId, { ...api.readWorkbenchJob('image', done),
    edit: { kind: 'image', mode: 'upscale', sourceId: uuid(835) } });
  const unavailable = status => () => Response.json({ error: { message: '稍后重试' } }, { status });
  const calls = mockFetch([unavailable(503), unavailable(429), () => { throw new TypeError('offline'); },
    unavailable(502), unavailable(503),
    { materials: [], assets: [{ assetId, available: true, originalUrl: 'https://image.test/result' }] },
  ].flatMap(result => [done, result]));
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const hook = await hookFixture('../../src/components/creation/useCreationGeneration.js', 'useCreationGeneration',
    { ...api, ...pending, ...request });
  t.after(hook.unmount);
  hook.render(props);
  await flush();
  assert.equal(calls.length, 2);
  for (const delay of [6000, 12000, 24000, 30000, 30000]) {
    const before = calls.length;
    t.mock.timers.tick(delay - 1);
    await flush();
    assert.equal(calls.length, before);
    assert.deepEqual(published, []);
    t.mock.timers.tick(1);
    await flush();
    assert.equal(calls.length, before + 2);
  }
  t.mock.timers.tick(60000);
  await flush();
  assert.deepEqual(calls.map(call => call.url), Array(6).fill(['/api/v1/compute/images/' + jobId, '/api/v1/assets/resolve']).flat());
  assert.deepEqual(published, [jobId]);
  assert.deepEqual(readWorkbenchPending(props.userId), []);
});

test('工作台退避时离开取消计时，401、403、404 不再排队，404 清除本地待查编号', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const status of [503, 403, 404, 401]) {
    globalThis.localStorage = storage();
    const props = { userId: 'recover-stop', onReport: () => {} };
    const jobId = uuid(832);
    writeWorkbenchPending(props.userId, api.readWorkbenchJob('image', { jobId, status: 'processing' }));
    const calls = mockFetch([() => Response.json({ error: { message: '读取失败' } }, { status })]);
    const hook = await hookFixture('../../src/components/creation/useCreationGeneration.js', 'useCreationGeneration',
      { ...api, ...pending, ...request });
    hook.render(props);
    await flush();
    if (status === 503) hook.unmount();
    t.mock.timers.tick(60000);
    await flush();
    assert.equal(calls.length, 1);
    if (status === 404) {
      assert.equal(hook.render(props).jobs[0].status, 'not_found');
      assert.deepEqual(readWorkbenchPending(props.userId), []);
    }
    if (status !== 503) hook.unmount();
  }
});
