import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { transformWithOxc } from 'vite';
import { mockFetch, request } from './lib/mio-contract-harness.mjs';
import { closestImageAspectRatio, OUTPAINT_DEFAULT_PROMPT, OUTPAINT_SCENE, SMART_UPSCALE_SIZES, validateExpansion } from '../src/utils/MediaEditPolicy.js';
import { getProviderModelMessage } from '../src/utils/ProviderModelMessages.js';
import { buildImageEditRequest } from '../src/utils/MediaEditRequest.js';
import { OPEN_ONELINK_CONFIG_EVENT, openOneLinkConfig } from '../src/components/image-edit/ImageSceneActions.js';

const { apiPrepareEditSource, apiResolveImageEdit, apiSubmitImageEdit, prepareImageEditCommand, resolveImageEditSelection } = await import('../src/api/ImageEdit.js');
const { apiSubmitWorkbenchImage } = await import('../src/api/creation.js');
const uuid = n => 'a0000000-0000-4000-8000-' + String(n).padStart(12, '0');
const parameters = {
  allowedAspectRatios: [], allowedSizes: ['4K'], defaultSize: null, maxN: 1, maxReferenceImages: 3,
};
const model = (modelRef, metadata) => ({
  modelRef, image: { runnable: true, parameters, adaptation: { metadata: { image: metadata } } },
});
const nativeEdit = model('one-image', { modes: ['generate', 'edit'], mask: { format: 'png' },
  references: { maxImages: 3 }, async: { operations: ['edit'], maxQueries: 6, maxAgeSeconds: 60 } });
const directory = { items: [nativeEdit], defaults: [{ usage: 'image', modelRef: nativeEdit.modelRef, effective: true }],
  scenes: { 'image.inpaint': { available: true } } };
const ready = { assetId: uuid(1), status: 'ready', size: 1024 };
const mask = new Blob([Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZlSAAAAAASUVORK5CYII=', 'base64')],
  { type: 'image/png' });
test.before(() => request.setAuthSession({ userId: 'editor', sessionId: 'active' }));

test('工作台超清和多机位只发送允许的尺寸、提示词与参考图数组', async () => {
  const previousModel = model('image-kling-v3-omni', { modes: ['generate'], references: { maxImages: 3 },
    async: { operations: ['generate'], maxQueries: 6, maxAgeSeconds: 60 } });
  previousModel.image.parameters = { ...parameters, allowedSizes: ['1K', '2K'] };
  for (const [items, options, target, expected] of [
    [[previousModel], { mode: 'upscale', target_resolution: '4K', sourceSize: { width: 1921, height: 1080 } },
      { sceneKey: 'image.smart_upscale' }, { prompt: '提高清晰度并保留原图细节', size: '4K', aspect_ratio: '16:9' }],
    [[nativeEdit], { edit_mode: 'multi_angle', internal_prompt: '左侧视角' }, { modelRef: nativeEdit.modelRef }, { prompt: '左侧视角' }],
  ]) {
    const card = { assetId: uuid(1), modelRef: items[0].modelRef, originalUrl: 'https://cos.test/source', width: 800, height: 800 };
    const source = await apiPrepareEditSource(card);
    const calls = mockFetch([{ items, defaults: [{ usage: 'image', modelRef: items[0].modelRef, effective: true }],
      scenes: { 'image.smart_upscale': { available: true, supportedSizes: ['4K'] } } }, ready,
      { jobId: uuid(3), status: 'accepted' }]);
    const requestOptions = options.mode === 'upscale' ? buildImageEditRequest(card, options) : options;
    const result = await apiSubmitImageEdit(source, { ...requestOptions, idempotency_key: uuid(4) });
    assert.equal(result.jobId, uuid(3));
    assert.deepEqual(calls.map(call => [call.options.method ?? 'GET', call.url]), [
      ['GET', '/api/v1/providers/models?category=image'], ['GET', '/api/v1/assets/' + source.id],
      ['POST', '/api/v1/compute/images'],
    ]);
    assert.deepEqual(JSON.parse(calls[2].options.body), { requestId: uuid(4), ...target,
      parameters: { ...expected, imageAssetIds: [source.id] } });
  }
});

test('工作台图片目标严格二选一，只接受已上线的图片场景', async () => {
  const sceneKey = 'image.smart_upscale';
  const input = { requestId: uuid(4), parameters: { prompt: '超清', size: '4K', imageAssetId: uuid(1) } };
  const calls = mockFetch([{ jobId: uuid(3), status: 'accepted' }, { jobId: uuid(5), status: 'accepted' }]);
  for (const target of [{ sceneKey, modelRef: 'image-model' }, { sceneKey, modelRef: null }, { sceneKey: null, modelRef: 'image-model' },
    {}, { modelRef: null }, { sceneKey: null }, { sceneKey: 'image.inpaint' }, { sceneKey: OUTPAINT_SCENE, modelRef: null }]) {
    assert.throws(() => apiSubmitWorkbenchImage({ ...input, ...target }), /图片模型或图片场景|不支持所选图片场景|请选择可用的图片模型/);
  }
  for (const mode of ['upscale', 'outpaint']) {
    for (const modelRef of ['image-model', null]) {
      await assert.rejects(apiSubmitImageEdit({ id: uuid(1) }, { mode, modelRef }),
        { terminal: true, rejected: true, message: /请省略 modelRef/ });
    }
  }
  assert.equal(calls.length, 0);
  await apiSubmitWorkbenchImage({ ...input, sceneKey });
  assert.deepEqual(JSON.parse(calls[0].options.body), { ...input, sceneKey });
  const outpaint = { prompt: '扩展背景', geometry: { left: 4, top: 1, right: 0, bottom: 0 }, imageAssetIds: [uuid(1)] };
  await apiSubmitWorkbenchImage({
    requestId: uuid(6), sceneKey: OUTPAINT_SCENE,
    parameters: { ...input.parameters, ...outpaint, operation: 'outpaint', async: true, n: 1 },
  });
  assert.deepEqual(JSON.parse(calls[1].options.body), { requestId: uuid(6), sceneKey: OUTPAINT_SCENE, parameters: outpaint });
});

test('工作台智能超清受理后只读原任务，异步不兼容失败保留实际档位的错误', async () => {
  const directory = { scenes: { 'image.smart_upscale': { available: true, supportedSizes: ['4K'] } } };
  const failed = { jobId: uuid(3), status: 'failed', errorCode: 'IMAGE_OPERATION_UNSUPPORTED', outputs: [] };
  const calls = mockFetch([directory, ready, { jobId: uuid(3), status: 'accepted' }, failed]);
  const accepted = await apiSubmitImageEdit({ id: uuid(1), width: 1280, height: 720 }, { mode: 'upscale', target_resolution: '4K' });
  await assert.rejects(apiResolveImageEdit(accepted, 'upscale', { checkSession() {} }), {
    message: /智能超清场景不支持当前图片比例和画质组合/, terminal: true,
  });
  assert.deepEqual(calls.map(call => call.options.method ?? 'GET'), ['GET', 'GET', 'POST', 'GET']);
  assert.equal(JSON.parse(calls[2].options.body).parameters.size, '4K');
  assert.equal(calls[3].url, `/api/v1/compute/images/${accepted.jobId}`);
});

test('场景错误按场景键选文案，未知场景保留通用提示', () => {
  for (const [key, label, unsupported] of [
    ['image.inpaint', '局部重绘场景', '默认提示'],
    ['image.smart_upscale', '智能超清场景', '智能超清场景不支持当前图片比例和画质组合'],
    [OUTPAINT_SCENE, '扩图场景', '扩图场景不支持当前图片参数'],
    ['image.other', '当前场景', '默认提示'],
  ]) {
    assert.equal(getProviderModelMessage('SCENE_NOT_ENABLED', '默认提示', key), `${label}尚未启用`);
    assert.equal(getProviderModelMessage('SCENE_MODEL_UNAVAILABLE', '默认提示', key), `${label}暂无可用模型`);
    assert.equal(getProviderModelMessage('IMAGE_OPERATION_UNSUPPORTED', '默认提示', key), unsupported);
  }
});

test('标准比例在横竖旋转后互为倒数，极端横竖图取各自的边界档位', () => {
  for (const [width, height, landscape, portrait] of [
    [23, 20, '1:1', '1:1'], [7, 6, '4:3', '3:4'],
    [Number.MAX_VALUE, Number.MIN_VALUE, '21:9', '9:16'],
  ]) {
    assert.equal(closestImageAspectRatio({ width, height }), landscape);
    assert.equal(closestImageAspectRatio({ width: height, height: width }), portrait);
  }
});

test('智能超清选择最接近的标准比例，未知原图尺寸不提交比例', async () => {
  for (const [width, height, expected] of [
    [500, 500, '1:1'], [401, 300, '4:3'], [600, 800, '3:4'], [1918, 1080, '16:9'], [1080, 1920, '9:16'],
    [1500, 1000, '3:2'], [1000, 1500, '2:3'], [2100, 900, '21:9'], [Number.MAX_VALUE, Number.MIN_VALUE, '21:9'],
  ]) {
    assert.equal(closestImageAspectRatio({ width, height }), expected);
  }
  for (const dimensions of [undefined, null, {}, { width: '200', height: 200 }, { width: 0, height: 200 },
    { width: 800, height: -800 }, { width: Infinity, height: 100 }, { width: 100, height: NaN }]) {
    assert.equal(closestImageAspectRatio(dimensions), undefined);
  }
  const calls = mockFetch([{ scenes: { 'image.smart_upscale': { available: true } } }, ready]);
  assert.deepEqual(await prepareImageEditCommand({ id: uuid(1) }, { mode: 'upscale', target_resolution: '3K' }), {
    routeMode: 'scene', sceneKey: 'image.smart_upscale', parameters: {
      operation: 'smart_upscale', imageAssetId: uuid(1), prompt: '提高清晰度并保留原图细节', size: '3K',
    },
  });
  assert.deepEqual(calls.map(call => call.options.method ?? 'GET'), ['GET', 'GET']);
});

test('智能超清弹窗复用原图加载尺寸、筛选档位，切换图片后使用当前卡片', async () => {
  const url = new URL('../src/components/image-edit/UpscaleModal.jsx', import.meta.url);
  const source = (await readFile(url, 'utf8')).replace(/^import .+\n/gm, '').replace('export default function ', 'function ');
  const { code } = await transformWithOxc(source, 'UpscaleModal.jsx', { jsx: { runtime: 'classic', pragma: 'element' } });
  const updates = [];
  const calls = [];
  const sourceImage = { current: null };
  let cursor = 0;
  let comparison = {};
  const fixture = {
    element: (type, props, ...children) => ({ type, props, children }),
    useRef: () => sourceImage,
    useState(initial) {
      const index = cursor++;
      if (!(index in updates)) updates[index] = initial;
      return [updates[index], value => { updates[index] = value; }];
    },
    useImageEditSubmission: () => ({ busy: false, submit: (...args) => calls.push(args), comparison }),
    showGlobalToast: () => {}, SMART_UPSCALE_SIZES,
    ...Object.fromEntries(['ImageEditChrome', 'ImageEditComparison', 'ComparisonImage', 'QualityOption', 'UpscaleFooter'].map(name => [name, name])),
  };
  const Modal = new Function(...Object.keys(fixture), code + '\nreturn UpscaleModal;')(...Object.values(fixture));
  const render = props => { cursor = 0; return Modal(props); };
  const nodes = (item, type) => Array.isArray(item) ? item.flatMap(child => nodes(child, type))
    : item?.type === type ? [item] : nodes(item?.children ?? [], type);
  const card = { imageUrl: '/preview.png', originalUrl: '/original.png', width: 800, height: 800 };
  const supportedSizes = ['4K', '3K'];
  const view = render({ card, supportedSizes });
  assert.deepEqual(nodes(view, 'QualityOption').map(({ props }) => [props.value, props.selected]), [['4K', true], ['3K', false]]);
  const [image] = nodes(view, 'ComparisonImage');
  assert.equal(image.props.src, card.originalUrl);
  image.props.onLoad({ currentTarget: { naturalWidth: 1920, naturalHeight: 1080 } });
  await view.props.footer.props.onSubmit();
  assert.deepEqual(calls.pop(), [{ mode: 'upscale', target_resolution: '4K', sourceSize: { width: 1920, height: 1080 } }]);
  nodes(view, 'QualityOption')[1].props.onClick('3K');
  const changed = render({ card: { imageUrl: '/other.png', width: 900, height: 600 }, supportedSizes });
  await changed.props.footer.props.onSubmit();
  assert.deepEqual(calls.pop(), [{ mode: 'upscale', target_resolution: '3K', sourceSize: { width: 900, height: 600 } }]);
  assert.deepEqual(nodes(render({ card }), 'QualityOption').map(({ props }) => props.value), ['2K', '3K', '4K']);
  const unavailable = render({ card, supportedSizes: [] });
  assert.equal(unavailable.props.footer.props.disabled, true);
  assert.deepEqual(nodes(unavailable, 'QualityOption'), []);
  await unavailable.props.footer.props.onSubmit();
  assert.deepEqual(calls, []);
  comparison = { retrySave: true, retryLabel: '查询原任务' };
  const retry = render({ card, supportedSizes: [] });
  assert.equal(retry.props.footer.props.disabled, false);
  await retry.props.footer.props.onSubmit();
  assert.deepEqual(calls, [[]]);
});

test('扩图弹窗从原图读取像素尺寸，提交意图省略模型字段', async () => {
  const url = new URL('../src/components/image-edit/OutpaintModal.jsx', import.meta.url);
  const source = (await readFile(url, 'utf8')).replace(/^import .+\n/gm, '').replace('export default function ', 'function ');
  const { code } = await transformWithOxc(source, 'OutpaintModal.jsx', { jsx: { runtime: 'classic', pragma: 'element' } });
  const submitCalls = [];
  const values = [];
  let cursor = 0;
  const fixture = {
    element: (type, props, ...children) => ({ type, props, children }),
    useCallback: callback => callback,
    useState(initial) {
      const index = cursor++;
      if (!(index in values)) values[index] = initial;
      return [values[index], value => { values[index] = value; }];
    },
    useImageEditSubmission: () => ({ submit: input => submitCalls.push(input), comparison: {} }),
    showGlobalToast: message => assert.fail(message),
    validateExpansion,
    ...Object.fromEntries(['ImageEditChrome', 'ImageEditComparison', 'ImageEditFooter', 'RatioIcon', 'OriginalRatioIcon', 'TextField'].map(name => [name, name])),
  };
  const Modal = new Function(...Object.keys(fixture), code + '\nreturn OutpaintModal;')(...Object.values(fixture));
  const card = { imageUrl: '/preview.png', originalUrl: '/original.png', width: 800, height: 400 };
  const render = () => { cursor = 0; return Modal({ card }); };
  const loader = render().children[0].children.find(child => child.props?.className === 'outpaint-image-loader');
  assert.equal(loader.props.src, card.originalUrl);
  loader.props.onLoad({ currentTarget: { naturalWidth: 9, naturalHeight: 7 } });
  render().props.footer.props.onSubmit();
  assert.deepEqual(submitCalls, [{
    mode: 'outpaint', prompt: '', sourceSize: { width: 9, height: 7 },
    expandOptions: { left_expansion_ratio: 0.25, right_expansion_ratio: 0.25,
      up_expansion_ratio: 0.25, down_expansion_ratio: 0.25 },
  }]);
});

test('重绘保留原件和 PNG 蒙版的资产编号，平台目标省略默认模型的异步与尺寸参数', async () => {
  const source = await apiPrepareEditSource({ assetId: uuid(1), modelRef: nativeEdit.modelRef, originalUrl: 'https://cos.test/source' });
  const calls = mockFetch([directory, ready,
    { assetId: uuid(2), uploadUrl: 'https://cos.test/upload', uploadHeaders: { 'x-cos-forbid-overwrite': 'true' } },
    () => new Response(''), { assetId: uuid(2), status: 'ready' }]);
  const result = await prepareImageEditCommand(source, { mode: 'inpaint', prompt: '改成深蓝', mask, target_resolution: '4K' });
  assert.deepEqual(result, { routeMode: 'scene', sceneKey: 'image.inpaint', parameters: {
    prompt: '改成深蓝', operation: 'edit', imageAssetId: source.id, maskAssetId: uuid(2),
  } });
  assert.deepEqual(calls.map(call => call.options.method ?? 'GET'), ['GET', 'GET', 'POST', 'PUT', 'POST']);
  assert.deepEqual(JSON.parse(calls[2].options.body), { filename: 'image-mask.png', contentType: 'image/png', size: mask.size });
  assert.equal(calls[3].options.headers['x-cos-forbid-overwrite'], 'true');
  assert.equal(calls[4].url, '/api/v1/assets/' + uuid(2) + '/complete');
});

test('蒙版编辑保留源身份、PNG、参考图预算和取消边界', async () => {
  const source = { id: uuid(1) };
  const options = { mode: 'erase', mask };
  const noRequests = mockFetch([]);
  await assert.rejects(prepareImageEditCommand({ id: 'local-image' }, options), {
    message: '当前图片缺少真实源资产编号', terminal: true, rejected: true,
  });
  assert.equal(noRequests.length, 0);

  const invalidMask = mockFetch([directory]);
  await assert.rejects(prepareImageEditCommand(source, { ...options, mask: new Blob(['jpg'], { type: 'image/jpeg' }) }), {
    message: '缺少有效的 PNG 编辑蒙版', terminal: true, rejected: true,
  });
  assert.equal(invalidMask.length, 1);

  const overBudget = mockFetch([directory, { ...ready, size: 16 * 1024 * 1024 + 1 }]);
  await assert.rejects(prepareImageEditCommand(source, options), {
    message: '每张参考图片须不超过 16 MiB', terminal: true, rejected: true,
  });
  assert.deepEqual(overBudget.map(call => call.url), ['/api/v1/providers/models?category=image', '/api/v1/assets/' + source.id]);

  const controller = new AbortController();
  const cancelled = mockFetch([() => {
    controller.abort();
    return Response.json(directory);
  }]);
  await assert.rejects(prepareImageEditCommand(source, { ...options, signal: controller.signal }), {
    name: 'AbortError', terminal: true, rejected: true,
  });
  assert.equal(cancelled.length, 1);
});

test('工作台重绘、消除直接拒绝，业务云编辑走对应的保存入口', async () => {
  const calls = mockFetch([]);
  const source = { id: uuid(1), modelRef: nativeEdit.modelRef };
  for (const mode of ['inpaint', 'erase']) {
    await assert.rejects(apiSubmitImageEdit(source, { mode, prompt: '绘制', mask }), {
      rejected: true, terminal: true, message: '工作台暂不支持此编辑模式，请在画布或分镜中使用',
    });
  }
  await assert.rejects(apiSubmitImageEdit(source, { mode: 'upscale', business_context: { kind: 'storyboard' } }),
    { rejected: true, message: /尚未接入/ });
  await assert.rejects(apiSubmitImageEdit(source, { mode: 'outpaint', business_context: { kind: 'canvas' } }),
    { rejected: true, message: /尚未接入/ });
  assert.equal(calls.length, 0);
});

test('通用扩图只选平台场景，按原图尺寸换算四边像素', async () => {
  const calls = mockFetch([{ scenes: { [OUTPAINT_SCENE]: { available: true } } }, ready]);
  const planned = await prepareImageEditCommand({ id: uuid(1), modelRef: 'stale-source-model' }, {
    mode: 'outpaint', sourceSize: { width: 800, height: 400 },
    expandOptions: { left_expansion_ratio: 0.5, right_expansion_ratio: 0, up_expansion_ratio: 0.25, down_expansion_ratio: 0 },
  });
  assert.deepEqual(planned, { routeMode: 'scene', sceneKey: OUTPAINT_SCENE, parameters: {
    prompt: OUTPAINT_DEFAULT_PROMPT, operation: 'outpaint', imageAssetId: uuid(1),
    geometry: { left: 400, right: 0, top: 100, bottom: 0 },
  } });
  assert.equal(calls.length, 2);
  assert.ok(calls.every(call => call.options.method == null || call.options.method === 'GET'));
});

test('扩图场景不可用时只读目录，按不可用原因显示提示', async () => {
  for (const [reason, message] of [
    ['SCENE_NOT_ENABLED', '扩图场景尚未启用'],
    ['SCENE_MODEL_UNAVAILABLE', '扩图场景暂无可用模型'],
    ['PROVIDER_NOT_CONFIGURED', '请先配置 OneLinkAI API Key'],
  ]) {
    const calls = mockFetch([{ items: [nativeEdit], scenes: { [OUTPAINT_SCENE]: { available: false, reason } } }]);
    await assert.rejects(resolveImageEditSelection({ id: uuid(1), modelRef: nativeEdit.modelRef }, {
      mode: 'outpaint', geometry: { left: 0, right: 1, top: 0, bottom: 0 },
    }), { rejected: true, message });
    assert.deepEqual(calls.map(call => [call.options.method ?? 'GET', call.url]), [['GET', '/api/v1/providers/models?category=image']]);
  }
});

test('扩图任务失败只读原任务，显示图片或范围错误', async () => {
  const accepted = { jobId: uuid(3), status: 'accepted' };
  const calls = mockFetch([{ ...accepted, status: 'rejected', errorCode: 'IMAGE_INPUT_INVALID', outputs: [] }]);
  await assert.rejects(apiResolveImageEdit(accepted, 'outpaint', { checkSession() {} }), {
    message: '图片或扩图范围无效，请检查原图和画布范围', terminal: true,
  });
  assert.deepEqual(calls.map(call => [call.options.method ?? 'GET', call.url]), [
    ['GET', '/api/v1/compute/images/' + accepted.jobId],
  ]);
});

test('图片编辑对比区仅为场景拒绝显示已有配置卡操作，保留原任务查询', async () => {
  const source = (await readFile(new URL('../src/components/image-edit/ImageEditComparison.jsx', import.meta.url), 'utf8'))
    .replace(/^import .+\n/gm, '').replace(/^export (?:default )?function /gm, 'function ');
  const { code } = await transformWithOxc(source, 'ImageEditComparison.jsx', { jsx: { runtime: 'classic', pragma: 'element' } });
  const element = (type, props, ...children) => ({ type, props, children });
  const render = new Function('element', 'Button', 'openOneLinkConfig', code + '\nreturn ImageEditComparison;')(
    element, 'Button', openOneLinkConfig,
  );
  const actions = comparison => {
    const result = render({ comparison: { active: true, ...comparison }, onRetry: () => assert.fail('配置跳转不查询或提交任务') });
    return result.children[1].children.find(child => child?.props?.role === 'alert').children
      .filter(child => child?.type === 'Button');
  };
  const error = getProviderModelMessage('SCENE_CUSTOM_PROVIDER_UNSUPPORTED');
  let opens = 0;
  const count = () => { opens++; };
  window.addEventListener(OPEN_ONELINK_CONFIG_EVENT, count);
  try {
    assert.deepEqual(actions({ error: '其他错误' }), []);
    const [configure, retry] = actions({ error, sceneUnsupported: true, retrySave: true, retryLabel: '查询原任务' });
    assert.deepEqual(configure.children, ['配置 OneLinkAI']);
    assert.deepEqual(retry.children, ['查询原任务']);
    assert.equal(opens, 0);
    configure.props.onClick();
    assert.equal(opens, 1);
  } finally { window.removeEventListener(OPEN_ONELINK_CONFIG_EVENT, count); }
});
