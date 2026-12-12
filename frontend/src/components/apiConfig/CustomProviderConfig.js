import { getProviderModelMessage } from '../../utils/ProviderModelMessages.js';

export const ONELINK_CARD = 'onelink';
export const DEFAULT_CONTEXT_WINDOW = 128000;
export const DEFAULT_MAX_OUTPUT_TOKENS = 8192;
export const OUTPAINT_ONLY_MESSAGE = '仅用于扩图，不能设为普通图片默认模型';
export const MODEL_CATEGORIES = [
  ['chat', '对话模型'],
  ['image', '图片模型'],
  ['video', '视频模型'],
  ['voice', '配音模型'],
  ['music', '音乐模型'],
];

const protocolPaths = new Map([
  ['openai-chat', '/chat/completions'],
  ['anthropic-messages', '/messages'],
  ['openai-responses', '/responses'],
]);
const MAX_BASE_URL_LENGTH = 2048;

function isLoopbackHostname(hostname) {
  return hostname === 'localhost' || hostname === '[::1]' || /^127(?:\.\d+){3}$/.test(hostname);
}

export function providerEndpoint(baseUrl, protocol, allowLoopback = false) {
  const input = baseUrl.trim();
  const empty = { endpoint: '', error: '' };
  if (!input) return empty;
  const invalid = { endpoint: '', error: '请输入不含账号信息、查询参数或片段的 HTTP/HTTPS 地址' };
  if (input.length > MAX_BASE_URL_LENGTH || /[\s\p{Cc}\\?#]/u.test(input)) return invalid;
  // URL 会忽略空的账号信息及部分缺失的斜线，先检查原始 authority。
  const authority = /^https?:\/\/([^/]+)/i.exec(input)?.[1];
  if (!authority || authority.includes('@')) return invalid;

  let url;
  try {
    url = new URL(input);
  } catch {
    return invalid;
  }
  const basePath = url.pathname.replace(/\/+$/, '');
  if (url.origin.length + basePath.length > MAX_BASE_URL_LENGTH) return invalid;

  if (isLoopbackHostname(url.hostname) && !allowLoopback) {
    const message = getProviderModelMessage('CUSTOM_PROVIDER_LOOPBACK_DISABLED');
    return { endpoint: '', error: message + '，请输入公网 HTTP/HTTPS 地址' };
  }
  const path = protocolPaths.get(protocol);
  if (!path) return empty;
  url.pathname = basePath + path;
  return { endpoint: url.href, error: '' };
}

export function selectedProviderId(aggregate, selectedId) {
  if (selectedId === ONELINK_CARD || aggregate?.customProviders.some(card => card.id === selectedId)) return selectedId;
  return aggregate?.onelink ? ONELINK_CARD : aggregate?.customProviders[0]?.id ?? ONELINK_CARD;
}

export function customModelItems(models, availableItems, provider, customEnabled, allowLoopback = false) {
  const availableByRef = new Map(availableItems.map(item => [item.modelRef, item]));
  const loopbackDisabled = !allowLoopback && isLoopbackHostname(new URL(provider.baseUrl).hostname);
  return models.map(model => {
    const entry = availableByRef.get(model.modelRef);
    const reason = !customEnabled ? 'CUSTOM_PROVIDER_DISABLED'
      : !provider.enabled ? 'PROVIDER_DISABLED'
        : !provider.hasKey ? 'PROVIDER_NOT_CONFIGURED'
          : !model.enabled ? 'MODEL_DISABLED'
            : loopbackDisabled ? 'CUSTOM_PROVIDER_LOOPBACK_DISABLED' : 'ADAPTER_PENDING';
    const availability = entry && (model.usage === 'chat' ? entry : entry[model.usage]);
    const status = {
      enabled: model.enabled,
      runnable: !loopbackDisabled && availability?.runnable === true,
      selectable: !loopbackDisabled && availability?.selectable === true,
      unavailableReason: availability && !loopbackDisabled ? availability.unavailableReason : reason,
    };
    return {
      ...model,
      ...status,
      providerKind: 'custom',
      modelId: model.rawModelId,
      name: model.displayName,
      category: model.usage,
      description: null,
      adaptation: entry?.adaptation ?? { metadata: model.capabilityMetadata },
      [model.usage]: status,
      preferences: [{ usage: model.usage, enabled: model.enabled, isDefault: model.isDefault }],
    };
  });
}

export function mergeConfiguredCard(aggregate, id, card, modelCountChange = 0) {
  if (id === ONELINK_CARD) {
    return { ...aggregate, onelink: card === null ? null : { ...aggregate.onelink, ...card } };
  }
  const previous = aggregate.customProviders.find(item => item.id === id);
  const customProviders = aggregate.customProviders.filter(item => item.id !== id);
  if (card !== null) {
    customProviders.push({
      ...previous,
      ...card,
      modelCount: card.modelCount ?? (previous?.modelCount ?? 0) + modelCountChange,
    });
    customProviders.sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  }
  return { ...aggregate, customProviders };
}


const customMessages = {
  CUSTOM_PROVIDER_DISABLED: '自定义服务商入口已关闭',
  PROVIDER_CREDENTIAL_REQUIRED: '服务地址的协议、主机或端口已变更，请重新输入 API Key',
  PROVIDER_DISABLED: '此服务商已停用',
  PROVIDER_NOT_CONFIGURED: '此服务商尚未配置或已删除',
  PROVIDER_LIMIT_REACHED: '已达到 20 张自定义服务商卡片的上限',
  PROVIDER_MODEL_ALREADY_EXISTS: '此服务商已保存当前用途下相同 ID 的模型',
  PROVIDER_TEST_AUTH_FAILED: '连接测试未通过身份验证，请核对 API Key 和认证方式',
  PROVIDER_TEST_TIMEOUT: '连接测试超时',
  PROVIDER_TEST_UPSTREAM_ERROR: '服务商暂时无法响应，请核对 Base URL',
};

export function getCustomProviderMessage(code, fallback) {
  return customMessages[code] ?? getProviderModelMessage(code, fallback);
}
