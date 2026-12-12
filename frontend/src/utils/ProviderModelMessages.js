import { OUTPAINT_SCENE, SMART_UPSCALE_SCENE } from './MediaEditPolicy.js';

const UNSUPPORTED_SCENE = 'SCENE_CUSTOM_PROVIDER_UNSUPPORTED';

export const WORKBENCH_MASK_EDIT_UNAVAILABLE = '工作台暂不支持此编辑模式，请在画布或分镜中使用';

export const IMAGE_EDIT_SCENES = Object.freeze({
  inpaint: 'image.inpaint',
  erase: 'image.inpaint',
  upscale: SMART_UPSCALE_SCENE,
  outpaint: OUTPAINT_SCENE,
});

const SCENE_LABELS = new Map([
  [IMAGE_EDIT_SCENES.inpaint, '局部重绘场景'],
  [SMART_UPSCALE_SCENE, '智能超清场景'],
  [OUTPAINT_SCENE, '扩图场景'],
]);

const PROVIDER_MESSAGES = new Map([
  ['PROVIDER_NOT_CONFIGURED', '请先配置 OneLinkAI API Key'],
  ['PROVIDER_DISABLED', 'OneLinkAI 服务已停用'],
  ['PROVIDER_AUTH_REJECTED', 'OneLinkAI API Key 验证失败，请检查或更换'],
  ['PROVIDER_KEY_INVALID', 'API Key 格式无效'],
  ['PROVIDER_UNAVAILABLE', '暂时无法读取或更新 OneLinkAI 配置，请稍后重试'],
  ['PROVIDER_CREDENTIAL_CHANGED', 'API Key 已更新，请重新测试连接'],
  ['PROVIDER_REFRESH_SUPERSEDED', '已开始新的连接测试，请查看最新结果'],
  ['PROVIDER_CREDENTIAL_UNAVAILABLE', 'API Key 暂不可用，请重新保存'],
  ['CUSTOM_PROVIDER_DISABLED', '自定义服务商入口已关闭'],
  ['CUSTOM_PROVIDER_LOOPBACK_DISABLED', '当前未开启本地回环地址支持'],
  ['PROVIDER_BASE_URL_INVALID', 'Base URL 须为合法的公网 HTTP/HTTPS 地址（未开启本地地址时不支持 127.0.0.1）'],
  ['SCENE_NOT_ENABLED', sceneKey => `${SCENE_LABELS.get(sceneKey) ?? '当前场景'}尚未启用`],
  ['SCENE_MODEL_UNAVAILABLE', sceneKey => `${SCENE_LABELS.get(sceneKey) ?? '当前场景'}暂无可用模型`],
  [UNSUPPORTED_SCENE, '当前服务商模型不支持此功能，请切换 OneLinkAI 试试'],
  ['IMAGE_OPERATION_UNSUPPORTED', sceneKey => {
    if (sceneKey === SMART_UPSCALE_SCENE) return '智能超清场景不支持当前图片比例和画质组合';
    if (sceneKey === OUTPAINT_SCENE) return '扩图场景不支持当前图片参数';
  }],
  ['IMAGE_INPUT_INVALID', sceneKey => sceneKey === OUTPAINT_SCENE ? '图片或扩图范围无效，请检查原图和画布范围' : '图片参数无效，请检查输入后重试'],
  ['IMAGE_SUBMISSION_UNKNOWN', '图片提交结果暂未确认，请稍后查看任务状态'],
  ['IMAGE_REJECTED', '图片请求被服务商拒绝，请检查模型和参数'],
  ['IMAGE_AUTH', '图片服务认证失败，请检查服务商 API Key'],
  ['IMAGE_LIMITED', '图片服务请求受限，请稍后重试'],
  ['IMAGE_MODEL_NOT_FOUND', '图片模型不存在或不可用，请检查模型 ID'],
  ['IMAGE_EXECUTION_FAILED', '图片生成失败，请稍后重试'],
  ['IMAGE_QUERY_UNKNOWN', '暂时无法确认图片生成结果，请稍后查看任务状态'],
  ['IMAGE_QUERY_FAILED', '图片生成失败，请稍后重试'],
  ['IMAGE_QUERY_LIMIT', '图片生成等待超时，请稍后查看任务状态'],
  ['IMAGE_CREDENTIAL_UNAVAILABLE', '图片服务凭据暂不可用，请检查服务商配置'],
  ['IMAGE_DOWNLOAD_FAILED', '图片生成结果下载失败，请稍后重试'],
  ['IMAGE_STORAGE_UNAVAILABLE', '图片结果暂时无法保存，请稍后重试'],
  ['IMAGE_OUTPUT_INVALID', '图片服务返回的结果无效'],
  ['IMAGE_REFERENCE_LIMIT', '参考图片大小超出限制，请缩小后重试'],
  ['IMAGE_UNAVAILABLE', '图片服务暂不可用，请稍后重试'],
  ['IMAGE_NO_OUTPUTS', '图片服务未返回可用图片，请调整参数后重试'],
  ['MODEL_HIDDEN', '模型已下架或不可见'],
  ['MODEL_NOT_FOUND', '模型不存在'],
  ['MODEL_ROUTE_DISABLED', '模型路由已停用'],
  ['VOICE_UPSTREAM_REJECTED', '音色请求被服务商拒绝，请核对配置'],
  ['VOICE_UPSTREAM_UNAVAILABLE', '暂时无法读取音色，请稍后重试'],
  ['MODEL_USAGE_UNSUPPORTED', '模型不支持当前用途'],
  ['MODEL_USAGE_REQUIRED', '请选择模型用途'],
  ['MODEL_DISABLED', '此模型在当前用途已停用'],
  ['MODEL_CATALOG_NOT_DISCOVERED', '请先点击『测试连接 / 发现模型』以发现配音模型'],
  ['MODEL_REMOVED', '模型已从当前账号的发现目录移除'],
  ['MODEL_CONTEXT_WINDOW_REQUIRED', '对话模型缺少上下文窗口配置'],
  ['MODEL_QUOTA_EXCEEDED', '当前服务商余额或额度不足，请充值或更换模型'],
  ['MODEL_AUTH_FAILED', '当前服务商 API Key 鉴权失败，请检查配置'],
  ['MODEL_RATE_LIMITED', '当前服务商请求过于频繁，请稍后重试'],
  ['MODEL_CONTEXT_OVERFLOW', '对话内容超出当前模型上下文长度上限'],
  ['MODEL_TIMEOUT', '当前模型响应超时，请稍后重试'],
  ['MODEL_UPSTREAM_ERROR', '当前服务商暂时无法完成回复，请稍后重试'],
  ['TURN_STEP_BUDGET_EXCEEDED', '本轮推理步数已达上限，请简化问题后重试'],
  ['ADAPTER_PENDING', '等待模型路由适配'],
  ['LEGACY_MODEL_REF_INVALID', '模型引用已失效'],
  ['UPSTREAM_AUTH_REJECTED', 'OneLinkAI 拒绝了此 API Key'],
  ['UPSTREAM_RATE_LIMITED', 'OneLinkAI 请求过于频繁，请稍后重试'],
  ['UPSTREAM_UNAVAILABLE', 'OneLinkAI 服务暂不可用'],
  ['UPSTREAM_TIMEOUT', '连接 OneLinkAI 超时'],
  ['UPSTREAM_CANCELLED', '连接测试已取消'],
  ['UPSTREAM_RESPONSE_INVALID', 'OneLinkAI 返回的目录格式无效'],
  ['UPSTREAM_RESPONSE_TOO_LARGE', 'OneLinkAI 返回的目录过大'],
  ['UPSTREAM_RESPONSE_OR_TRANSPORT_ERROR', '无法读取 OneLinkAI 返回的目录'],
]);

export function getProviderModelMessage(code, fallback, sceneKey = IMAGE_EDIT_SCENES.inpaint) {
  const message = PROVIDER_MESSAGES.get(code);
  if (typeof message !== 'function') return message ?? fallback;
  return message(sceneKey) ?? fallback;
}

export function isUnsupportedScene(code) {
  return code === UNSUPPORTED_SCENE;
}

export function sceneSourceLabel(scene) {
  const source = scene?.available === true ? scene.resolvedSource : null;
  if (!source?.providerName) return '';
  return source.providerKind === 'custom' && source.modelName
    ? `${source.providerName} · ${source.modelName}` : source.providerName;
}

export function withSmartUpscaleErrorMessage(error) {
  const message = getProviderModelMessage(error.code, undefined, SMART_UPSCALE_SCENE);
  if (message) error.message = message;
  return error;
}
