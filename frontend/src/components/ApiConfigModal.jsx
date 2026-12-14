/**
 * @file ApiConfigModal.jsx
 * @structure-index
 *
 * ─── 弹窗会话 ────────────────────────────────────
 *   ApiConfigModal()   按当前认证会话挂载配置弹窗 L57
 *   ApiConfigSession() 编排服务商卡片、目录和表单 L63
 *   读写会话            认证代次、单次写入与自定义服务商 Hook L94–137
 *   读取与清理          聚合配置、卡片分类目录及焦点恢复 L139–177
 *   服务商与模型操作    OneLink 写入、卡片切换和目录编辑 L179–267
 *   布局与弹窗          模型默认摘要、配置界面和子弹窗 L285
 *   推荐横幅            单供应商配置就绪后传入试用提醒所属会话 L320
 *
 * ─── 更新记录 ────────────────────────────────────
 *   2026-12-01         接入 Mio 万联配置、目录发现、偏好和修订冲突回读
 *   2026-12-04         按用途展示目录默认来源及失效原因，支持设置、启停和恢复跟随系统
 *   2026-12-09         使用共享的供应商错误文案
 *   2026-12-11         接入自定义服务商卡片与模型管理，沿用原五类目录和编辑器
 *   2026-12-11         自定义模型编辑器支持确认删除，置顶仅修改被选卡片
 *   2026-12-11         添加模型使用独立弹窗，完成导入返回模型目录
 *   2026-12-11         自定义服务商表单读取回环地址权限，处理服务端撤回
 *   2026-12-11         抽离自定义服务商读写、发现和冲突处理
 *   2026-12-11         支持导流初选卡，并将配置弹窗置于编辑弹窗上层
 *   2026-12-11         模型目录状态遵守聚合配置的回环地址权限
 *   2026-12-12         服务地址跨源时重置编辑草稿，连接配置变更时重置模型导入选择
 *   2026-12-12         OneLink 停用模型确认后个人隐藏，复用目录刷新与修订冲突处理
 *   2026-12-13         默认失效原因直读后端 MODEL_USER_HIDDEN，移除前端反盖补丁
 *   2026-12-14         限定试用提醒仅在当前会话的单供应商配置就绪后读取
 */
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  apiGetProviders, apiGetProviderModels, apiSaveProviderCredential, apiTestConnection,
  apiUpdateProvider, apiUpdateProviderModel, getUsageDefaultEntry, apiGetModels, apiGetCustomProviderModels,
} from '../api/config.js';
import { getAuthSessionGeneration } from '../api/request.js';
import { showGlobalToast } from '../stores/toastStore';
import { getProviderModelMessage } from '../utils/ProviderModelMessages.js';
import { API_CONFIG_LAYER } from './apiConfig/ApiConfigLayers.js';
import ApiRecommendationBanner from './apiConfig/ApiRecommendationBanner';
import ModelCard from './apiConfig/ModelCard';
import ModelDefaultStatus from './apiConfig/ModelDefaultStatus';
import ProviderRevisionDialog from './apiConfig/ProviderRevisionDialog';
import ProviderCards from './apiConfig/ProviderCards';
import ModelEditor from './apiConfig/ModelEditor';
import CustomModelImport from './apiConfig/CustomModelImport';
import {
  customModelItems, mergeConfiguredCard, MODEL_CATEGORIES, ONELINK_CARD, selectedProviderId,
} from './apiConfig/CustomProviderConfig.js';
import useCustomProviderSession from './apiConfig/useCustomProviderSession.js';
import CustomProviderModal from './CustomProviderModal';
import ConfirmDialog from './ConfirmDialog';
import RemoteReadStatus from './feedback/RemoteReadStatus';
import { Button, TextField } from './ui';
import ModalCloseButton from './ui/ModalCloseButton';

export default function ApiConfigModal({ open, onClose, onConfigured, initialProviderId }) {
  if (!open) return null;
  return <ApiConfigSession key={getAuthSessionGeneration()} onClose={onClose} onConfigured={onConfigured}
    initialProviderId={initialProviderId} />;
}

function ApiConfigSession({ onClose, onConfigured, initialProviderId }) {
  const [ownerGeneration] = useState(getAuthSessionGeneration);
  const [aggregate, setAggregate] = useState(undefined);
  const [selectedId, setSelectedId] = useState(initialProviderId ?? null);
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
  const [editingOneLink, setEditingOneLink] = useState(false);
  const [deleting, setDeleting] = useState(null);
  const [hidingModel, setHidingModel] = useState(null);
  const [importing, setImporting] = useState(false);
  const mutation = useRef(null);
  const latest = useRef(null);
  const dialog = useRef(null);
  const ready = aggregate !== undefined;
  const multi = ready && (aggregate.customProvidersEnabled || aggregate.customProviders.length > 0);
  const cardId = selectedProviderId(aggregate, selectedId);
  const oneLinkSelected = cardId === ONELINK_CARD;
  const provider = aggregate?.onelink;
  const customCard = aggregate?.customProviders.find(card => card.id === cardId);
  const writable = oneLinkSelected || aggregate?.customProvidersEnabled === true;
  const catalogKey = `${cardId}:${category}:${catalogAttempt}`;
  const currentCatalog = catalogState?.key === catalogKey ? catalogState : null;

  const applyAggregate = (view) => {
    if (ownerGeneration !== getAuthSessionGeneration()) return;
    latest.current = view;
    setAggregate(view);
    setCatalogAttempt(value => value + 1);
    onConfigured?.(view);
  };

  const applyProvider = (view) => applyAggregate(mergeConfiguredCard(latest.current, ONELINK_CARD, view));

  const run = async (action, onError) => {
    if (mutation.current || blocked || ownerGeneration !== getAuthSessionGeneration()) return;
    const controller = new AbortController();
    const current = () => !controller.signal.aborted && ownerGeneration === getAuthSessionGeneration();
    mutation.current = controller;
    setBusy(true);
    try {
      await action({ signal: controller.signal }, current);
    } catch (error) {
      if (current() && error.name !== 'AbortError') {
        if (onError) onError(error);
        else if (error.code === 'PROVIDER_REVISION_CONFLICT') {
          setConflict(error);
          setEditingModel(null);
          setHidingModel(null);
        } else {
          showGlobalToast('error', getProviderModelMessage(error.code, '操作失败，请重试'));
        }
      }
    } finally {
      if (mutation.current === controller) mutation.current = null;
      if (current()) setBusy(false);
    }
  };

  const closeCustomModels = () => {
    setImporting(false);
    setEditingModel(null);
  };
  const custom = useCustomProviderSession({
    aggregate, customCard, latest, applyAggregate, run, onCreated: selectCard,
    onConflict: () => setEditingModel(null), onDisabled: closeCustomModels,
  });
  const blocked = busy || conflict !== null || custom.conflict !== null;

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

  useEffect(() => {
    const previous = document.activeElement;
    dialog.current?.focus();
    return () => { if (previous?.isConnected) previous.focus(); };
  }, []);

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

  const testOneLink = () => run(async (options, current) => {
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
  });

  const setEnabled = (id = ONELINK_CARD) => {
    if (id !== ONELINK_CARD) return custom.toggle(id);
    return run(async (options, current) => {
      const updated = await apiUpdateProvider({ expectedRevision: provider.revision, enabled: !provider.enabled }, options);
      if (current()) applyProvider(updated);
    });
  };

  const editCard = (id) => {
    if (id === ONELINK_CARD) {
      selectCard(id);
      setEditingOneLink(true);
    } else {
      custom.openEditor(id);
    }
  };

  const deleteProvider = () => custom.removeProvider(deleting.id, () => {
    if (deleting.id === cardId) closeCustomModels();
    setDeleting(null);
  });

  const saveModel = (modelRef, updates) => {
    if (!oneLinkSelected) {
      return custom.updateModel(currentCatalog?.card?.models, modelRef, updates, () => setEditingModel(null));
    }
    if (!provider) return;
    return run(async (options, current) => {
      const updated = await apiUpdateProviderModel({ modelRef, expectedRevision: provider.revision, ...updates }, options);
      if (!current()) return;
      applyProvider(updated);
      setEditingModel(null);
      if (updates.hidden) {
        setHidingModel(null);
        showGlobalToast('success', '模型已删除');
      }
    });
  };

  const deleteModel = (model) => custom.deleteModel(model, () => {
    setEditingModel(value => value?.modelRef === model.modelRef ? null : value);
  });

  const selectCategory = (value) => {
    if (value === category) return;
    setCategory(value);
    setImporting(false);
    setCatalogAttempt(attempt => attempt + 1);
  };

  function selectCard(id) {
    if (id === cardId) return;
    setSelectedId(id);
    setEditingOneLink(false);
    closeCustomModels();
  }

  const resolveConflict = (keepKey, latest) => {
    if (!keepKey) setApiKey('');
    setTestStatus(null);
    applyProvider(latest);
    setConflict(null);
  };

  const close = () => { if (!mutation.current) onClose(); };
  const handleDialogKey = (event) => {
    if (event.key === 'Escape') close();
    if (event.key !== 'Tab') return;
    const controls = event.currentTarget.querySelectorAll('button:not(:disabled),input:not(:disabled),[tabindex="0"]');
    const first = controls[0];
    const last = controls[controls.length - 1];
    if (event.shiftKey && (document.activeElement === first || document.activeElement === event.currentTarget)) {
      event.preventDefault();
      last?.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first?.focus();
    }
  };

  const own = currentCatalog?.card;
  const models = oneLinkSelected ? own?.items ?? []
    : own ? customModelItems(
      own.models, currentCatalog.effective?.items ?? [], customCard, writable, aggregate?.customProvidersAllowLoopback === true,
    ) : [];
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
    <div className="fixed inset-0 flex items-center justify-center bg-surface-overlay backdrop-blur-[12px]"
      style={{ zIndex: API_CONFIG_LAYER.dialog }} onClick={event => { if (event.target === event.currentTarget) close(); }}>
      <div className="flex h-[600px] max-h-[calc(100dvh-32px)] w-[800px] max-w-[calc(100vw-32px)] flex-col overflow-hidden rounded-[16px] bg-surface-modal text-font-size-14 outline-none"
        ref={dialog} tabIndex={-1} role="dialog" aria-modal="true" aria-label="配置 API Key"
        onClick={event => event.stopPropagation()} onKeyDown={handleDialogKey}>
        <div className="flex items-center justify-between px-[24px] py-[16px]">
          <h2 className="m-0 text-font-size-16 text-text-primary">配置 API Key</h2>
          <ModalCloseButton disabled={busy} onClick={close} />
        </div>
        <div className="flex min-h-0 flex-1 flex-col gap-[16px] overflow-y-auto px-[24px] py-[8px]">
          {!multi && <ApiRecommendationBanner trialSession={ready ? ownerGeneration : null} />}
          {!ready ? (
            <RemoteReadStatus loading={!providerError} error={providerError}
              onRetry={() => { setProviderError(''); setProviderAttempt(value => value + 1); }} />
          ) : (
            <>
              {multi && <ProviderCards aggregate={aggregate} selectedId={cardId} busy={blocked}
                onSelect={selectCard} onAdd={() => custom.openEditor()} onEdit={editCard}
                onToggle={setEnabled} onTest={id => id === ONELINK_CARD ? testOneLink() : custom.test(id)} onPin={custom.pin}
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
                        <Button variant="secondary" disabled={blocked} onClick={testOneLink}>测试连接 / 发现模型</Button>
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
                          onEdit={() => setEditingModel(model)} onUpdate={updates => saveModel(model.modelRef, updates)}
                          onDelete={oneLinkSelected ? () => setHidingModel({ model, usage,
                            platformDefault: getUsageDefaultEntry(defaultEntries, usage)?.platformModelRef === model.modelRef }) : undefined} />;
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
    </div>
  );

  return createPortal(
    <div onKeyDown={event => event.stopPropagation()}>
      {configDialog}
      {editingModel && writable && <ModelEditor key={editingModel.modelRef} model={editingModel} custom={!oneLinkSelected} busy={blocked}
        onClose={() => setEditingModel(null)} onSave={updates => saveModel(editingModel.modelRef, updates)}
        onDelete={oneLinkSelected ? undefined : () => deleteModel(editingModel)} />}
      {custom.editor && (custom.editor.id === null ? aggregate.customProvidersEnabled : custom.editingProvider) && (
        <CustomProviderModal provider={custom.editingProvider} busy={blocked}
          key={custom.editingProvider ? `${custom.editor.id}:${new URL(custom.editingProvider.baseUrl).origin}` : 'new'}
          readOnly={!aggregate.customProvidersEnabled} allowLoopback={aggregate.customProvidersAllowLoopback === true}
          onClose={custom.closeEditor} onSave={custom.saveProvider} />
      )}
      {deleting && <ConfirmDialog title="删除自定义服务商？" zIndex={API_CONFIG_LAYER.confirmDelete} manageFocus busy={busy}
        description={`删除“${deleting.displayName}”及其模型配置，已有作品和对话历史将保留。`}
        confirmText="删除" onConfirm={deleteProvider} onCancel={() => setDeleting(null)} />}
      {hidingModel && <ConfirmDialog title="删除模型？" zIndex={API_CONFIG_LAYER.confirmDelete} manageFocus busy={busy}
        description={`删除后仅对当前账号隐藏，不影响其他用户；重新保存 API Key 并测试连接成功后可恢复默认列表。${hidingModel.platformDefault
          ? '该模型为当前用途系统默认模型，隐藏后需另选其他模型为默认。' : ''}`}
        confirmText="删除" onConfirm={() => saveModel(hidingModel.model.modelRef, { usage: hidingModel.usage, hidden: true })}
        onCancel={() => setHidingModel(null)} />}
      {conflict && <ProviderRevisionDialog conflict={conflict} zIndex={API_CONFIG_LAYER.conflict}
        onConfirm={latest => resolveConflict(true, latest)}
        onCancel={latest => { if (latest === undefined) close(); else resolveConflict(false, latest); }} />}
      {custom.conflict && <ProviderRevisionDialog conflict={custom.conflict.error}
        providerName={custom.conflictProvider?.displayName} zIndex={API_CONFIG_LAYER.conflict}
        readProvider={custom.readConflict}
        onConfirm={newest => custom.resolveConflict(true, newest)}
        onCancel={newest => custom.resolveConflict(false, newest)} />}
      {!oneLinkSelected && writable && importing && (
        <CustomModelImport key={custom.importKey} category={category} models={own?.models ?? []} discovery={custom.discovery}
          busy={blocked} onFetch={() => custom.test(cardId)} onImport={custom.importModels} onClose={() => setImporting(false)} />
      )}
    </div>,
    document.body,
  );
}
