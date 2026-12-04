/**
 * @file ApiConfigModal.jsx
 * @structure-index
 *   2026-12-01：按 Mio 万联配置、发现目录与模型偏好组织读写；版本冲突回读后由用户决定是否重新修改。
 */
import { useEffect, useRef, useState } from 'react';
import {
  apiGetProvider, apiGetProviderModels, apiSaveProviderCredential, apiTestConnection,
  apiUpdateProvider, apiUpdateProviderModel, getModelAvailability,
} from '../api/config.js';
import { getAuthSessionGeneration } from '../api/request.js';
import { showGlobalToast } from '../stores/toastStore';
import ApiRecommendationBanner from './apiConfig/ApiRecommendationBanner';
import ProviderRevisionDialog from './apiConfig/ProviderRevisionDialog';
import ConfirmDialog from './ConfirmDialog';
import RemoteReadStatus from './feedback/RemoteReadStatus';
import { Button, TextField } from './ui';
import ModalCloseButton from './ui/ModalCloseButton';

const MODEL_CATEGORIES = [
  [undefined, '全部'],
  ['chat', '对话模型'],
  ['image', '图片模型'],
  ['video', '视频模型'],
  ['voice', '配音模型'],
  ['music', '音乐模型'],
];

function ModelCard({ model, category, busy, onEdit, onUpdate }) {
  const usage = category ?? model.category;
  const availability = getModelAvailability(model, usage ?? 'chat');
  const reason = availability?.unavailableReason;
  const chat = usage === 'chat';

  return (
    <li className="flex flex-col gap-[6px] rounded-lg p-[12px] hover:bg-white-8">
      <div className="flex flex-wrap items-center justify-between gap-[10px]">
        <div className="min-w-0">
          <div className="break-words text-font-size-14 text-text-primary">{model.name ?? model.modelId ?? model.modelRef}</div>
          <div className="break-all text-font-size-12 text-text-secondary">{model.modelId}</div>
          {model.category === null && <span className="text-text-secondary">未分类</span>}
        </div>
        <div className="flex flex-wrap items-center gap-[8px]">
          {chat && (
            <>
              <Button disabled={busy || !availability.runnable || model.isDefault}
                onClick={() => onUpdate({ usage: 'chat', isDefault: true })}>
                {model.isDefault ? '默认模型' : '设为默认'}
              </Button>
              <Button variant="secondary" disabled={busy} onClick={() => onUpdate({ usage: 'chat', enabled: !model.enabled })}>
                {model.enabled ? '停用' : '启用'}
              </Button>
            </>
          )}
          <Button variant="link" disabled={busy} onClick={onEdit}>编辑展示信息</Button>
        </div>
      </div>
      {model.description !== null && <p className="m-0 break-words text-text-secondary">{model.description}</p>}
      {availability && (
        <span className="break-words text-text-secondary">
          {availability.runnable ? '可运行' : reason === 'ADAPTER_PENDING' ? '等待适配' : '当前不可运行'}
          {reason && <span className="ml-[6px] font-mono">{reason}</span>}
        </span>
      )}
    </li>
  );
}

function ModelEditor({ model, busy, onClose, onSave }) {
  const [name, setName] = useState(model.nameOverride);
  const [description, setDescription] = useState(model.descriptionOverride);

  const save = () => {
    const updates = {};
    if (name !== model.nameOverride) updates.name = name;
    if (description !== model.descriptionOverride) updates.description = description;
    if (Object.keys(updates).length) onSave(updates);
    else onClose();
  };

  return (
    <ConfirmDialog title="编辑模型展示信息" zIndex={60} confirmText="保存" onConfirm={save} onCancel={onClose} busy={busy} manageFocus>
      <TextField label="名称" value={name ?? ''} placeholder={model.name ?? ''} disabled={busy}
        sanitize={value => Array.from(value).slice(0, 100).join('')} onChange={event => setName(event.target.value)} />
      <Button variant="link" disabled={busy || name === null} onClick={() => setName(null)}>使用目录名称</Button>
      <TextField label="描述" value={description ?? ''} placeholder={model.description ?? ''} disabled={busy} multiline
        sanitize={value => Array.from(value).slice(0, 500).join('')} onChange={event => setDescription(event.target.value)} />
      <Button variant="link" disabled={busy || description === null} onClick={() => setDescription(null)}>使用目录描述</Button>
    </ConfirmDialog>
  );
}

export default function ApiConfigModal({ open, onClose, onConfigured }) {
  if (!open) return null;
  return <ApiConfigSession key={getAuthSessionGeneration()} onClose={onClose} onConfigured={onConfigured} />;
}

function ApiConfigSession({ onClose, onConfigured }) {
  const [ownerGeneration] = useState(getAuthSessionGeneration);
  const [provider, setProvider] = useState(undefined);
  const [providerError, setProviderError] = useState('');
  const [providerAttempt, setProviderAttempt] = useState(0);
  const [category, setCategory] = useState(undefined);
  const [catalogState, setCatalogState] = useState(null);
  const [catalogAttempt, setCatalogAttempt] = useState(0);
  const [apiKey, setApiKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [conflict, setConflict] = useState(null);
  const [editingModel, setEditingModel] = useState(null);
  const [testStatus, setTestStatus] = useState(null);
  const mutation = useRef(null);
  const ready = provider !== undefined;
  const catalogKey = `${category}:${catalogAttempt}`;
  const currentCatalog = catalogState?.key === catalogKey ? catalogState : null;
  const blocked = busy || conflict !== null;

  useEffect(() => {
    const controller = new AbortController();
    apiGetProvider({ signal: controller.signal }).then(result => {
      if (!controller.signal.aborted) setProvider(result);
    }).catch(error => {
      if (!controller.signal.aborted && error.name !== 'AbortError') setProviderError(error.message);
    });
    return () => controller.abort();
  }, [providerAttempt]);

  useEffect(() => {
    if (!ready) return;
    const controller = new AbortController();
    apiGetProviderModels({ category, signal: controller.signal }).then(result => {
      if (controller.signal.aborted) return;
      setCatalogState({ key: catalogKey, items: result.items, error: '' });
    }).catch(error => {
      if (!controller.signal.aborted && error.name !== 'AbortError') {
        setCatalogState({ key: catalogKey, error: error.message });
      }
    });
    return () => controller.abort();
  }, [category, catalogKey, ready]);

  useEffect(() => () => mutation.current?.abort(), []);

  const applyProvider = (view) => {
    setProvider(view);
    setCatalogAttempt(value => value + 1);
    onConfigured?.(view);
  };

  const run = async (action) => {
    if (mutation.current || conflict !== null || ownerGeneration !== getAuthSessionGeneration()) return;
    const generation = getAuthSessionGeneration();
    const controller = new AbortController();
    const current = () => !controller.signal.aborted && generation === getAuthSessionGeneration();
    mutation.current = controller;
    setBusy(true);
    try {
      await action({ signal: controller.signal }, current);
    } catch (error) {
      if (current() && error.name !== 'AbortError') {
        if (error.code === 'PROVIDER_REVISION_CONFLICT') {
          setConflict(error);
          setEditingModel(null);
        } else {
          showGlobalToast('error', error.message);
        }
      }
    } finally {
      if (mutation.current === controller) mutation.current = null;
      if (current()) setBusy(false);
    }
  };

  const saveKey = (event) => {
    event.preventDefault();
    if (!apiKey || !ready) return;
    void run(async (options, current) => {
      const updated = await apiSaveProviderCredential({ apiKey, expectedRevision: provider?.revision ?? 0 }, options);
      if (!current()) return;
      setApiKey('');
      setTestStatus(null);
      applyProvider(updated);
      showGlobalToast('success', 'API Key 已保存');
    });
  };

  const setEnabled = () => run(async (options, current) => {
    const updated = await apiUpdateProvider({ expectedRevision: provider.revision, enabled: !provider.enabled }, options);
    if (current()) applyProvider(updated);
  });

  const test = () => run(async (options, current) => {
    const discovery = await apiTestConnection(options);
    if (!current()) return;
    setTestStatus(discovery);
    const updated = await apiGetProvider(options);
    if (current()) applyProvider(updated);
  });

  const saveModel = (modelRef, updates) => run(async (options, current) => {
    const updated = await apiUpdateProviderModel({ modelRef, expectedRevision: provider.revision, ...updates }, options);
    if (!current()) return;
    setEditingModel(null);
    applyProvider(updated);
  });

  const resolveConflict = (keepKey, latest) => {
    if (!keepKey) setApiKey('');
    setTestStatus(null);
    applyProvider(latest);
    setConflict(null);
  };

  const close = () => { if (!mutation.current) onClose(); };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-surface-overlay backdrop-blur-[12px]" onClick={close}>
      <div className="flex h-[600px] max-h-[calc(100dvh-32px)] w-[800px] max-w-[calc(100vw-32px)] flex-col overflow-hidden rounded-[16px] bg-surface-modal text-font-size-14"
        role="dialog" aria-modal="true" aria-label="配置 API Key" onClick={event => event.stopPropagation()}>
        <div className="flex items-center justify-between px-[24px] py-[16px]">
          <h2 className="m-0 text-font-size-16 text-text-primary">配置 API Key</h2>
          <ModalCloseButton disabled={busy} onClick={close} />
        </div>
        <div className="flex min-h-0 flex-1 flex-col gap-[16px] overflow-y-auto px-[24px] py-[8px]">
          <ApiRecommendationBanner />
          {!ready ? (
            <RemoteReadStatus loading={!providerError} error={providerError}
              onRetry={() => { setProviderError(''); setProviderAttempt(value => value + 1); }} />
          ) : (
            <>
              <section className="flex flex-col gap-[12px] rounded-lg border border-white-20 bg-blue-alpha-10 p-[16px]">
                <div className="flex flex-wrap items-center justify-between gap-[8px]">
                  <div>
                    <h3 className="m-0 text-font-size-16 text-text-primary">OneLinkAI</h3>
                    <div className="text-text-secondary">{provider?.hasKey ? provider.masked : '未配置 API Key'}</div>
                  </div>
                  {provider?.hasKey && (
                    <div className="flex gap-[8px]">
                      <Button variant="secondary" disabled={blocked} onClick={setEnabled}>{provider.enabled ? '停用服务' : '启用服务'}</Button>
                      <Button variant="secondary" disabled={blocked} onClick={test}>测试连接 / 发现模型</Button>
                    </div>
                  )}
                </div>
                <form className="flex items-end gap-[8px]" onSubmit={saveKey}>
                  <TextField label="API Key" type="password" value={apiKey} onChange={event => setApiKey(event.target.value)}
                    placeholder={provider?.hasKey ? '输入新 Key 以替换当前 Key' : '输入 OneLinkAI API Key'}
                    autoComplete="off" disabled={blocked} wrapperClassName="min-w-0 flex-1" />
                  <Button type="submit" disabled={blocked || !apiKey}>保存 Key</Button>
                </form>
                {testStatus && (
                  <p role="status" className="m-0 text-text-secondary">
                    {testStatus.status === 'connected'
                      ? `连接成功，发现 ${testStatus.ids.length} 个模型`
                      : `连接测试失败（${testStatus.error}）`}
                  </p>
                )}
                {provider?.catalog.stale && <p className="m-0 text-text-secondary">当前目录来自上一次成功发现。</p>}
              </section>
              <div className="flex flex-wrap gap-[8px]" role="group" aria-label="模型分类">
                {MODEL_CATEGORIES.map(([value, label]) => (
                  <Button key={label} variant={category === value ? 'accent' : 'secondary'} aria-pressed={category === value}
                    disabled={blocked} onClick={() => setCategory(value)}>{label}</Button>
                ))}
              </div>
              {!currentCatalog || currentCatalog.error ? (
                <RemoteReadStatus loading={!currentCatalog} error={currentCatalog?.error}
                  onRetry={() => setCatalogAttempt(value => value + 1)} />
              ) : currentCatalog.items.length === 0 ? (
                <p className="m-0 text-text-secondary">暂无可见模型</p>
              ) : (
                <ul className="m-0 flex list-none flex-col gap-[4px] p-0">
                  {currentCatalog.items.map(model => (
                    <ModelCard key={model.modelRef} model={model} category={category} busy={blocked}
                      onEdit={() => setEditingModel(model)} onUpdate={updates => saveModel(model.modelRef, updates)} />
                  ))}
                </ul>
              )}
            </>
          )}
        </div>
        <div className="flex justify-end px-[24px] py-[16px]"><Button disabled={busy} onClick={close}>完成</Button></div>
      </div>
      {editingModel && <ModelEditor key={editingModel.modelRef} model={editingModel} busy={busy}
        onClose={() => setEditingModel(null)} onSave={updates => saveModel(editingModel.modelRef, updates)} />}
      {conflict && <ProviderRevisionDialog conflict={conflict}
        onConfirm={latest => resolveConflict(true, latest)}
        onCancel={latest => { if (latest === undefined) close(); else resolveConflict(false, latest); }} />}
    </div>
  );
}
