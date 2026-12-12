import { validateExpansion } from './MediaEditPolicy.js';

const INVALID_ID = /^(local[-_:]|blob:)/;

export function validateSourceAsset(asset) {
  const id = asset?.creationAssetId || asset?.asset_id || asset?.assetId || asset?.backendId || asset?.source_asset_id;
  if (typeof id !== 'string' || !id.trim() || INVALID_ID.test(id)) {
    if (import.meta.env?.DEV) {
      const fields = ['id', 'creationAssetId', 'asset_id', 'assetId', 'backendId', 'source_asset_id', 'subject_id', 'primary_asset_id'];
      const identifiers = Object.fromEntries(fields.map((key) => {
        const value = asset?.[key];
        const safeValue = typeof value === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value) ? value : null;
        return [key, { type: typeof value, value: safeValue }];
      }));
      console.error('[图片编辑编号诊断]', JSON.stringify({
        identifiers,
        localEdit: asset?.localEdit === true,
        selectedField: fields.slice(1, 6).find((key) => Boolean(asset?.[key])) || null,
      }));
    }
    throw new Error('当前素材缺少真实源资产编号');
  }
  return id;
}

export function createIdempotencyKey() {
  return crypto.randomUUID();
}

export function buildImageEditRequest(asset, options = {}) {
  const input = { ...options, ...options.expandOptions };
  const source_asset_id = validateSourceAsset(asset);
  const edit_mode = input.edit_mode || input.mode;
  if (!['multi_angle', 'inpaint', 'erase', 'upscale', 'outpaint', 'crop', 'flip'].includes(edit_mode)) throw new Error('不支持的图片编辑模式');
  const request = { edit_type: 'image_edit', edit_mode, source_asset_id,
    business_context: input.business_context || asset.business_context || asset.metadata_json?.business_context || undefined,
    idempotency_key: input.idempotency_key || createIdempotencyKey(), model: input.model ?? null,
    model_requirement: input.model_requirement, model_status: input.model_status || 'awaiting-backend-contract' };
  const fields = ['prompt', 'mask', 'image', 'file', 'target_resolution', 'left_expansion_ratio', 'right_expansion_ratio', 'up_expansion_ratio', 'down_expansion_ratio', 'canvas_id'];
  fields.forEach((key) => { if (input[key] !== undefined && (edit_mode === 'inpaint' || edit_mode === 'outpaint' || key !== 'prompt')) request[key] = input[key]; });
  if ((edit_mode === 'upscale' || edit_mode === 'outpaint') && input.sourceSize !== undefined) request.sourceSize = input.sourceSize;
  if (edit_mode === 'outpaint') validateExpansion(request);
  if (!['inpaint', 'outpaint'].includes(edit_mode)) delete request.prompt;
  request.image = asset.originalUrl || asset.original_url || asset.download_url || asset.downloadUrl || asset.imageUrl;
  if (edit_mode === 'multi_angle') {
    request.internal_prompt = input.internal_prompt;
    request.multi_angle_options = input.multi_angle_options;
  }
  if (edit_mode === 'inpaint' && !request.prompt?.trim()) throw new Error('请输入重绘提示词');
  if (['inpaint', 'erase'].includes(edit_mode) && !request.mask) throw new Error('缺少编辑蒙版');
  return request;
}
