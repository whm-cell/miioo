import { getAuthRequestSignal } from './request.js';
import { resolveAssets } from './assets.js';
import { apiGetModels, resolveEffectiveDefaultModel } from './config.js';
import { apiSubmitWorkbenchImage, waitForWorkbenchJob } from './creation.js';
import { readWorkbenchAsset, uploadWorkbenchMedia } from './WorkbenchUpload.js';
import {
  checkSmartUpscaleSize, closestImageAspectRatio, mayShowEditPrompt, outpaintGeometry, readEditMetadata,
  OUTPAINT_DEFAULT_PROMPT, OUTPAINT_SCENE, SMART_UPSCALE_OPERATION, SMART_UPSCALE_SCENE,
} from '../utils/MediaEditPolicy.js';
import { imageEditSessionCheck } from './ImageEditSession.js';
import { waitForImageEditTask } from './ImageEditTasks.js';
import { checkImageReferenceSizes, imageCapabilities, imageReferenceAllowed } from '../utils/WorkbenchParameters.js';
import { getProviderModelMessage, IMAGE_EDIT_SCENES, WORKBENCH_MASK_EDIT_UNAVAILABLE } from '../utils/ProviderModelMessages.js';

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function apiReadEditedImage(id, { signal, historyOnly = false } = {}) {
  if (historyOnly) {
    const { assets: [asset] } = await resolveAssets({ assetIds: [id], signal });
    if (!asset?.available || !asset.originalUrl) throw new Error('暂时无法读取已生成图片，请继续读取原任务');
    return { ...asset, original_url: asset.originalUrl, asset_id: id };
  }
  const asset = await readWorkbenchAsset(id, { signal });
  if (asset.status !== 'ready' || !asset.downloadUrl) throw new Error('暂时无法读取已登记图片');
  return { ...asset, original_url: asset.downloadUrl, asset_id: id };
}

export async function apiPrepareEditSource(card) {
  const id = card.creationAssetId ?? card.asset_id ?? card.assetId ?? card.backendId;
  if (typeof id !== 'string' || !id.trim() || /^(local[-_:]|blob:)/.test(id)) {
    throw Object.assign(new Error('当前图片缺少真实源资产编号，无法保存编辑归属'), { terminal: true });
  }
  const url = card.originalUrl ?? card.original_url ?? card.downloadUrl ?? card.imageUrl;
  return { id, url, width: card.width, height: card.height, modelRef: card.modelRef };
}

async function maskBlob(value, signal) {
  if (value instanceof Blob && value.type === 'image/png') return value;
  if (typeof value !== 'string' || !value.startsWith('data:image/png;base64,')) throw new Error('缺少有效的 PNG 编辑蒙版');
  return (await fetch(value, { signal })).blob();
}

const rejected = message => Object.assign(new Error(message), { terminal: true, rejected: true });
const rejectedPreflight = error => error.name === 'AbortError'
  ? Object.assign(error, { terminal: true, rejected: true })
  : rejected(error.message);

function unavailableScene(scene, fallback, sceneKey) {
  const code = scene?.reason;
  return Object.assign(rejected(getProviderModelMessage(code, fallback, sceneKey)), { code });
}

async function readImageEditCatalog(source, signal) {
  if (!UUID_V4.test(source?.id ?? '')) throw rejected('当前图片缺少真实源资产编号');
  try {
    return await apiGetModels({ category: 'image', signal });
  } catch (error) {
    if (error.name !== 'AbortError') error.message = `图片模型目录读取失败，请重试。${error.message}`;
    throw Object.assign(error, { terminal: true, rejected: true });
  }
}

async function selectImageEditModel(source, { modelRef, signal }) {
  const { items, defaults } = await readImageEditCatalog(source, signal);
  const selectedRef = modelRef ?? source.modelRef;
  const model = selectedRef
    ? items.find(item => item.modelRef === selectedRef && item.image?.runnable === true)
    : resolveEffectiveDefaultModel(items, defaults, 'image').model;
  if (!model) throw rejected(selectedRef
    ? '指定的图片模型当前不可用，请在首页 API 配置中检查该模型，或更换源图。'
    : '暂无可用的默认图片模型，请前往首页 API 配置设置默认图片模型。');
  return { modelRef: model.modelRef, spec: imageCapabilities(model), selectedRef };
}

function unsupportedCapability(selectedRef, capability) {
  return rejected(selectedRef
    ? `指定的图片模型不支持${capability}，请改用支持此编辑的模型或源图。`
    : `默认图片模型不支持${capability}，请在首页 API 配置中设置兼容的默认图片模型。`);
}

function imageEditPrompt(mode, options) {
  const prompt = mode === 'outpaint'
    ? options.prompt?.trim() || OUTPAINT_DEFAULT_PROMPT
    : {
      erase: '移除蒙版区域内的内容，并自然补全背景',
      multi_angle: options.internal_prompt,
      upscale: '提高清晰度并保留原图细节',
      inpaint: options.prompt,
    }[mode];
  if (typeof prompt !== 'string' || !prompt.trim()) throw rejected('请输入图片提示词');
  return prompt;
}

export async function resolveImageEditSelection(source, options = {}) {
  const mode = options.edit_mode ?? options.mode;
  if (mode === 'outpaint') {
    if (options.modelRef !== undefined) throw rejected('扩图由平台选模，请省略 modelRef');
    const { scenes } = await readImageEditCatalog(source, options.signal);
    const scene = scenes?.[OUTPAINT_SCENE];
    if (scene?.available !== true) {
      throw unavailableScene(scene, '当前无法使用扩图，请稍后重试', OUTPAINT_SCENE);
    }
    try {
      const geometry = outpaintGeometry(options.sourceSize ?? source, options);
      const parameters = { operation: 'outpaint', imageAssetId: source.id, prompt: imageEditPrompt(mode, options), geometry };
      return { routeMode: 'scene', sceneKey: OUTPAINT_SCENE, parameters, localMask: null };
    } catch (error) {
      throw rejectedPreflight(error);
    }
  }
  if (mode === 'upscale') {
    if (options.modelRef !== undefined) throw rejected('智能超清由平台选模，请省略 modelRef');
    const { scenes } = await readImageEditCatalog(source, options.signal);
    const scene = scenes?.[SMART_UPSCALE_SCENE];
    if (scene?.available !== true) {
      throw unavailableScene(scene, '当前无法使用智能超清，请稍后重试', SMART_UPSCALE_SCENE);
    }
    try {
      const size = options.target_resolution;
      checkSmartUpscaleSize(size, scene.supportedSizes);
      const aspect_ratio = closestImageAspectRatio(options.sourceSize ?? source);
      const parameters = { operation: SMART_UPSCALE_OPERATION, imageAssetId: source.id,
        prompt: imageEditPrompt(mode, options), size, ...(aspect_ratio && { aspect_ratio }) };
      return { routeMode: 'scene', sceneKey: SMART_UPSCALE_SCENE, parameters, localMask: null };
    } catch (error) {
      throw rejectedPreflight(error);
    }
  }
  if (mode === 'inpaint' || mode === 'erase') {
    const sceneKey = IMAGE_EDIT_SCENES[mode];
    const { scenes } = await readImageEditCatalog(source, options.signal);
    const scene = scenes?.[sceneKey];
    if (scene?.available !== true) throw unavailableScene(scene, '当前无法使用局部重绘，请稍后重试', sceneKey);
    try {
      const parameters = { operation: 'edit', imageAssetId: source.id, prompt: imageEditPrompt(mode, options) };
      const localMask = await maskBlob(options.mask, options.signal);
      return { routeMode: 'scene', sceneKey, parameters, localMask };
    } catch (error) {
      throw rejectedPreflight(error);
    }
  }
  const operation = 'edit';
  const { modelRef, spec, selectedRef } = await selectImageEditModel(source, options);
  if (!imageReferenceAllowed(spec) || !spec.operations.includes(operation)) {
    throw unsupportedCapability(selectedRef, '当前编辑操作');
  }
  try {
    const parameters = { operation, imageAssetId: source.id, prompt: imageEditPrompt(mode, options) };
    if (spec.async?.operations.includes(operation)) parameters.async = true;
    return { modelRef, parameters, localMask: null };
  } catch (error) {
    throw rejectedPreflight(error);
  }
}

async function checkImageEditAssetSizes(source, localMask, signal) {
  const asset = await readWorkbenchAsset(source.id, { signal });
  checkImageReferenceSizes([asset, localMask]);
}

export async function prepareImageEditCommand(source, options = {}, selection) {
  const signal = options.signal;
  const { parameters, localMask, ...target } = selection ?? await resolveImageEditSelection(source, options);
  try {
    await checkImageEditAssetSizes(source, localMask, signal);
    const maskAssetId = localMask
      ? (await uploadWorkbenchMedia(localMask, { filename: 'image-mask.png', contentType: 'image/png', signal })).assetId
      : undefined;
    signal?.throwIfAborted();
    return { ...target, parameters: { ...parameters, ...(maskAssetId && { maskAssetId }) } };
  } catch (error) {
    throw rejectedPreflight(error);
  }
}

export async function apiSubmitImageEdit(source, options = {}) {
  const signal = getAuthRequestSignal(options.signal);
  const business = options.business_context;
  if (options.canvas_id || options.canvasId || ['subject', 'storyboard', 'canvas'].includes(business?.kind)
    || business?.project_id || business?.shot_id || business?.session_id) {
    throw rejected('此业务的云端编辑尚未接入 Mio，无法写入对应的画布或分镜。');
  }
  const mode = options.edit_mode ?? options.mode;
  if (['inpaint', 'erase'].includes(mode)) throw rejected(WORKBENCH_MASK_EDIT_UNAVAILABLE);
  if (!['outpaint', 'upscale', 'multi_angle'].includes(mode)) throw rejected('不支持的图片编辑模式');
  let target;
  let parameters;
  if (mode === 'outpaint' || mode === 'upscale') {
    const { sceneKey, parameters: { prompt, size, aspect_ratio, geometry, imageAssetId } } = await resolveImageEditSelection(source, { ...options, signal });
    target = { sceneKey };
    parameters = mode === 'outpaint'
      ? { prompt, geometry, imageAssetIds: [imageAssetId] }
      : { prompt, size, aspect_ratio, imageAssetIds: [imageAssetId] };
  } else {
    const { modelRef, spec, selectedRef } = await selectImageEditModel(source, { ...options, signal });
    if (!imageReferenceAllowed(spec)) throw unsupportedCapability(selectedRef, '当前编辑操作');
    target = { modelRef };
    parameters = { prompt: imageEditPrompt(mode, options), imageAssetIds: [source.id] };
  }
  try {
    await checkImageEditAssetSizes(source, null, signal);
    signal.throwIfAborted();
  } catch (error) {
    throw rejectedPreflight(error);
  }
  const requestId = UUID_V4.test(options.idempotency_key ?? '') ? options.idempotency_key : crypto.randomUUID();
  try {
    return await apiSubmitWorkbenchImage({ requestId, ...target, parameters }, { signal });
  } catch (error) {
    if (error.status >= 400 && error.status < 500 && error.status !== 408) Object.assign(error, { terminal: true, rejected: true });
    throw error;
  }
}

export async function apiResolveImageEdit(accepted, mode, { checkSession = imageEditSessionCheck(), signal } = {}) {
  checkSession();
  const requestSignal = getAuthRequestSignal(signal);
  if (!accepted.jobId) {
    const legacyId = accepted.task_id ?? accepted.taskId ?? accepted.id;
    if (!legacyId) throw Object.assign(new Error('原编辑任务缺少任务编号，请核对原任务'), { terminal: true });
    const task = await waitForImageEditTask(legacyId, { signal: requestSignal, checkSession });
    checkSession();
    const id = task.results?.find(item => item.success !== false && item.asset_id)?.asset_id
      ?? task.resource_ids?.[0] ?? task.images?.[0]?.asset_id ?? task.images?.[0]?.id;
    if (!id) throw new Error('原编辑任务未返回可用资产编号，请核对原任务');
    return apiReadEditedImage(id, { signal: requestSignal });
  }
  const job = await waitForWorkbenchJob('image', accepted, { signal: requestSignal });
  checkSession();
  const result = job.outputs.find(item => item.assetId);
  if (!result) {
    const fallback = job.errorCode ?? '编辑结束，未返回图片资产';
    const sceneKey = mode === 'outpaint' ? OUTPAINT_SCENE : mode === 'upscale' ? SMART_UPSCALE_SCENE : undefined;
    const message = sceneKey ? getProviderModelMessage(job.errorCode, fallback, sceneKey) : fallback;
    throw Object.assign(new Error(message), {
      code: job.errorCode, terminal: !job.recoverable && ['failed', 'rejected', 'cancelled'].includes(job.status), job,
    });
  }
  return apiReadEditedImage(result.assetId, { signal: requestSignal, historyOnly: true });
}

export function normalizeEditedImage(image) {
  const remoteUrl = image.original_url ?? image.originalUrl;
  const creationAssetId = image.asset_id ?? image.assetId ?? image.id;
  if (!remoteUrl || !creationAssetId) throw new Error('编辑结果缺少原图或资产编号');
  return {
    ...readEditMetadata(image), width: image.width, height: image.height, metadata_json: image.metadata_json,
    remoteUrl, originalUrl: remoteUrl, creationAssetId, backendId: creationAssetId,
    model: image.model, prompt: mayShowEditPrompt(image) ? image.prompt : '',
    ratio: image.aspect_ratio, resolution: image.resolution, source: 'backend-image-edit',
  };
}
