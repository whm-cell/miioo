import { useState } from 'react';
import {
  apiGetProviders, apiCreateCustomProvider, apiUpdateCustomProvider,
  apiSaveCustomProviderCredential, apiDeleteCustomProvider, apiTestCustomProvider,
  apiCreateCustomProviderModel, apiUpdateCustomProviderModel, apiDeleteCustomProviderModel,
} from '../../api/config.js';
import { showGlobalToast } from '../../stores/toastStore';
import { getCustomProviderMessage, mergeConfiguredCard } from './CustomProviderConfig.js';

function connectionKey({ id, baseUrl, credentialVersion, authMode, defaultProtocol }) {
  return JSON.stringify([id, baseUrl, credentialVersion, authMode, defaultProtocol]);
}

export default function useCustomProviderSession({
  aggregate, customCard, latest, applyAggregate, run, onCreated, onConflict, onDisabled,
}) {
  const [editor, setEditor] = useState(null);
  const [conflict, setConflict] = useState(null);
  const [discoveries, setDiscoveries] = useState({});
  const cardId = customCard?.id;
  const importKey = customCard && connectionKey(customCard);
  const discovery = discoveries[cardId];

  const applyCard = (id, view, modelCountChange) => {
    applyAggregate(mergeConfiguredCard(latest.current, id, view, modelCountChange));
  };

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
  const editingProvider = aggregate?.customProviders.find(card => card.id === editor?.id);

  const saveProvider = (fields, apiKey) => {
    const id = editor.id;
    return runCustom(id, async (options, current) => {
      if (id === null) {
        const saved = await apiCreateCustomProvider({ ...fields, apiKey }, options);
        if (!current()) return;
        applyCard(saved.id, saved);
        onCreated(saved.id);
      } else if (apiKey || Object.keys(fields).length) {
        const input = { ...fields, expectedRevision: editingProvider.revision };
        const card = apiKey
          ? await apiSaveCustomProviderCredential(id, { ...input, apiKey }, options)
          : await apiUpdateCustomProvider(id, input, options);
        if (!current()) return;
        applyCard(id, card);
      }
      closeEditor();
      showGlobalToast('success', '服务商配置已保存');
    });
  };

  const removeProvider = (id, onDeleted) => runCustom(id, async (options, current) => {
    await apiDeleteCustomProvider(id, options);
    if (!current()) return;
    applyCard(id, null);
    setDiscoveries(value => {
      const next = { ...value };
      delete next[id];
      return next;
    });
    onDeleted();
  });

  // 模型回执没有对应的服务地址。刷新目录和计数时，保留上次完整卡片的地址与修订。
  const updateModel = (models, modelRef, updates, onSaved) => runCustom(cardId, async (options, current) => {
    const model = models.find(item => item.modelRef === modelRef);
    await apiUpdateCustomProviderModel(cardId, model.modelKey, updates, options);
    if (!current()) return;
    applyCard(cardId, {});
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
      try {
        for (const rawModelId of ids) {
          if (!current()) return;
          await apiCreateCustomProviderModel(cardId, { rawModelId, ...declaration }, options);
          saved.push(rawModelId);
        }
        if (current()) showGlobalToast('success', `已导入 ${saved.length} 个模型`);
      } finally {
        if (current() && saved.length) {
          applyCard(cardId, {}, saved.length);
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
    editor, editingProvider,
    openEditor, closeEditor, saveProvider, removeProvider, test, toggle, pin,
    conflict, conflictProvider: aggregate?.customProviders.find(card => card.id === conflict?.id), readConflict, resolveConflict,
    importKey, discovery: discovery && connectionKey(discovery.provider) === importKey ? discovery : undefined,
    updateModel, deleteModel, importModels,
  };
}
