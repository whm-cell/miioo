import { getProviderModelMessage } from '../../utils/ProviderModelMessages.js';

export const ONELINK_CARD = 'onelink';
export const DEFAULT_CONTEXT_WINDOW = 128000;
export const DEFAULT_MAX_OUTPUT_TOKENS = 8192;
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
const LOCAL_HOSTNAME = /(?:^|\.)(?:localhost|local|localdomain|internal|home\.arpa)$/;

function ipv4Scope([first, second, third]) {
  if (first === 127) return 'loopback';
  if (
    first === 0 || first === 10 || first >= 224
    || (first === 100 && second >= 64 && second <= 127)
    || (first === 169 && second === 254)
    || (first === 172 && second >= 16 && second <= 31)
    || (first === 192 && (second === 168 || (second === 0 && third === 2)))
    || (first === 198 && (second === 18 || second === 19 || (second === 51 && third === 100)))
    || (first === 203 && second === 0 && third === 113)
  ) return 'nonpublic';
  return 'public';
}

function ipv6Scope(hostname) {
  if (hostname === '[::1]') return 'loopback';
  // URL 已把嵌入的 IPv4 规范化为末尾的十六进制组。
  const embedded = /^\[(::ffff:|64:ff9b::)(?:([0-9a-f]+):)?([0-9a-f]+)\]$/.exec(hostname);
  if (embedded) {
    const [, prefix, high, low] = embedded;
    const upper = Number.parseInt(high ?? '0', 16);
    const lower = Number.parseInt(low, 16);
    const scope = ipv4Scope([upper >> 8, upper & 255, lower >> 8, lower & 255]);
    return prefix === '64:ff9b::' && scope === 'loopback' ? 'nonpublic' : scope;
  }
  return /^\[[23][0-9a-f]{3}:/.test(hostname) && !hostname.startsWith('[2001:db8:') ? 'public' : 'nonpublic';
}

function hostScope(hostname) {
  if (hostname === 'localhost') return 'loopback';
  if (hostname.startsWith('[')) return ipv6Scope(hostname);
  if (/^\d+(?:\.\d+){3}$/.test(hostname)) return ipv4Scope(hostname.split('.').map(Number));
  const domain = hostname.replace(/\.$/, '');
  const labels = domain.split('.');
  if (
    domain.length > 253 || labels.length < 2 || LOCAL_HOSTNAME.test(domain)
    || labels.some(label => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))
  ) return 'nonpublic';
  return 'public';
}

export function providerEndpoint(baseUrl, protocol, allowLoopback = false) {
  const empty = { endpoint: '', error: '' };
  if (baseUrl === '') return empty;
  const invalid = { endpoint: '', error: '请输入不含账号信息、查询参数或片段的 HTTP/HTTPS 地址' };
  if (
    typeof baseUrl !== 'string' || baseUrl.length > MAX_BASE_URL_LENGTH
    || /[\s\p{Cc}\\?#]/u.test(baseUrl)
  ) return invalid;
  // URL 会忽略空的账号信息及部分缺失的斜线，先检查原始 authority。
  const authority = /^https?:\/\/([^/]+)/i.exec(baseUrl)?.[1];
  if (!authority || authority.includes('@')) return invalid;

  let url;
  try {
    url = new URL(baseUrl);
  } catch {
    return invalid;
  }
  const basePath = url.pathname.replace(/\/+$/, '');
  if (url.origin.length + basePath.length > MAX_BASE_URL_LENGTH) return invalid;

  const scope = hostScope(url.hostname);
  if (scope === 'nonpublic') return { endpoint: '', error: '请输入可访问的公网 HTTP/HTTPS 地址' };
  if (scope === 'loopback' && !allowLoopback) {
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

export function customModelItems(models, availableItems, provider, customEnabled) {
  const availableByRef = new Map(availableItems.map(item => [item.modelRef, item]));
  return models.map(model => {
    const entry = availableByRef.get(model.modelRef);
    const reason = !customEnabled ? 'CUSTOM_PROVIDER_DISABLED'
      : !provider.enabled ? 'PROVIDER_DISABLED'
        : !provider.hasKey ? 'PROVIDER_NOT_CONFIGURED'
          : !model.enabled ? 'MODEL_DISABLED' : 'ADAPTER_PENDING';
    const availability = entry && (model.usage === 'chat' ? entry : entry[model.usage]);
    const status = {
      enabled: model.enabled,
      runnable: availability?.runnable === true,
      selectable: availability?.selectable === true,
      unavailableReason: availability ? availability.unavailableReason : reason,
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
