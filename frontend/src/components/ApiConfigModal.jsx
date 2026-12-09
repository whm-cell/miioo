/**
 * @file ApiConfigModal.jsx
 * @structure-index
 *
 * ─── 分类与编辑 ──────────────────────────────────
 *   MODEL_CATEGORIES  模型分类按钮顺序 L43
 *   ModelEditor()     编辑模型名称和描述 L52
 *
 * ─── 弹窗会话 ────────────────────────────────────
 *   ApiConfigModal()  按当前认证会话挂载配置弹窗 L76
 *   ApiConfigSession() 配置、目录、编辑和冲突状态 L81–L98
 *   读取与清理         配置、分类目录请求及写入取消 L100–L126
 *   applyProvider / run 回读目录、保护写入及处理冲突 L128–L156
 *   保存与测试         Key、服务启停、目录发现及模型偏好 L158–L192
 *   分类与冲突         切换用途、采用最新配置及关闭 L194–L207
 *
 * ─── 弹窗内容 ────────────────────────────────────
 *   模型区             分类按钮、默认状态和模型列表 L252–L278
 *   编辑与冲突弹窗     根据当前会话状态显示 L284–L288
 *
 * ─── 更新记录 ────────────────────────────────────
 *   2026-12-01        接入 Mio 万联配置、目录发现、偏好和修订冲突回读
 *   2026-12-04        按用途展示目录默认来源及失效原因，支持设置、启停和恢复跟随系统
 *   2026-12-09        使用共享的供应商错误文案
 */
import { useEffect, useRef, useState } from 'react';
import {
  apiGetProvider, apiGetProviderModels, apiSaveProviderCredential, apiTestConnection,
  apiUpdateProvider, apiUpdateProviderModel, getUsageDefaultEntry,
} from '../api/config.js';
import { getAuthSessionGeneration } from '../api/request.js';
import { showGlobalToast } from '../stores/toastStore';
import ApiRecommendationBanner from './apiConfig/ApiRecommendationBanner';
import ModelCard from './apiConfig/ModelCard';
import ModelDefaultStatus from './apiConfig/ModelDefaultStatus';
import { getProviderModelMessage } from '../utils/ProviderModelMessages.js';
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
      if (!controller.signal.aborted && error.name !== 'AbortError') {
        setProviderError(getProviderModelMessage(error.code, '无法读取 OneLinkAI 配置，请重试'));
      }
    });
    return () => controller.abort();
  }, [providerAttempt]);

  useEffect(() => {
    if (!ready) return;
    const controller = new AbortController();
    apiGetProviderModels({ category, signal: controller.signal }).then(result => {
      if (controller.signal.aborted) return;
      setCatalogState({ key: catalogKey, items: result.items, defaults: result.defaults ?? [], error: '' });
    }).catch(error => {
      if (!controller.signal.aborted && error.name !== 'AbortError') {
        setCatalogState({ key: catalogKey, error: getProviderModelMessage(error.code, '无法读取模型目录，请重试') });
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
          showGlobalToast('error', getProviderModelMessage(error.code, '操作失败，请重试'));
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

  const saveModel = (modelRef, updates) => {
    if (!provider) return;
    return run(async (options, current) => {
      const updated = await apiUpdateProviderModel({ modelRef, expectedRevision: provider.revision, ...updates }, options);
      if (!current()) return;
      setEditingModel(null);
      applyProvider(updated);
    });
  };

  const selectCategory = (value) => {
    if (value === category) return;
    setCategory(value);
    setCatalogAttempt(attempt => attempt + 1);
  };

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
                      : `连接测试失败。${getProviderModelMessage(testStatus.error, '请稍后重试')}`}
                  </p>
                )}
                {provider?.catalog.stale && <p className="m-0 text-text-secondary">当前目录来自上一次成功发现。</p>}
              </section>
              <div className="flex flex-wrap gap-[8px]" role="group" aria-label="模型分类">
                {MODEL_CATEGORIES.map(([value, label]) => (
                  <Button key={label} variant={category === value ? 'accent' : 'secondary'} aria-pressed={category === value}
                    disabled={blocked} onClick={() => selectCategory(value)}>{label}</Button>
                ))}
              </div>
              {!currentCatalog || currentCatalog.error ? (
                <RemoteReadStatus loading={!currentCatalog} error={currentCatalog?.error}
                  onRetry={() => setCatalogAttempt(value => value + 1)} />
              ) : (
                <>
                  <ModelDefaultStatus category={category} items={currentCatalog.items} defaults={currentCatalog.defaults}
                    blocked={blocked} onRestore={(modelRef, usage) => saveModel(modelRef, { usage, isDefault: false })} />
                  {currentCatalog.items.length === 0 ? (
                    <p className="m-[0px] text-text-secondary">暂无可见模型</p>
                  ) : (
                    <ul className="m-[0px] flex list-none flex-col gap-[4px] p-[0px]">
                      {currentCatalog.items.map(model => {
                        const usage = category ?? model.category;
                        return <ModelCard key={model.modelRef} model={model} usage={usage} busy={blocked || !provider}
                          defaultEntry={getUsageDefaultEntry(currentCatalog.defaults, usage)}
                          onEdit={() => setEditingModel(model)} onUpdate={updates => saveModel(model.modelRef, updates)} />;
                      })}
                    </ul>
                  )}
                </>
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
