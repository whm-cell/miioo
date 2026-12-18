import { OUTPAINT_SCENE, SMART_UPSCALE_SCENE } from './MediaEditPolicy.js';

const UNSUPPORTED_SCENE = 'SCENE_CUSTOM_PROVIDER_UNSUPPORTED';

export const WORKBENCH_MASK_EDIT_UNAVAILABLE = '工作台暂不支持此编辑模式，请在画布或分镜中使用';

export const IMAGE_EDIT_SCENES = Object.freeze({
  inpaint: 'image.inpaint',
  erase: 'image.inpaint',
  upscale: SMART_UPSCALE_SCENE,
  outpaint: OUTPAINT_SCENE,
});

export const VIDEO_UPSCALE_SCENES = Object.freeze({
  '1080p': 'video.smart_upscale_1080p',
  '4k': 'video.smart_upscale_4k',
});

const SCENE_LABELS = new Map([
  [IMAGE_EDIT_SCENES.inpaint, '局部重绘场景'],
  [SMART_UPSCALE_SCENE, '智能超清场景'],
  [OUTPAINT_SCENE, '扩图场景'],
  [VIDEO_UPSCALE_SCENES['1080p'], '视频智能超清 1080P 场景'],
  [VIDEO_UPSCALE_SCENES['4k'], '视频智能超清 4K 场景'],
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
  ['SCENE_MODEL_CAPABILITY_MISMATCH', sceneKey => `${SCENE_LABELS.get(sceneKey) ?? '当前场景'}绑定的模型不支持该清晰度或视频超清能力，请联系管理员检查配置`],
  [UNSUPPORTED_SCENE, '当前服务商模型不支持此功能，请切换 OneLinkAI 试试'],
  ['IMAGE_OPERATION_UNSUPPORTED', sceneKey => {
    if (sceneKey === SMART_UPSCALE_SCENE) return '智能超清场景不支持当前图片比例和画质组合';
    if (sceneKey === OUTPAINT_SCENE) return '扩图场景不支持当前图片参数';
  }],
  ['BODY_INVALID', '请求内容无效，请检查输入后重试'],
  ['MEDIA_INPUT_INVALID', '媒体素材或处理参数无效，请检查后重试'],
  ['CANVAS_TEXT_BUDGET_EXCEEDED', '文本超过当前模型可用的上下文长度，请精简输入或上游内容'],
  ['CANVAS_EXECUTION_SNAPSHOT_TOO_LARGE', '上游内容过大，请精简后重试'],
  ['ASSET_INPUT_INVALID', '参考素材不可用或格式不受当前模型支持，请更换素材或切换模型'],
  ['IMAGE_INPUT_INVALID', sceneKey => sceneKey === OUTPAINT_SCENE ? '图片或扩图范围无效，请检查原图和画布范围' : '图片参数无效，请检查输入后重试'],
  ['IMAGE_SUBMISSION_UNKNOWN', '图片提交结果暂未确认，请稍后查看任务状态'],
  ['IMAGE_ADMISSION_UNKNOWN', '图片任务受理结果待确认，请查询原任务，勿重复发送'],
  ['IMAGE_REJECTED', '图片请求被服务商拒绝，请检查模型和参数'],
  ['IMAGE_AUTH', '图片服务认证失败，请检查服务商 API Key'],
  ['IMAGE_LIMITED', '图片服务请求受限，请稍后重试'],
  ['IMAGE_MODEL_NOT_FOUND', '图片模型不存在或不可用，请检查模型 ID'],
  ['IMAGE_EXECUTION_FAILED', '图片生成失败，请稍后重试'],
  ['IMAGE_QUERY_UNKNOWN', '暂时无法确认图片生成结果，请稍后查看任务状态'],
  ['IMAGE_QUERY_FAILED', '图片生成失败，请稍后重试'],
  ['IMAGE_QUERY_LIMIT', '图片生成等待超时，请稍后查看任务状态'],
  ['IMAGE_CREDENTIAL_UNAVAILABLE', '图片服务凭据暂不可用，请检查服务商配置'],
  ['IMAGE_DOWNLOAD_FAILED', '图片结果下载失败，请查看原任务的恢复状态'],
  ['IMAGE_STORAGE_UNAVAILABLE', '图片结果暂时无法保存，请查看原任务的恢复状态'],
  ['IMAGE_OUTPUT_INVALID', '图片服务返回的结果无效'],
  ['IMAGE_REFERENCE_LIMIT', '参考图片大小超出限制，请缩小后重试'],
  ['IMAGE_UNAVAILABLE', '图片服务暂不可用，请稍后重试'],
  ['IMAGE_NO_OUTPUTS', '图片服务未返回可用图片，请调整参数后重试'],
  ['COMPUTE_QUOTA_EXCEEDED', '当前并发任务已达上限，请等待已有任务完成'],
  ['VIDEO_INPUT_INVALID', '视频参数或参考素材无效，请核对当前模式的要求'],
  ['VIDEO_INPUT_CHANGED', '视频参考素材已变化，请重新选择'],
  ['VIDEO_UPSCALE_SOURCE_INVALID', '无法读取原视频的画面、尺寸或时长，请更换视频'],
  ['VIDEO_UPSCALE_DURATION_UNSUPPORTED', '原视频时长不符合所选超清档位的要求'],
  ['VIDEO_UPSCALE_ALREADY_AT_TARGET', '原视频已达到目标清晰度，请选择更高档位'],
  ['VIDEO_UPSCALE_OUTPUT_INVALID', '超清结果的画面时长或音轨异常，未保存成片'],
  ['VIDEO_UPSCALE_POSTPROCESS_FAILED', '超清视频的原声或时长处理失败，未保存成片'],
  ['VIDEO_MODE_UNSUPPORTED', '所选模型不支持当前视频模式，请更换模式或模型'],
  ['VIDEO_MATERIAL_MODE_UNSUPPORTED', '当前视频模式不支持选中的认证素材，请更换模式或素材'],
  ['VIDEO_CAPABILITIES_STALE', '视频模型能力已更新，请核对当前参数后重新发送'],
  ['VIDEO_QUOTA_EXCEEDED', '视频并发任务已达上限，请等待已有任务完成'],
  ['VIDEO_SUBMISSION_UNKNOWN', '视频提交结果待确认，请查询原任务，勿重复发送'],
  ['VIDEO_ADMISSION_UNKNOWN', '视频任务受理结果待确认，请查询原任务，勿重复发送'],
  ['VIDEO_QUERY_IDENTITY_INVALID', '视频查询回执与原任务不符，请查询原任务，勿重复生成'],
  ['VIDEO_QUERY_LIMIT', '视频查询已超时，请查看原任务状态，勿重复生成'],
  ['VIDEO_CREDENTIAL_UNAVAILABLE', '视频服务凭据暂不可用，请检查服务商配置'],
  ['VIDEO_AUTH', '视频服务认证失败，请检查服务商 API Key'],
  ['VIDEO_LIMITED', '视频服务请求受限，请稍后重试'],
  ['VIDEO_REJECTED', '视频请求被服务商拒绝，请检查模型和参数'],
  ['VIDEO_UPSTREAM_FAILED', '视频生成失败，请检查模型和参数'],
  ['VIDEO_MATERIALIZATION_FAILED', '视频结果保存失败，请查看原任务的恢复状态，勿重复生成'],
  ['VIDEO_MATERIALIZATION_LIMIT', '部分视频结果已达保存次数上限，请查看原任务的恢复状态，勿重复生成'],
  ['VIDEO_UNAVAILABLE', '视频服务暂不可用，请稍后重试'],
  ['RESULT_CONFLICT', '原任务当前无法恢复，请查询原任务状态'],
  ['MODEL_HIDDEN', '模型已下架或不可见'],
  ['MODEL_NOT_FOUND', '模型不存在'],
  ['MODEL_ROUTE_DISABLED', '模型路由已停用'],
  ['VOICE_UPSTREAM_REJECTED', '音色请求被服务商拒绝，请核对配置'],
  ['VOICE_UPSTREAM_UNAVAILABLE', '暂时无法读取音色，请稍后重试'],
  ['VOICE_NOT_FOUND', '音色不存在或与所选配音模型不匹配，请重新选择音色'],
  ['SHOT_VOICE_REQUIRED', '请先为镜头中的角色或旁白选择音色'],
  ['SHOT_VIDEO_EDIT_DURATION_UNSUPPORTED', '当前视频时长不支持此编辑操作，请更换视频或调整时长'],
  ['SHOT_VIDEO_EDIT_MEDIA_FAILED', '视频预处理失败，请检查原视频后重试'],
  ['SHOT_VIDEO_EDIT_OUTPUT_INVALID', '视频处理结果无效，请更换原视频后重试'],
  ['SHOT_VOICE_MODEL_MISMATCH', '镜头音色与所选配音模型不匹配，请更换音色或模型'],
  ['SHOT_VIDEO_VOICE_SAMPLE_REQUIRED', '当前镜头缺少可用的音色样本，请先生成配音或更换音色'],
  ['AUDIO_CONCURRENCY_LIMIT', '配音并发任务已达上限，请等待已有任务完成'],
  ['AUDIO_SUBMIT_UNKNOWN', '配音提交结果待确认，请查询原任务，勿重复发送'],
  ['AUDIO_ADMISSION_UNKNOWN', '配音任务受理结果待确认，请查询原任务，勿重复发送'],
  ['AUDIO_INPUT_INVALID', '配音输入无效，请检查文案、音色和参数'],
  ['AUDIO_TEXT_INVALID', '配音文案无效，请检查内容和长度'],
  ['AUDIO_FORMAT_INVALID', '当前配音模型不支持所选输出格式，请更换格式'],
  ['AUDIO_TEXT_MARKER_INVALID', '配音文案中的标记无效，请检查后重试'],
  ['AUDIO_SAMPLE_INVALID', '录音样本无效，请检查文件大小和内容'],
  ['AUDIO_SAMPLE_DURATION_INVALID', '录音样本时长不符合当前模型要求，请更换样本'],
  ['AUDIO_SAMPLE_FORMAT_INVALID', '当前复刻模型不支持该录音样本格式，请切换模型'],
  ['AUDIO_PARAMETERS_INVALID', '配音参数无效，请核对所选模型的参数范围'],
  ['AUDIO_UPSTREAM_REJECTED', '配音请求被服务商拒绝，请检查模型、音色和参数'],
  ['AUDIO_STORAGE_UNAVAILABLE', '音频结果暂时无法保存，请查看原任务的恢复状态'],
  ['AUDIO_PROCESSING_UNAVAILABLE', '音频处理暂时受阻，请查看原任务状态'],
  ['AUDIO_UNAVAILABLE', '配音服务暂不可用，请稍后重试'],
  ['MODEL_USAGE_UNSUPPORTED', '模型不支持当前用途'],
  ['MODEL_USAGE_REQUIRED', '请选择模型用途'],
  ['MODEL_DISABLED', '此模型在当前用途已停用'],
  ['MODEL_MUST_BE_DISABLED', '请先停用该模型后再删除'],
  ['MODEL_USER_HIDDEN', '系统默认模型已隐藏，请从下方选择默认模型，或换 Key 重新测试恢复'],
  ['MODEL_CATALOG_NOT_DISCOVERED', '请先点击『测试连接 / 发现模型』以发现配音模型'],
  ['MODEL_REMOVED', '模型已从当前账号的发现目录移除'],
  ['MODEL_CONTEXT_WINDOW_REQUIRED', '对话模型缺少上下文窗口配置'],
  ['MODEL_QUOTA_EXCEEDED', '当前服务商余额或额度不足，请充值或更换模型'],
  ['MODEL_AUTH_FAILED', '当前服务商 API Key 鉴权失败，请检查配置'],
  ['MODEL_RATE_LIMITED', '当前服务商请求过于频繁，请稍后重试'],
  ['MODEL_CONTEXT_OVERFLOW', '对话内容超出当前模型上下文长度上限'],
  ['MODEL_CONTEXT_BUDGET_INSUFFICIENT', '模型输入容量不足，请精简内容或切换模型'],
  ['MODEL_OUTPUT_INVALID', '模型返回的内容不符合要求，请调整输入或切换模型后重试'],
  ['MODEL_OUTPUT_TRUNCATED', '模型输出被截断，请精简输入或更换模型'],
  ['SUBJECT_IMAGE_FAILED', '主体图片生成失败，请检查模型和参考图'],
  ['SUBJECT_OUTPUT_TOO_LARGE', '提取的主体过多，请减少所选分集后重试'],
  ['STRUCTURE_OUTPUT_TOO_LARGE', '剧本编排结果过长，请精简内容后重试'],
  ['STORYBOARD_WORKBOOK_ROW_CONFLICT', '当前分镜与原表行不一致，请核对镜号和镜头内容'],
  ['STORYBOARD_WORKBOOK_REQUIRED', '当前分镜未关联原表，请刷新后检查'],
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

export function getProviderModelMessage(code, fallback, sceneKey) {
  // 漫剧受理拒绝会指出具体镜号和说话人。
  if ((code === 'SHOT_VOICE_MODEL_MISMATCH' || code === 'SHOT_VIDEO_VOICE_SAMPLE_REQUIRED') && fallback && fallback !== code) return fallback;
  const message = PROVIDER_MESSAGES.get(code);
  if (!message && typeof code === 'string' && code.startsWith('VIDEO_QUERY_')) {
    return '暂时无法确认视频生成结果，请查询原任务，勿重复生成';
  }
  if (typeof message !== 'function') return message ?? fallback;
  return message(sceneKey) ?? fallback;
}

export function resolvePublicErrorMessage({ code, message, sceneKey, overrides, fallback = '操作失败，请稍后重试' } = {}) {
  const raw = typeof message === 'string' ? message.trim() : '';
  if (raw && raw !== code) return raw;
  if (code) return overrides?.[code] ?? getProviderModelMessage(code, undefined, sceneKey) ?? fallback;
  return fallback;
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
  if (!error.message || error.message === error.code) {
    const message = getProviderModelMessage(error.code, undefined, SMART_UPSCALE_SCENE);
    if (message) error.message = message;
  }
  return error;
}
