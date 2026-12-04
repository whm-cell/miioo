import { getAuthRequestSignal } from './request.js';
import { resolveAssets } from './assets.js';
import { apiGetProviderModels, resolveEffectiveDefaultModel } from './config.js';
import { apiSubmitWorkbenchImage, waitForWorkbenchJob } from './creation.js';
import { readWorkbenchAsset, uploadWorkbenchMedia } from './WorkbenchUpload.js';
import { mayShowEditPrompt, readEditMetadata, validateExpansion } from '../utils/MediaEditPolicy.js';
import { imageEditSessionCheck } from './ImageEditSession.js';
import { waitForImageEditTask } from './ImageEditTasks.js';
import { imageCapabilities, imagePayloadParameters, checkImageReferenceSizes } from '../utils/WorkbenchParameters.js';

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

async function maskBlob(value) {
  if (value instanceof Blob && value.type === 'image/png') return value;
  if (typeof value !== 'string' || !value.startsWith('data:image/png;base64,')) throw new Error('缺少有效的 PNG 编辑蒙版');
  return (await fetch(value)).blob();
}

function geometryFrom(source, options) {
  if (options.geometry) return options.geometry;
  const expansion = validateExpansion(options.expandOptions ?? options);
  if (!(source.width > 0 && source.height > 0)) throw new Error('未读取到原图尺寸，请重新打开图片详情');
  return {
    left: Math.round(source.width * expansion.left_expansion_ratio),
    right: Math.round(source.width * expansion.right_expansion_ratio),
    top: Math.round(source.height * expansion.up_expansion_ratio),
    bottom: Math.round(source.height * expansion.down_expansion_ratio),
  };
}

const rejected = message => Object.assign(new Error(message), { terminal: true, rejected: true });

export async function resolveImageEditSelection(source, options = {}) {
  const signal = options.signal;
  const mode = options.edit_mode ?? options.mode;
  const operation = mode === 'outpaint' ? 'outpaint' : 'edit';
  const id = source?.id;
  if (!UUID_V4.test(id ?? '')) throw rejected('当前图片缺少真实源资产编号');
  let items, defaults;
  try {
    ({ items, defaults } = await apiGetProviderModels({ category: 'image', signal }));
  } catch (error) {
    if (error.name !== 'AbortError') error.message = `图片模型目录读取失败，请重试。${error.message}`;
    throw Object.assign(error, { terminal: true, rejected: true });
  }
  const selectedRef = options.modelRef ?? source.modelRef;
  const model = selectedRef
    ? items.find(item => item.modelRef === selectedRef && item.image?.runnable === true)
    : resolveEffectiveDefaultModel(items, defaults, 'image').model;
  if (!model) throw rejected(selectedRef
    ? '指定的图片模型当前不可用，请在首页 API 配置中检查该模型，或更换源图。'
    : '暂无可用的默认图片模型，请前往首页 API 配置设置默认图片模型。');
  const needsMask = ['erase', 'inpaint'].includes(mode);
  const requestedSize = mode === 'upscale' ? options.target_resolution : undefined;
  const spec = imageCapabilities(model);
  let missingCapability;
  if (!spec?.operations.includes(operation) || spec.maxReferenceImages < 1) {
    missingCapability = operation === 'outpaint' ? '扩图' : '当前编辑操作';
  } else if (needsMask && !spec.allowMaskPng) {
    missingCapability = 'PNG 蒙版';
  } else if (requestedSize !== undefined && !spec.allowedSizes?.includes(requestedSize)) {
    missingCapability = '所选尺寸';
  }
  if (missingCapability) {
    throw rejected(selectedRef
      ? `指定的图片模型不支持${missingCapability}，请改用支持此编辑的模型或源图。`
      : `默认图片模型不支持${missingCapability}，请在首页 API 配置中设置兼容的默认图片模型。`);
  }

  const raw = {
    operation, imageAssetId: id, size: requestedSize,
    prompt: {
      erase: '移除蒙版区域内的内容，并自然补全背景',
      multi_angle: options.internal_prompt,
      upscale: '提高清晰度并保留原图细节',
      inpaint: options.prompt,
      outpaint: options.prompt?.trim() || '自然延展图像并保留原有内容',
    }[mode],
  };
  try {
    if (operation === 'outpaint') raw.geometry = geometryFrom(options.sourceSize ?? source, options);
    const localMask = needsMask ? await maskBlob(options.mask) : null;
    return { modelRef: model.modelRef, parameters: imagePayloadParameters(raw, spec), localMask };
  } catch (error) {
    throw rejected(error.message);
  }
}

export async function prepareImageEditCommand(source, options = {}, selection) {
  const signal = options.signal;
  const { modelRef, parameters, localMask } = selection ?? await resolveImageEditSelection(source, options);
  try {
    const asset = await readWorkbenchAsset(source.id, { signal });
    checkImageReferenceSizes([asset, localMask]);
    const maskAssetId = localMask
      ? (await uploadWorkbenchMedia(localMask, { filename: 'image-mask.png', contentType: 'image/png', signal })).assetId
      : undefined;
    signal?.throwIfAborted();
    return { modelRef, parameters: { ...parameters, ...(maskAssetId && { maskAssetId }) } };
  } catch (error) {
    if (error.name === 'AbortError') throw Object.assign(error, { terminal: true, rejected: true });
    throw rejected(error.message);
  }
}

export async function apiSubmitImageEdit(source, options = {}) {
  const signal = getAuthRequestSignal(options.signal);
  const business = options.business_context;
  if (options.canvas_id || options.canvasId || ['subject', 'storyboard', 'canvas'].includes(business?.kind)
    || business?.project_id || business?.shot_id || business?.session_id) {
    throw rejected('此业务的云端编辑尚未接入 Mio，无法写入对应的画布或分镜。');
  }
  const command = await prepareImageEditCommand(source, { ...options, signal });
  const requestId = UUID_V4.test(options.idempotency_key ?? '') ? options.idempotency_key : crypto.randomUUID();
  try {
    return await apiSubmitWorkbenchImage({ requestId, ...command }, { signal });
  } catch (error) {
    if (error.status >= 400 && error.status < 500 && error.status !== 408) Object.assign(error, { terminal: true, rejected: true });
    throw error;
  }
}

export async function apiResolveImageEdit(accepted, _mode, { checkSession = imageEditSessionCheck(), signal } = {}) {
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
  if (!result) throw Object.assign(new Error(job.errorCode ?? '编辑结束，未返回图片资产'), {
    terminal: !job.recoverable && ['failed', 'rejected', 'cancelled'].includes(job.status), job,
  });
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
