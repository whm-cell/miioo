import { useState } from 'react';
import ConfirmDialog from './ConfirmDialog';
import { Button, Radio, Select, TextField } from './ui';
import { providerEndpoint } from './apiConfig/CustomProviderConfig.js';

const PROTOCOLS = [
  { value: 'openai-chat', label: 'OpenAI Chat Completions' },
  { value: 'anthropic-messages', label: 'Anthropic Messages' },
  { value: 'openai-responses', label: 'OpenAI Responses' },
];
const PRESETS = [
  ['自定义', '', 'openai-chat'],
  ['硅基流动', 'https://api.siliconflow.cn/v1', 'openai-chat'],
  ['DeepSeek', 'https://api.deepseek.com/v1', 'openai-chat'],
  ['OpenRouter', 'https://openrouter.ai/api/v1', 'openai-chat'],
  ['Anthropic', 'https://api.anthropic.com/v1', 'anthropic-messages'],
];
const CONFIG_FIELDS = ['displayName', 'baseUrl', 'defaultProtocol', 'authMode'];

function protocolAuth(current, protocol) {
  if (protocol !== 'anthropic-messages') return 'bearer';
  return current.defaultProtocol === protocol ? current.authMode : 'x-api-key';
}

export default function CustomProviderModal({ provider, busy, readOnly = false, onClose, onSave }) {
  const [initial] = useState(() => ({
    displayName: provider?.displayName ?? '',
    baseUrl: provider?.baseUrl ?? '',
    defaultProtocol: provider?.defaultProtocol ?? 'openai-chat',
    authMode: provider?.authMode ?? 'bearer',
  }));
  const [draft, setDraft] = useState(initial);
  const [apiKey, setApiKey] = useState('');
  const endpoint = providerEndpoint(draft.baseUrl, draft.defaultProtocol);
  const isAnthropic = draft.defaultProtocol === 'anthropic-messages';
  const updateField = (field, value) => setDraft(current => ({ ...current, [field]: value }));
  const save = () => {
    const values = { ...draft, displayName: draft.displayName.trim(), baseUrl: draft.baseUrl.trim() };
    const fields = Object.fromEntries(CONFIG_FIELDS
      .filter(field => !provider || (values[field] !== initial[field] && values[field] !== provider[field]))
      .map(field => [field, values[field]]));
    onSave(fields, apiKey.trim());
  };

  if (readOnly) {
    return (
      <ConfirmDialog title="查看自定义服务商" width="520px" zIndex={60} manageFocus
        showConfirm={false} cancelText="关闭" onCancel={onClose}>
        <dl className="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-[12px] gap-y-[8px]">
          <dt>名称</dt><dd className="m-0 break-all text-text-primary">{provider.displayName}</dd>
          <dt>接口协议</dt><dd className="m-0 text-text-primary">{PROTOCOLS.find(item => item.value === provider.defaultProtocol)?.label}</dd>
          <dt>Base URL</dt><dd className="m-0 break-all text-text-primary">{provider.baseUrl}</dd>
          <dt>认证方式</dt><dd className="m-0 text-text-primary">{provider.authMode === 'bearer' ? 'Bearer' : provider.authMode}</dd>
          <dt>API Key</dt><dd className="m-0 text-text-primary">{provider.masked ?? '未配置'}</dd>
        </dl>
      </ConfirmDialog>
    );
  }

  return (
    <ConfirmDialog title={provider ? '编辑自定义服务商' : '添加自定义服务商'}
      confirmText="保存" confirmVariant="accent" width="520px" zIndex={60} manageFocus busy={busy}
      confirmDisabled={!draft.displayName.trim() || !endpoint || (!provider && !apiKey.trim())}
      onCancel={onClose} onConfirm={save}>
      <div className="flex flex-wrap gap-[6px]" role="group" aria-label="服务商快捷填充">
        {PRESETS.map(([name, baseUrl, defaultProtocol]) => (
          <Button key={name} variant="secondary" size="small" className="rounded-full" disabled={busy}
            onClick={() => setDraft(current => ({
              displayName: baseUrl ? name : '', baseUrl, defaultProtocol,
              authMode: protocolAuth(current, defaultProtocol),
            }))}>
            {name}
          </Button>
        ))}
      </div>
      <TextField label="名称" aria-label="服务商名称" value={draft.displayName} disabled={busy}
        onChange={event => updateField('displayName', event.target.value)} />
      <Select label="接口协议" menuAriaLabel="接口协议" width="100%" options={PROTOCOLS}
        value={draft.defaultProtocol} displayValue={PROTOCOLS.find(option => option.value === draft.defaultProtocol)?.label}
        disabled={busy} onChange={defaultProtocol => setDraft(current => ({
          ...current, defaultProtocol,
          authMode: protocolAuth(current, defaultProtocol),
        }))} menuStyle={{ zIndex: 70 }} />
      <div className="flex flex-col gap-[4px]">
        <TextField label="Base URL" aria-label="Base URL" value={draft.baseUrl} disabled={busy}
          placeholder="https://example.com/v1" error={!!draft.baseUrl && !endpoint}
          errorMsg="请输入不含账号信息、查询参数或片段的 HTTPS 地址" onChange={event => updateField('baseUrl', event.target.value)} />
        {endpoint && <output aria-label="最终请求地址" className="break-all text-font-size-12 text-text-secondary">{endpoint}</output>}
      </div>
      <div className="flex flex-col gap-[4px]">
        <TextField label="API Key" aria-label="API Key" aria-describedby="custom-provider-api-key-storage"
          type="password" autoComplete="new-password" disabled={busy}
          value={apiKey} placeholder={provider ? '留空保留当前 Key' : '输入 API Key'}
          onChange={event => setApiKey(event.target.value)} />
        <p id="custom-provider-api-key-storage" className="m-0 text-font-size-12 text-text-secondary">
          API Key 由服务端加密保存，保存后仅显示掩码。
        </p>
      </div>
      {isAnthropic && (
        <fieldset className="m-0 flex flex-wrap items-center gap-x-[16px] gap-y-[8px] border-0 p-0">
          <legend className="text-text-secondary">认证方式</legend>
          {[['x-api-key', 'x-api-key'], ['bearer', 'Bearer']].map(([value, label]) => (
            <label key={value} className="flex items-center gap-[6px]">
              <Radio name="custom-provider-auth" value={value} aria-label={label} checked={draft.authMode === value} disabled={busy}
                onChange={() => updateField('authMode', value)} />
              {label}
            </label>
          ))}
        </fieldset>
      )}
    </ConfirmDialog>
  );
}
