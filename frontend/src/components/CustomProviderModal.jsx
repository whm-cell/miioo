import { useState } from 'react';
import ConfirmDialog from './ConfirmDialog';
import { Radio, Select, TextField } from './ui';
import { API_CONFIG_LAYER } from './apiConfig/ApiConfigLayers.js';
import { getCustomProviderMessage, providerEndpoint } from './apiConfig/CustomProviderConfig.js';

const PROTOCOLS = [
  { value: 'openai-chat', label: 'OpenAI Chat Completions' },
  { value: 'anthropic-messages', label: 'Anthropic Messages' },
  { value: 'openai-responses', label: 'OpenAI Responses' },
];
const CONFIG_FIELDS = ['displayName', 'baseUrl', 'defaultProtocol', 'authMode'];

function protocolAuth(current, protocol) {
  if (protocol === 'anthropic-messages') return current.defaultProtocol === protocol ? current.authMode : 'x-api-key';
  return ['bearer', 'token'].includes(current.authMode) ? current.authMode : 'bearer';
}

export default function CustomProviderModal({ provider, busy, readOnly = false, allowLoopback = false, onClose, onSave }) {
  const [initial] = useState(() => ({
    displayName: provider?.displayName ?? '',
    baseUrl: provider?.baseUrl ?? '',
    defaultProtocol: provider?.defaultProtocol ?? '',
    authMode: provider?.authMode ?? 'bearer',
  }));
  const [draft, setDraft] = useState(initial);
  const [apiKey, setApiKey] = useState('');
  const values = { ...draft, displayName: draft.displayName.trim(), baseUrl: draft.baseUrl.trim() };
  const fields = Object.fromEntries(CONFIG_FIELDS
    .filter(field => !provider || (values[field] !== initial[field] && values[field] !== provider[field]))
    .map(field => [field, values[field]]));
  const changesBaseUrl = 'baseUrl' in fields;
  const { endpoint, error } = providerEndpoint(draft.baseUrl, draft.defaultProtocol, allowLoopback);
  const requiresKey = !provider || (
    changesBaseUrl && Boolean(endpoint) && new URL(endpoint).origin !== new URL(provider.baseUrl).origin
  );
  const missingKey = requiresKey && !apiKey.trim();
  const isAnthropic = draft.defaultProtocol === 'anthropic-messages';
  const authOptions = isAnthropic ? [['x-api-key', 'x-api-key'], ['bearer', 'Bearer']] : [['bearer', 'Bearer'], ['token', 'Token']];
  const updateField = (field, value) => setDraft(current => ({ ...current, [field]: value }));
  const save = () => onSave(fields, apiKey.trim());

  if (readOnly) {
    return (
      <ConfirmDialog title="查看自定义服务商" width="520px" zIndex={API_CONFIG_LAYER.editor} manageFocus
        showConfirm={false} cancelText="关闭" onCancel={onClose}>
        <dl className="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-[12px] gap-y-[8px]">
          <dt>名称</dt><dd className="m-0 break-all text-text-primary">{provider.displayName}</dd>
          <dt>接口协议</dt><dd className="m-0 text-text-primary">{PROTOCOLS.find(item => item.value === provider.defaultProtocol)?.label}</dd>
          <dt>Base URL</dt><dd className="m-0 break-all text-text-primary">{provider.baseUrl}</dd>
          <dt>认证方式</dt><dd className="m-0 text-text-primary">{authOptions.find(([value]) => value === provider.authMode)?.[1] ?? provider.authMode}</dd>
          <dt>API Key</dt><dd className="m-0 text-text-primary">{provider.masked ?? '未配置'}</dd>
        </dl>
      </ConfirmDialog>
    );
  }

  return (
    <ConfirmDialog title={provider ? '编辑自定义服务商' : '添加自定义服务商'}
      confirmText="保存" confirmVariant="accent" width="520px" zIndex={API_CONFIG_LAYER.editor} manageFocus busy={busy}
      confirmDisabled={!values.displayName || (changesBaseUrl && !endpoint) || missingKey}
      onCancel={onClose} onConfirm={save}>
      <TextField label="名称" aria-label="服务商名称" value={draft.displayName} disabled={busy}
        onChange={event => updateField('displayName', event.target.value)} />
      <Select label="接口协议" menuAriaLabel="接口协议" width="100%" options={PROTOCOLS}
        value={draft.defaultProtocol} displayValue={PROTOCOLS.find(option => option.value === draft.defaultProtocol)?.label ?? '请选择协议'}
        disabled={busy} onChange={defaultProtocol => setDraft(current => ({
          ...current, defaultProtocol,
          authMode: protocolAuth(current, defaultProtocol),
        }))} menuStyle={{ zIndex: API_CONFIG_LAYER.selectMenu }} />
      <div className="flex flex-col gap-[4px]">
        <TextField label="Base URL" aria-label="Base URL" value={draft.baseUrl} disabled={busy}
          placeholder="https://example.com/v1" error={changesBaseUrl && Boolean(error)} errorMsg={error}
          onChange={event => updateField('baseUrl', event.target.value)} />
        {endpoint && <output aria-label="对话请求示例" className="break-all text-font-size-12 text-text-secondary">对话请求示例 {endpoint}</output>}
        {endpoint.startsWith('http:') && (
          <p className="m-0 text-font-size-12 text-text-alert">HTTP 连接未加密，公网场景建议优先使用 HTTPS</p>
        )}
      </div>
      <div className="flex flex-col gap-[4px]">
        <TextField label="API Key" aria-label="API Key" aria-describedby="custom-provider-api-key-storage"
          type="password" autoComplete="new-password" disabled={busy}
          value={apiKey} placeholder={requiresKey ? '输入 API Key' : '留空保留当前 Key'}
          error={Boolean(provider && missingKey)} errorMsg={getCustomProviderMessage('PROVIDER_CREDENTIAL_REQUIRED')}
          onChange={event => setApiKey(event.target.value)} />
        <p id="custom-provider-api-key-storage" className="m-0 text-font-size-12 text-text-secondary">
          API Key 由服务端加密保存，保存后仅显示掩码。
        </p>
      </div>
      <fieldset className="m-0 flex flex-wrap items-center gap-x-[16px] gap-y-[8px] border-0 p-0">
        <legend className="text-text-secondary">认证方式</legend>
        {authOptions.map(([value, label]) => (
          <label key={value} className="flex items-center gap-[6px]">
            <Radio name="custom-provider-auth" value={value} aria-label={label} checked={draft.authMode === value} disabled={busy}
              onChange={() => updateField('authMode', value)} />
            {label}
          </label>
        ))}
      </fieldset>
    </ConfirmDialog>
  );
}
