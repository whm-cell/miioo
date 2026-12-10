export const EDIT_MODE_LABELS = Object.freeze({
  multi_angle: '多机位', inpaint: '局部重绘', erase: '消除笔', upscale: '智能超清',
  outpaint: '扩图', crop: '裁剪', flip: '翻转', subtitle_remove: '去字幕',
  frame_extract: '选帧', trim: '剪辑',
});

export const SMART_UPSCALE_OPERATION = 'smart_upscale';
export const SMART_UPSCALE_SCENE = `image.${SMART_UPSCALE_OPERATION}`;
export const SMART_UPSCALE_SIZES = Object.freeze(['2K', '3K', '4K']);
export const OUTPAINT_SCENE = 'image.outpaint';
export const OUTPAINT_DEFAULT_PROMPT = '自然延展图像并保留原有内容';

const OUTPAINT_EDGES = ['left', 'top', 'right', 'bottom'];
const EXPAND_CANVAS_REQUIRED = '请先扩大画布';

const IMAGE_ASPECT_RATIOS = ['1:1', '4:3', '3:4', '16:9', '9:16', '3:2', '2:3', '21:9'].map(label => {
  const [width, height] = label.split(':').map(Number);
  return { label, logRatio: Math.log(width / height) };
});

export function closestImageAspectRatio(sourceSize) {
  const { width, height } = sourceSize ?? {};
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return undefined;
  const logRatio = Math.log(width) - Math.log(height);
  return IMAGE_ASPECT_RATIOS.reduce((closest, candidate) =>
    Math.abs(candidate.logRatio - logRatio) < Math.abs(closest.logRatio - logRatio) ? candidate : closest).label;
}

export function checkSmartUpscaleSize(size, supportedSizes = SMART_UPSCALE_SIZES) {
  if (!SMART_UPSCALE_SIZES.includes(size)) throw new Error('请选择 2K、3K 或 4K 超清画质');
  if (!supportedSizes.includes(size)) throw new Error(`智能超清场景不支持 ${size} 画质，请选择其他档位`);
}

export function validateExpansion(options) {
  const values = ['up', 'down', 'left', 'right'].map((side) => options?.[`${side}_expansion_ratio`]);
  if (values.some((value) => typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 2)) {
    throw new Error('每个方向的扩展比例必须在0到2之间');
  }
  const [up, down, left, right] = values;
  if (!values.some((value) => value > 0)) throw new Error(EXPAND_CANVAS_REQUIRED);
  if ((1 + left + right) * (1 + up + down) > 3 + Number.EPSILON * 8) {
    throw new Error('扩展后的面积不能超过原图3倍');
  }
  return options;
}

export function outpaintGeometry(sourceSize, options = {}) {
  const { width, height } = sourceSize ?? {};
  const hasDimensions = [width, height].every(value => Number.isSafeInteger(value) && value > 0);
  let { geometry } = options;
  if (geometry === undefined) {
    if (!hasDimensions) throw new Error('未读取到原图尺寸，请重新打开图片详情');
    const expansion = validateExpansion(options.expandOptions ?? options);
    geometry = {
      left: Math.floor(width * expansion.left_expansion_ratio),
      top: Math.floor(height * expansion.up_expansion_ratio),
      right: Math.floor(width * expansion.right_expansion_ratio),
      bottom: Math.floor(height * expansion.down_expansion_ratio),
    };
  }
  if (!geometry || Object.keys(geometry).length !== OUTPAINT_EDGES.length || OUTPAINT_EDGES.some(edge =>
    !Object.hasOwn(geometry, edge) || !Number.isSafeInteger(geometry[edge]) || geometry[edge] < 0)) {
    throw new Error('请填写有效的扩图像素');
  }
  if (!OUTPAINT_EDGES.some(edge => geometry[edge] > 0)) throw new Error(EXPAND_CANVAS_REQUIRED);
  if (options.geometry !== undefined && hasDimensions) {
    validateExpansion({
      left_expansion_ratio: geometry.left / width, right_expansion_ratio: geometry.right / width,
      up_expansion_ratio: geometry.top / height, down_expansion_ratio: geometry.bottom / height,
    });
  }
  return geometry;
}

export function readEditMetadata(asset = {}) {
  let metadata = asset.metadata_json || asset.metadata || {};
  if (typeof metadata === 'string') {
    try { metadata = JSON.parse(metadata); } catch { metadata = {}; }
  }
  const mode = asset.edit_mode || asset.editMode || metadata?.edit_mode || metadata?.editMode;
  const type = asset.edit_type || asset.editType || metadata?.edit_type || metadata?.editType;
  return { edit_mode: mode, edit_type: type, source_asset_id: asset.source_asset_id || asset.parent_asset_id || metadata?.source_asset_id || metadata?.parent_asset_id };
}

export function mayShowEditPrompt(asset) {
  if (asset?.show_prompt === false || asset?.showPrompt === false) return false;
  const { edit_type: type, edit_mode: mode } = readEditMetadata(asset);
  if (!type && !mode) return true;
  return mode === 'inpaint' || mode === 'outpaint';
}
