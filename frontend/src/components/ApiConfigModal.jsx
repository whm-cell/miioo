/**
 * @file ApiConfigModal.jsx
 * @structure-index
 *
 * ─── 弹窗会话 ────────────────────────────────────
 *   ApiConfigModal()   按当前认证会话挂载配置弹窗 L50
 *   ApiConfigSession() 服务商、目录、编辑与冲突编排 L55
 *   读取与清理          聚合配置及当前卡片分类目录 L88
 *   配置写入            OneLink 与自定义提供商编辑、测试、启停、删除 L169
 *   模型写入            偏好、名称、高级能力、删除及显式导入 L287
 *   冲突与布局          回读修订、切换卡片、显示旧版或多卡界面 L332
 *
 * ─── 更新记录 ────────────────────────────────────
 *   2026-12-01         接入 Mio 万联配置、目录发现、偏好和修订冲突回读
 *   2026-12-04         按用途展示目录默认来源及失效原因，支持设置、启停和恢复跟随系统
 *   2026-12-09         使用共享的供应商错误文案
 *   2026-12-11         接入自定义服务商卡片与模型管理，沿用原五类目录和编辑器
 *   2026-12-11         自定义模型编辑器支持确认删除，置顶仅修改被选卡片
 *   2026-12-11         添加模型使用独立弹窗，完成导入返回模型目录
 *   2026-12-11         自定义服务商表单读取回环地址权限，处理服务端撤回
 */
import { useEffect, useRef, useState } from 'react';
import {
  apiGetProviders, apiGetProviderModels, apiSaveProviderCredential, apiTestConnection,
  apiUpdateProvider, apiUpdateProviderModel, getUsageDefaultEntry, apiGetModels,
  apiGetCustomProviderModels, apiCreateCustomProvider, apiUpdateCustomProvider,
  apiSaveCustomProviderCredential, apiDeleteCustomProvider, apiTestCustomProvider,
  apiCreateCustomProviderModel, apiUpdateCustomProviderModel, apiDeleteCustomProviderModel,
} from '../api/config.js';
import { getAuthSessionGeneration } from '../api/request.js';
import { showGlobalToast } from '../stores/toastStore';
import { getProviderModelMessage } from '../utils/ProviderModelMessages.js';
import ApiRecommendationBanner from './apiConfig/ApiRecommendationBanner';
import ModelCard from './apiConfig/ModelCard';
import ModelDefaultStatus from './apiConfig/ModelDefaultStatus';
import ProviderRevisionDialog from './apiConfig/ProviderRevisionDialog';
import ProviderCards from './apiConfig/ProviderCards';
import ModelEditor from './apiConfig/ModelEditor';
import CustomModelImport from './apiConfig/CustomModelImport';
import {
  customModelItems, getCustomProviderMessage, mergeConfiguredCard, MODEL_CATEGORIES, ONELINK_CARD,
  selectedProviderId,
} from './apiConfig/CustomProviderConfig.js';
import CustomProviderModal from './CustomProviderModal';
import ConfirmDialog from './ConfirmDialog';
import RemoteReadStatus from './feedback/RemoteReadStatus';
import { Button, TextField } from './ui';
import ModalCloseButton from './ui/ModalCloseButton';

export default function ApiConfigModal({ open, onClose, onConfigured }) {
  if (!open) return null;
  return <ApiConfigSession key={getAuthSessionGeneration()} onClose={onClose} onConfigured={onConfigured} />;
}

function ApiConfigSession({ onClose, onConfigured }) {
  const [ownerGeneration] = useState(getAuthSessionGeneration);
  const [aggregate, setAggregate] = useState(undefined);
  const [selectedId, setSelectedId] = useState(null);
  const [providerError, setProviderError] = useState('');
  const [providerAttempt, setProviderAttempt] = useState(0);
  const [category, setCategory] = useState(undefined);
  const [catalogState, setCatalogState] = useState(null);
  const [catalogAttempt, setCatalogAttempt] = useState(0);
  const [apiKey, setApiKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [conflict, setConflict] = useState(null);
  const [customConflict, setCustomConflict] = useState(null);
  const [editingModel, setEditingModel] = useState(null);
  const [testStatus, setTestStatus] = useState(null);
  const [editingOneLink, setEditingOneLink] = useState(false);
  const [providerEditor, setProviderEditor] = useState(null);
  const [deleting, setDeleting] = useState(null);
  const [importing, setImporting] = useState(false);
  const [discoveries, setDiscoveries] = useState({});
  const mutation = useRef(null);
  const latest = useRef(null);
  const ready = aggregate !== undefined;
  const multi = ready && (aggregate.customProvidersEnabled || aggregate.customProviders.length > 0);
  const cardId = selectedProviderId(aggregate, selectedId);
  const oneLinkSelected = cardId === ONELINK_CARD;
  const provider = aggregate?.onelink;
  const customCard = aggregate?.customProviders.find(card => card.id === cardId);
  const writable = oneLinkSelected || aggregate?.customProvidersEnabled === true;
  const catalogKey = `${cardId}:${category}:${catalogAttempt}`;
  const currentCatalog = catalogState?.key === catalogKey ? catalogState : null;
  const blocked = busy || conflict !== null || customConflict !== null;

  useEffect(() => {
    const controller = new AbortController();
    const current = () => !controller.signal.aborted && ownerGeneration === getAuthSessionGeneration();
    apiGetProviders({ signal: controller.signal }).then(result => {
      if (!current()) return;
      latest.current = result;
      setAggregate(result);
      onConfigured?.(result);
    }).catch(error => {
      if (current() && error.name !== 'AbortError') {
        setProviderError(getProviderModelMessage(error.code, '无法读取服务商配置，请重试'));
      }
    });
    return () => controller.abort();
  }, [onConfigured, ownerGeneration, providerAttempt]);

  useEffect(() => {
    if (!ready) return;
    const controller = new AbortController();
    const current = () => !controller.signal.aborted && ownerGeneration === getAuthSessionGeneration();
    const options = { category, signal: controller.signal };
    const cardRead = oneLinkSelected ? apiGetProviderModels(options) : apiGetCustomProviderModels(cardId, options);
    Promise.all([cardRead, multi ? apiGetModels(options) : null]).then(([card, effective]) => {
      if (current()) setCatalogState({ key: catalogKey, card, effective });
    }).catch(error => {
      if (current() && error.name !== 'AbortError') {
        setCatalogState({ key: catalogKey, error: getProviderModelMessage(error.code, '无法读取模型目录，请重试') });
      }
    });
    return () => controller.abort();
  }, [cardId, category, catalogKey, multi, oneLinkSelected, ownerGeneration, ready]);

  useEffect(() => () => mutation.current?.abort(), []);

  const applyAggregate = (view) => {
    if (ownerGeneration !== getAuthSessionGeneration()) return;
    latest.current = view;
    setAggregate(view);
    setCatalogAttempt(value => value + 1);
    onConfigured?.(view);
  };

  const applyProvider = (view) => applyAggregate(mergeConfiguredCard(latest.current, ONELINK_CARD, view));
  const applyCustomCard = (id, view, modelCountChange) => applyAggregate(
    mergeConfiguredCard(latest.current, id, view, modelCountChange),
  );

  const run = async (action, id = ONELINK_CARD) => {
    if (mutation.current || blocked || ownerGeneration !== getAuthSessionGeneration()) return;
    const controller = new AbortController();
    const current = () => !controller.signal.aborted && ownerGeneration === getAuthSessionGeneration();
    mutation.current = controller;
    setBusy(true);
    try {
      await action({ signal: controller.signal }, current);
    } catch (error) {
      if (current() && error.name !== 'AbortError') {
        if (error.code === 'PROVIDER_REVISION_CONFLICT') {
          if (id === ONELINK_CARD) setConflict(error);
          else setCustomConflict({ id, error });
          setEditingModel(null);
        } else if (error.code === 'CUSTOM_PROVIDER_DISABLED') {
          applyAggregate({ ...latest.current, customProvidersEnabled: false, customProvidersAllowLoopback: false });
          setProviderEditor(null);
          setEditingModel(null);
          setImporting(false);
          showGlobalToast('error', '自定义服务商入口已关闭');
        } else {
          if (error.code === 'CUSTOM_PROVIDER_LOOPBACK_DISABLED' && latest.current?.customProvidersAllowLoopback === true) {
            applyAggregate({ ...latest.current, customProvidersAllowLoopback: false });
          }
          const message = id === ONELINK_CARD ? getProviderModelMessage : getCustomProviderMessage;
          showGlobalToast('error', message(error.code, '操作失败，请重试'));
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
    return run(async (options, current) => {
      const updated = await apiSaveProviderCredential({ apiKey, expectedRevision: provider?.revision ?? 0 }, options);
      if (!current()) return;
      setApiKey('');
      setTestStatus(null);
      applyProvider(updated);
      showGlobalToast('success', 'API Key 已保存');
    });
  };

  const test = (id = ONELINK_CARD) => run(async (options, current) => {
    if (id !== ONELINK_CARD) {
      const result = await apiTestCustomProvider(id, options);
      if (!current()) return;
      setDiscoveries(value => ({ ...value, [id]: result }));
      applyCustomCard(id, result.provider);
      if (result.status === 'connected') {
        showGlobalToast('success', result.discoveryAvailable ? `连接成功，发现 ${result.ids.length} 个模型` : '地址可达，可手动添加模型');
      } else {
        showGlobalToast('error', getCustomProviderMessage(result.error, '连接测试失败，请核对配置'));
      }
      return;
    }
    const discovery = await apiTestConnection(options);
    if (!current()) return;
    setTestStatus(discovery);
    try {
      const updated = await apiGetProviders(options);
      if (current()) applyAggregate(updated);
    } catch (error) {
      if (current()) onConfigured?.();
      throw error;
    }
  }, id);

  const patchCustomCard = (id, updates) => run(async (options, current) => {
    const card = latest.current.customProviders.find(item => item.id === id);
    const updated = await apiUpdateCustomProvider(id, { ...updates, expectedRevision: card.revision }, options);
    if (current()) applyCustomCard(id, updated);
  }, id);

  const setEnabled = (id = ONELINK_CARD) => {
    if (id !== ONELINK_CARD) {
      const card = aggregate.customProviders.find(item => item.id === id);
      return patchCustomCard(id, { enabled: !card.enabled });
    }
    return run(async (options, current) => {
      const updated = await apiUpdateProvider({ expectedRevision: provider.revision, enabled: !provider.enabled }, options);
      if (current()) applyProvider(updated);
    });
  };

  const pinCard = id => patchCustomCard(id, { sortOrder: latest.current.customProviders[0].sortOrder - 1 });

  const editCard = (id) => {
    if (id === ONELINK_CARD) {
      selectCard(id);
      setEditingOneLink(true);
    } else {
      setProviderEditor({ id });
    }
  };

  const saveCustomProvider = (fields, apiKey) => {
    const editId = providerEditor.id;
    return run(async (options, current) => {
      if (editId === null) {
        const saved = await apiCreateCustomProvider({ ...fields, apiKey }, options);
        if (!current()) return;
        applyCustomCard(saved.id, saved);
        selectCard(saved.id);
      } else {
        let card = latest.current.customProviders.find(item => item.id === editId);
        const changed = Object.keys(fields).length > 0;
        if (changed) {
          card = await apiUpdateCustomProvider(editId, { ...fields, expectedRevision: card.revision }, options);
          if (!current()) return;
          applyCustomCard(editId, card);
          if ('baseUrl' in fields || 'authMode' in fields || 'defaultProtocol' in fields) clearDiscovery(editId);
        }
        if (apiKey) {
          try {
            card = await apiSaveCustomProviderCredential(editId, { apiKey, expectedRevision: card.revision }, options);
          } catch (error) {
            if (changed && current()) showGlobalToast('warning', '配置已保存，API Key 更新结果未确认');
            throw error;
          }
          if (!current()) return;
          clearDiscovery(editId);
          applyCustomCard(editId, card);
        }
      }
      setProviderEditor(null);
      showGlobalToast('success', '服务商配置已保存');
    }, editId);
  };

  const clearDiscovery = (id) => setDiscoveries(value => {
    const next = { ...value };
    delete next[id];
    return next;
  });

  const deleteProvider = () => run(async (options, current) => {
    await apiDeleteCustomProvider(deleting.id, options);
    if (!current()) return;
    applyCustomCard(deleting.id, null);
    clearDiscovery(deleting.id);
    if (deleting.id === cardId) {
      setImporting(false);
      setEditingModel(null);
    }
    setDeleting(null);
  }, deleting.id);

  const saveModel = (modelRef, updates) => {
    if (oneLinkSelected && !provider) return;
    return run(async (options, current) => {
      if (oneLinkSelected) {
        const updated = await apiUpdateProviderModel({ modelRef, expectedRevision: provider.revision, ...updates }, options);
        if (current()) applyProvider(updated);
      } else {
        const model = currentCatalog.card.models.find(item => item.modelRef === modelRef);
        const { revision } = await apiUpdateCustomProviderModel(cardId, model.modelKey, updates, options);
        if (current()) applyCustomCard(cardId, { revision });
      }
      if (current()) setEditingModel(null);
    }, cardId);
  };

  const deleteModel = (model) => run(async (options, current) => {
    await apiDeleteCustomProviderModel(model.providerId, model.modelKey, options);
    if (!current()) return;
    applyCustomCard(model.providerId, {}, -1);
    setEditingModel(value => value?.modelRef === model.modelRef ? null : value);
    showGlobalToast('success', '模型已删除');
  }, model.providerId);

  const importModels = async (ids, usage) => {
    const saved = [];
    await run(async (options, current) => {
      let revision;
      try {
        for (const rawModelId of ids) {
          if (!current()) return;
          const response = await apiCreateCustomProviderModel(cardId, { rawModelId, usage }, options);
          saved.push(rawModelId);
          revision = response.revision;
        }
        if (current()) showGlobalToast('success', `已导入 ${saved.length} 个模型`);
      } finally {
        if (current() && saved.length) {
          applyCustomCard(cardId, { revision }, saved.length);
          if (saved.length < ids.length) showGlobalToast('warning', `已导入 ${saved.length} 个模型，其余导入未完成`);
        }
      }
    }, cardId);
    return saved;
  };

  const selectCategory = (value) => {
    if (value === category) return;
    setCategory(value);
    setImporting(false);
    setCatalogAttempt(attempt => attempt + 1);
  };

  const selectCard = (id) => {
    if (id === cardId) return;
    setSelectedId(id);
    setEditingOneLink(false);
    setEditingModel(null);
    setImporting(false);
  };

  const resolveConflict = (keepKey, latest) => {
    if (!keepKey) setApiKey('');
    setTestStatus(null);
    applyProvider(latest);
    setConflict(null);
  };

  const close = () => { if (!mutation.current) onClose(); };

  const editingProvider = aggregate?.customProviders.find(card => card.id === providerEditor?.id);
  const conflictProvider = aggregate?.customProviders.find(card => card.id === customConflict?.id);
  const resolveCustomConflict = (keepEditor, newest) => {
    if (newest !== undefined) applyCustomCard(customConflict.id, newest);
    if (!keepEditor || newest === null) setProviderEditor(null);
    setCustomConflict(null);
  };
  const own = currentCatalog?.card;
  const models = oneLinkSelected ? own?.items ?? []
    : own ? customModelItems(own.models, currentCatalog.effective?.items ?? [], customCard, writable) : [];
  const defaultEntries = currentCatalog?.effective?.defaults ?? own?.defaults ?? [];
  const visibleRefs = new Set(models.map(model => model.modelRef));
  const defaultItems = [...models, ...(currentCatalog?.effective?.items ?? []).filter(item => !visibleRefs.has(item.modelRef))];
  const personalDefaults = !multi ? undefined : oneLinkSelected
    ? own?.defaults?.flatMap(entry => {
        const personal = entry.personalFallback ?? (entry.source === 'user' ? entry : null);
        return personal ? [{ usage: entry.usage, modelRef: personal.modelRef }] : [];
      }) ?? []
    : own?.models.filter(item => item.isDefault) ?? [];
  const showOneLinkForm = oneLinkSelected && (!multi || !provider?.hasKey || editingOneLink);
  const categoryControls = (
    <div className="flex flex-wrap gap-[8px]" role="group" aria-label="模型分类">
      {[[undefined, '全部'], ...MODEL_CATEGORIES].map(([value, label]) => (
        <Button key={label} variant={category === value ? 'accent' : 'secondary'} aria-pressed={category === value}
          disabled={blocked} onClick={() => selectCategory(value)}>{label}</Button>
      ))}
    </div>
  );

  const configDialog = (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-surface-overlay backdrop-blur-[12px]" onClick={close}>
      <div className="flex h-[600px] max-h-[calc(100dvh-32px)] w-[800px] max-w-[calc(100vw-32px)] flex-col overflow-hidden rounded-[16px] bg-surface-modal text-font-size-14"
        role="dialog" aria-modal="true" aria-label="配置 API Key" onClick={event => event.stopPropagation()}>
        <div className="flex items-center justify-between px-[24px] py-[16px]">
          <h2 className="m-0 text-font-size-16 text-text-primary">配置 API Key</h2>
          <ModalCloseButton disabled={busy} onClick={close} />
        </div>
        <div className="flex min-h-0 flex-1 flex-col gap-[16px] overflow-y-auto px-[24px] py-[8px]">
          {!multi && <ApiRecommendationBanner />}
          {!ready ? (
            <RemoteReadStatus loading={!providerError} error={providerError}
              onRetry={() => { setProviderError(''); setProviderAttempt(value => value + 1); }} />
          ) : (
            <>
              {multi && <ProviderCards aggregate={aggregate} selectedId={cardId} busy={blocked}
                onSelect={selectCard} onAdd={() => setProviderEditor({ id: null })} onEdit={editCard}
                onToggle={setEnabled} onTest={test} onPin={pinCard}
                onDelete={id => setDeleting(aggregate.customProviders.find(card => card.id === id))} />}
              {showOneLinkForm && (
                <section className="flex flex-col gap-[12px] rounded-lg border border-white-20 bg-blue-alpha-10 p-[16px]">
                  {!multi && <div className="flex flex-wrap items-center justify-between gap-[8px]">
                    <div>
                      <h3 className="m-0 text-font-size-16 text-text-primary">OneLinkAI</h3>
                      <div className="text-text-secondary">{provider?.hasKey ? provider.masked : '未配置 API Key'}</div>
                    </div>
                    {provider?.hasKey && (
                      <div className="flex gap-[8px]">
                        <Button variant="secondary" disabled={blocked} onClick={() => setEnabled()}>{provider.enabled ? '停用服务' : '启用服务'}</Button>
                        <Button variant="secondary" disabled={blocked} onClick={() => test()}>测试连接 / 发现模型</Button>
                      </div>
                    )}
                  </div>}
                  <form className="flex items-end gap-[8px]" onSubmit={saveKey}>
                    <TextField label="API Key" type="password" value={apiKey} onChange={event => setApiKey(event.target.value)}
                      placeholder={provider?.hasKey ? '输入新 Key 以替换当前 Key' : '输入 OneLinkAI API Key'}
                      autoComplete="off" disabled={blocked} wrapperClassName="min-w-0 flex-1" />
                    <Button type="submit" disabled={blocked || !apiKey}>保存 Key</Button>
                  </form>
                  {!multi && testStatus && (
                    <p role="status" className="m-0 text-text-secondary">
                      {testStatus.status === 'connected'
                        ? `连接成功，发现 ${testStatus.ids.length} 个模型`
                        : `连接测试失败。${getProviderModelMessage(testStatus.error, '请稍后重试')}`}
                    </p>
                  )}
                  {provider?.catalog.stale && <p className="m-0 text-text-secondary">当前目录来自上一次成功发现。</p>}
                </section>
              )}
              {multi && oneLinkSelected && testStatus && <p role="status" className="m-0 text-text-secondary">
                {testStatus.status === 'connected' ? `连接成功，发现 ${testStatus.ids.length} 个模型`
                  : getProviderModelMessage(testStatus.error, '连接测试失败，请稍后重试')}
              </p>}
              {!oneLinkSelected && writable ? (
                <div className="flex flex-wrap items-center justify-between gap-[8px]">
                  {categoryControls}
                  <Button variant="secondary" disabled={blocked} aria-haspopup="dialog" aria-expanded={importing}
                    onClick={() => setImporting(true)}>+ 添加模型</Button>
                </div>
              ) : categoryControls}
              {!currentCatalog || currentCatalog.error ? (
                <RemoteReadStatus loading={!currentCatalog} error={currentCatalog?.error}
                  onRetry={() => setCatalogAttempt(value => value + 1)} />
              ) : (
                <>
                  <ModelDefaultStatus category={category} items={defaultItems} defaults={defaultEntries}
                    personalDefaults={personalDefaults} blocked={blocked}
                    onRestore={writable ? (modelRef, usage) => saveModel(modelRef, { usage, isDefault: false }) : undefined} />
                  {models.length === 0 ? (
                    <p className="m-[0px] text-text-secondary">暂无可见模型</p>
                  ) : (
                    <ul className="m-[0px] flex list-none flex-col gap-[4px] p-[0px]">
                      {models.map(model => {
                        const usage = category ?? model.category;
                        return <ModelCard key={model.modelRef} model={model} usage={usage} busy={blocked || (oneLinkSelected && !provider)}
                          defaultEntry={getUsageDefaultEntry(defaultEntries, usage)} readOnly={!writable} allowActivate={multi}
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
      {editingModel && writable && <ModelEditor key={editingModel.modelRef} model={editingModel} custom={!oneLinkSelected} busy={blocked}
        onClose={() => setEditingModel(null)} onSave={updates => saveModel(editingModel.modelRef, updates)}
        onDelete={oneLinkSelected ? undefined : () => deleteModel(editingModel)} />}
      {providerEditor && (providerEditor.id === null ? aggregate.customProvidersEnabled : editingProvider) && (
        <CustomProviderModal key={providerEditor.id ?? 'new'} provider={editingProvider} busy={blocked}
          readOnly={!aggregate.customProvidersEnabled} allowLoopback={aggregate.customProvidersAllowLoopback === true}
          onClose={() => setProviderEditor(null)} onSave={saveCustomProvider} />
      )}
      {deleting && <ConfirmDialog title="删除自定义服务商？" zIndex={65} manageFocus busy={busy}
        description={`删除“${deleting.displayName}”及其模型配置，已有作品和对话历史将保留。`}
        confirmText="删除" onConfirm={deleteProvider} onCancel={() => setDeleting(null)} />}
      {conflict && <ProviderRevisionDialog conflict={conflict}
        onConfirm={latest => resolveConflict(true, latest)}
        onCancel={latest => { if (latest === undefined) close(); else resolveConflict(false, latest); }} />}
      {customConflict && <ProviderRevisionDialog conflict={customConflict.error} providerName={conflictProvider?.displayName}
        readProvider={async options => (
          (await apiGetProviders(options)).customProviders.find(card => card.id === customConflict.id) ?? null
        )}
        onConfirm={newest => resolveCustomConflict(true, newest)}
        onCancel={newest => resolveCustomConflict(false, newest)} />}
    </div>
  );

  return (
    <>
      {configDialog}
      {!oneLinkSelected && writable && importing && (
        <CustomModelImport key={cardId} category={category} models={own?.models ?? []} discovery={discoveries[cardId]}
          busy={blocked} onFetch={() => test(cardId)} onImport={importModels} onClose={() => setImporting(false)} />
      )}
    </>
  );
}
