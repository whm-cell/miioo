import { useState } from 'react';
import {
  apiGetProviders, apiCreateCustomProvider, apiUpdateCustomProvider,
  apiSaveCustomProviderCredential, apiDeleteCustomProvider, apiTestCustomProvider,
  apiCreateCustomProviderModel, apiUpdateCustomProviderModel, apiDeleteCustomProviderModel,
} from '../../api/config.js';
import { showGlobalToast } from '../../stores/toastStore';
import { getCustomProviderMessage, mergeConfiguredCard } from './CustomProviderConfig.js';

export default function useCustomProviderSession({
  aggregate, cardId, latest, applyAggregate, run, onCreated, onConflict, onDisabled,
}) {
  const [editor, setEditor] = useState(null);
  const [conflict, setConflict] = useState(null);
  const [discoveries, setDiscoveries] = useState({});

  const applyCard = (id, view, modelCountChange) => {
    applyAggregate(mergeConfiguredCard(latest.current, id, view, modelCountChange));
  };

  const clearDiscovery = (id) => setDiscoveries(value => {
    const next = { ...value };
    delete next[id];
    return next;
  });

  const closeEditor = () => setEditor(null);
  const runCustom = (id, action) => run(action, error => {
    if (error.code === 'PROVIDER_REVISION_CONFLICT') {
      setConflict({ id, error });
      onConflict();
    } else if (error.code === 'CUSTOM_PROVIDER_DISABLED') {
      applyAggregate({ ...latest.current, customProvidersEnabled: false, customProvidersAllowLoopback: false });
      closeEditor();
      onDisabled();
      showGlobalToast('error', '自定义服务商入口已关闭');
    } else {
      if (error.code === 'CUSTOM_PROVIDER_LOOPBACK_DISABLED' && latest.current?.customProvidersAllowLoopback === true) {
        applyAggregate({ ...latest.current, customProvidersAllowLoopback: false });
      }
      showGlobalToast('error', getCustomProviderMessage(error.code, '操作失败，请重试'));
    }
  });

  const test = (id) => runCustom(id, async (options, current) => {
    const result = await apiTestCustomProvider(id, options);
    if (!current()) return;
    setDiscoveries(value => ({ ...value, [id]: result }));
    applyCard(id, result.provider);
    if (result.status === 'connected') {
      showGlobalToast('success', result.discoveryAvailable ? `连接成功，发现 ${result.ids.length} 个模型` : '地址可达，可手动添加模型');
    } else {
      showGlobalToast('error', getCustomProviderMessage(result.error, '连接测试失败，请核对配置'));
    }
  });

  const patchCard = (id, updates) => runCustom(id, async (options, current) => {
    const card = latest.current.customProviders.find(item => item.id === id);
    const updated = await apiUpdateCustomProvider(id, { ...updates, expectedRevision: card.revision }, options);
    if (current()) applyCard(id, updated);
  });

  const toggle = (id) => {
    const card = aggregate.customProviders.find(item => item.id === id);
    return patchCard(id, { enabled: !card.enabled });
  };

  const pin = id => patchCard(id, { sortOrder: latest.current.customProviders[0].sortOrder - 1 });
  const openEditor = (id = null) => setEditor({ id });

  const saveProvider = (fields, apiKey) => {
    const id = editor.id;
    return runCustom(id, async (options, current) => {
      if (id === null) {
        const saved = await apiCreateCustomProvider({ ...fields, apiKey }, options);
        if (!current()) return;
        applyCard(saved.id, saved);
        onCreated(saved.id);
      } else {
        let card = latest.current.customProviders.find(item => item.id === id);
        const changed = Object.keys(fields).length > 0;
        if (changed) {
          card = await apiUpdateCustomProvider(id, { ...fields, expectedRevision: card.revision }, options);
          if (!current()) return;
          applyCard(id, card);
          if ('baseUrl' in fields || 'authMode' in fields || 'defaultProtocol' in fields) clearDiscovery(id);
        }
        if (apiKey) {
          try {
            card = await apiSaveCustomProviderCredential(id, { apiKey, expectedRevision: card.revision }, options);
          } catch (error) {
            if (changed && current()) showGlobalToast('warning', '配置已保存，API Key 更新结果未确认');
            throw error;
          }
          if (!current()) return;
          clearDiscovery(id);
          applyCard(id, card);
        }
      }
      closeEditor();
      showGlobalToast('success', '服务商配置已保存');
    });
  };

  const removeProvider = (id, onDeleted) => runCustom(id, async (options, current) => {
    await apiDeleteCustomProvider(id, options);
    if (!current()) return;
    applyCard(id, null);
    clearDiscovery(id);
    onDeleted();
  });

  const updateModel = (models, modelRef, updates, onSaved) => runCustom(cardId, async (options, current) => {
    const model = models.find(item => item.modelRef === modelRef);
    const { revision } = await apiUpdateCustomProviderModel(cardId, model.modelKey, updates, options);
    if (!current()) return;
    applyCard(cardId, { revision });
    onSaved();
  });

  const deleteModel = (model, onDeleted) => runCustom(model.providerId, async (options, current) => {
    await apiDeleteCustomProviderModel(model.providerId, model.modelKey, options);
    if (!current()) return;
    applyCard(model.providerId, {}, -1);
    onDeleted();
    showGlobalToast('success', '模型已删除');
  });

  const importModels = async (ids, usage, template) => {
    const saved = [];
    const declaration = usage === 'image' || usage === 'video' || usage === 'voice'
      ? { usage, driver: template.driver, operation: template.operation, ...(usage === 'video' ? { submitPath: template.submitPath } : {}) }
      : { usage };
    await runCustom(cardId, async (options, current) => {
      let revision;
      try {
        for (const rawModelId of ids) {
          if (!current()) return;
          const response = await apiCreateCustomProviderModel(cardId, { rawModelId, ...declaration }, options);
          saved.push(rawModelId);
          revision = response.revision;
        }
        if (current()) showGlobalToast('success', `已导入 ${saved.length} 个模型`);
      } finally {
        if (current() && saved.length) {
          applyCard(cardId, { revision }, saved.length);
          if (saved.length < ids.length) showGlobalToast('warning', `已导入 ${saved.length} 个模型，其余导入未完成`);
        }
      }
    });
    return saved;
  };

  const readConflict = async options => (
    (await apiGetProviders(options)).customProviders.find(card => card.id === conflict.id) ?? null
  );
  const resolveConflict = (keepEditor, newest) => {
    if (newest !== undefined) applyCard(conflict.id, newest);
    if (!keepEditor || newest === null) closeEditor();
    setConflict(null);
  };

  return {
    editor, editingProvider: aggregate?.customProviders.find(card => card.id === editor?.id),
    openEditor, closeEditor, saveProvider, removeProvider, test, toggle, pin,
    conflict, conflictProvider: aggregate?.customProviders.find(card => card.id === conflict?.id), readConflict, resolveConflict,
    discovery: discoveries[cardId], updateModel, deleteModel, importModels,
  };
}
