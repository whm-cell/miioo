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

const protocolPaths = {
  'openai-chat': '/chat/completions',
  'anthropic-messages': '/messages',
  'openai-responses': '/responses',
};

export function providerEndpoint(baseUrl, protocol) {
  try {
    const url = new URL(baseUrl.trim());
    const path = protocolPaths[protocol];
    if (!path || url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) return '';
    url.pathname = url.pathname.replace(/\/+$/, '') + path;
    return url.href;
  } catch {
    return '';
  }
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


const MIN_SORT_ORDER = -2147483648;

export function pinProviderChanges(cards, id) {
  const target = cards.find(card => card.id === id);
  if (!target || target === cards[0]) return [];
  const sortOrder = Math.max(MIN_SORT_ORDER, cards[0].sortOrder - 1);
  const adjustments = [];
  let available = sortOrder + 1;
  for (const card of cards) {
    if (card.id === id) continue;
    if (card.sortOrder >= available) break;
    adjustments.push({ card, sortOrder: available });
    available += 1;
  }
  return [...adjustments.reverse(), { card: target, sortOrder }];
}

const customMessages = {
  CUSTOM_PROVIDER_DISABLED: '自定义服务商入口已关闭',
  PROVIDER_DISABLED: '此服务商已停用',
  PROVIDER_NOT_CONFIGURED: '此服务商尚未配置或已删除',
  PROVIDER_LIMIT_REACHED: '已达到 20 张自定义服务商卡片的上限',
  PROVIDER_BASE_URL_INVALID: 'Base URL 须为可访问的公网 HTTPS 地址',
  PROVIDER_MODEL_ALREADY_EXISTS: '此服务商已保存当前用途下相同 ID 的模型',
  PROVIDER_TEST_AUTH_FAILED: '连接测试未通过身份验证，请核对 API Key 和认证方式',
  PROVIDER_TEST_TIMEOUT: '连接测试超时',
  PROVIDER_TEST_UPSTREAM_ERROR: '服务商暂时无法响应，请核对 Base URL',
};

export function getCustomProviderMessage(code, fallback) {
  return customMessages[code] ?? getProviderModelMessage(code, fallback);
}
