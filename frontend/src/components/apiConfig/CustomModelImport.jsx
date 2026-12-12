import { useState } from 'react';
import Checkbox from '../Checkbox';
import ConfirmDialog from '../ConfirmDialog';
import { Button, Select, TextField } from '../ui';
import { API_CONFIG_LAYER } from './ApiConfigLayers.js';
import { getCustomProviderMessage, MODEL_CATEGORIES } from './CustomProviderConfig.js';
import ImageTemplateSelect from './ImageTemplateSelect';
import useImageTemplates from './useImageTemplates.js';
import VideoTemplateSelect from './VideoTemplateSelect';
import useVideoTemplates from './useVideoTemplates.js';
import VoiceTemplateSelect from './VoiceTemplateSelect';
import useVoiceTemplates from './useVoiceTemplates.js';

const USAGE_OPTIONS = MODEL_CATEGORIES.map(([value, label]) => ({ value, label }));

export default function CustomModelImport({ category, models, discovery, busy, onFetch, onImport, onClose }) {
  const [usage, setUsage] = useState(category ?? 'chat');
  const [query, setQuery] = useState('');
  const [manual, setManual] = useState('');
  const [checked, setChecked] = useState([]);
  const [savedByUsage, setSavedByUsage] = useState({});
  const image = usage === 'image';
  const video = usage === 'video';
  const voice = usage === 'voice';
  const imageTemplates = useImageTemplates(image);
  const videoTemplates = useVideoTemplates(video);
  const voiceTemplates = useVoiceTemplates(voice);
  const selectedTemplate = image ? imageTemplates.selected : video ? videoTemplates.selected : voice ? voiceTemplates.selected : null;
  const imported = new Set([
    ...models.filter(model => model.usage === usage).map(model => model.rawModelId),
    ...(savedByUsage[usage] ?? []),
  ]);
  const term = query.trim().toLowerCase();
  const visible = discovery?.discoveryAvailable
    ? discovery.ids.filter(id => !imported.has(id) && id.toLowerCase().includes(term))
    : [];
  const suggested = new Set(discovery?.suggestedIds ?? []);
  const manualId = manual.trim();
  const candidates = [...new Set([...checked, ...(manualId ? [manualId] : [])])].filter(id => !imported.has(id));
  const invalidManual = manualId && (new TextEncoder().encode(manualId).length > 256 || [...manualId].some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127));
  const canImport = !busy && !invalidManual && candidates.length > 0 && (!(image || video || voice) || !!selectedTemplate);

  const save = async () => {
    if (!canImport) return;
    const saved = image || video || voice ? await onImport(candidates, usage, selectedTemplate) : await onImport(candidates, usage);
    if (saved.length === candidates.length) {
      onClose();
      return;
    }
    if (!saved.length) return;
    // Keep acknowledged models out of the picker while the parent reloads the directory.
    const importedNow = new Set(saved);
    setSavedByUsage(value => ({ ...value, [usage]: [...(value[usage] ?? []), ...saved] }));
    setChecked(value => value.filter(id => !importedNow.has(id)));
    if (importedNow.has(manualId)) setManual('');
  };

  return (
    <ConfirmDialog title="添加模型" width="520px" zIndex={API_CONFIG_LAYER.editor} manageFocus busy={busy} confirmVariant="accent"
      confirmText={candidates.length ? `导入（${candidates.length}）` : '导入'}
      confirmDisabled={!canImport} onConfirm={save} onCancel={onClose}>
      <div className="flex flex-wrap items-center gap-[8px]">
        <Select label="模型用途" menuAriaLabel="模型用途" options={USAGE_OPTIONS} value={usage}
          displayValue={USAGE_OPTIONS.find(option => option.value === usage)?.label}
          disabled={busy} onChange={value => { setUsage(value); setChecked([]); }} menuStyle={{ zIndex: API_CONFIG_LAYER.selectMenu }} />
        <Button variant="secondary" type="button" disabled={busy} onClick={onFetch}>拉取可导入模型</Button>
      </div>
      {image && <ImageTemplateSelect {...imageTemplates} busy={busy} />}
      {video && <VideoTemplateSelect {...videoTemplates} busy={busy} />}
      {voice && <VoiceTemplateSelect {...voiceTemplates} busy={busy} />}
      {discovery?.status === 'failed' && (
        <p role="status" className="m-0 text-text-danger">{getCustomProviderMessage(discovery.error, '连接测试失败，请核对配置')}</p>
      )}
      {discovery?.status === 'connected' && !discovery.discoveryAvailable && (
        <p role="status" className="m-0 text-text-secondary">当前接口未提供模型目录，可手动输入模型 ID。</p>
      )}
      {discovery?.discoveryAvailable && (
        <>
          <TextField aria-label="搜索可导入模型" placeholder="搜索模型 ID" value={query} disabled={busy}
            onChange={event => setQuery(event.target.value)} />
          {visible.length ? (
            <ul className="m-0 flex max-h-[168px] list-none flex-col gap-[8px] overflow-y-auto p-0" aria-label="可导入模型">
              {visible.map(id => {
                const selected = checked.includes(id);
                return (
                  <li key={id} className="flex items-center gap-[8px]">
                    <Checkbox aria-label={`选择 ${id}`} checked={selected} disabled={busy}
                      onChange={() => setChecked(current => selected ? current.filter(value => value !== id) : [...current, id])} />
                    <span className="min-w-0 break-all text-text-primary">{id}</span>
                    {suggested.has(id) && <span className="shrink-0 text-font-size-12 text-text-accent">推荐</span>}
                  </li>
                );
              })}
            </ul>
          ) : <p role="status" className="m-0 text-text-secondary">没有匹配且尚未导入的模型</p>}
        </>
      )}
      <TextField label="手动输入模型 ID" aria-label="手动输入模型 ID" value={manual}
        disabled={busy} onChange={event => setManual(event.target.value)} />
      {!!manualId && imported.has(manualId) && <p role="status" className="m-0 text-text-secondary">此模型已导入当前用途。</p>}
      {invalidManual && <p role="status" className="m-0 text-text-danger">模型 ID 须为 256 字节以内，且不含控制字符。</p>}
    </ConfirmDialog>
  );
}
