import { useState } from 'react';
import Checkbox from '../Checkbox';
import ConfirmDialog from '../ConfirmDialog';
import { Button, TextField } from '../ui';
import { API_CONFIG_LAYER } from './ApiConfigLayers.js';
import { DEFAULT_CONTEXT_WINDOW, DEFAULT_MAX_OUTPUT_TOKENS } from './CustomProviderConfig.js';
import ImageTemplateSelect from './ImageTemplateSelect';
import useImageTemplates from './useImageTemplates.js';
import VideoTemplateSelect from './VideoTemplateSelect';
import useVideoTemplates from './useVideoTemplates.js';
import VoiceTemplateSelect from './VoiceTemplateSelect';
import useVoiceTemplates from './useVoiceTemplates.js';

export default function ModelEditor({ model, custom, busy, onClose, onSave, onDelete }) {
  const [name, setName] = useState(custom ? model.displayName : model.nameOverride);
  const [description, setDescription] = useState(model.descriptionOverride);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [initialCapabilities] = useState(() => ({
    vision: model.capabilityMetadata?.inputModalities?.includes('image') ?? false,
    contextWindow: model.capabilityMetadata?.contextWindow ?? DEFAULT_CONTEXT_WINDOW,
    maxOutputTokens: model.capabilityMetadata?.maxOutputTokens ?? DEFAULT_MAX_OUTPUT_TOKENS,
  }));
  const [vision, setVision] = useState(initialCapabilities.vision);
  const [contextWindow, setContextWindow] = useState(String(initialCapabilities.contextWindow));
  const [maxOutputTokens, setMaxOutputTokens] = useState(String(initialCapabilities.maxOutputTokens));
  const showCapabilities = custom && model.usage === 'chat';
  const showImageTemplate = custom && model.usage === 'image';
  const showVideoTemplate = custom && model.usage === 'video';
  const showVoiceTemplate = custom && model.usage === 'voice';
  const imageTemplates = useImageTemplates(showImageTemplate && !confirmDelete, model);
  const videoTemplates = useVideoTemplates(showVideoTemplate && !confirmDelete, model);
  const voiceTemplates = useVoiceTemplates(showVoiceTemplate && !confirmDelete, model);
  const validTokens = /^[1-9][0-9]*$/.test(contextWindow) && Number(contextWindow) <= 2147483647
    && /^[1-9][0-9]*$/.test(maxOutputTokens) && Number(maxOutputTokens) <= Number(contextWindow);
  const confirmDisabled = custom && (!name.trim() || (showCapabilities && !validTokens)
    || (showImageTemplate && (imageTemplates.loading || Boolean(imageTemplates.error)))
    || (showVideoTemplate && !videoTemplates.selected)
    || (showVoiceTemplate && !voiceTemplates.selected));

  const save = () => {
    if (busy || confirmDisabled) return;
    const updates = {};
    if (custom) {
      if (name.trim() !== model.displayName) updates.displayName = name.trim();
      if (showCapabilities) {
        if (vision !== initialCapabilities.vision) updates.vision = vision;
        if (Number(contextWindow) !== initialCapabilities.contextWindow) updates.contextWindow = Number(contextWindow);
        if (Number(maxOutputTokens) !== initialCapabilities.maxOutputTokens) updates.maxOutputTokens = Number(maxOutputTokens);
      }
      if (showImageTemplate && imageTemplates.selected) {
        const { driver, operation } = imageTemplates.selected;
        if (driver !== model.driver || operation !== model.operation) Object.assign(updates, { driver, operation });
      }
      if (showVoiceTemplate && voiceTemplates.selected) {
        const { driver, operation } = voiceTemplates.selected;
        if (driver !== model.driver || operation !== model.operation) Object.assign(updates, { driver, operation });
      }
      if (showVideoTemplate && videoTemplates.selected) {
        const { driver, operation, submitPath } = videoTemplates.selected;
        if (driver !== model.driver || operation !== model.operation || submitPath !== model.submitPath) {
          Object.assign(updates, { driver, operation, submitPath });
        }
      }
    } else {
      if (name !== model.nameOverride) updates.name = name;
      if (description !== model.descriptionOverride) updates.description = description;
    }
    if (Object.keys(updates).length) onSave(updates);
    else onClose();
  };

  if (confirmDelete && custom && onDelete) {
    return (
      <ConfirmDialog key="confirm-delete" title="删除此模型？" description={`确认从本服务商移除“${model.displayName}”？`}
        zIndex={API_CONFIG_LAYER.confirmDelete} manageFocus busy={busy} confirmText="删除"
        onConfirm={onDelete} onCancel={() => setConfirmDelete(false)} />
    );
  }

  return (
    <ConfirmDialog title={custom ? '编辑模型' : '编辑模型展示信息'} zIndex={API_CONFIG_LAYER.editor} confirmText="保存"
      onConfirm={save} onCancel={onClose} busy={busy} manageFocus confirmVariant={custom ? 'accent' : undefined}
      confirmDisabled={confirmDisabled}>
      <TextField label="名称" value={name ?? ''} placeholder={model.name ?? ''} disabled={busy}
        sanitize={value => Array.from(value).slice(0, 100).join('')} onChange={event => setName(event.target.value)} />
      {showImageTemplate && <ImageTemplateSelect {...imageTemplates} busy={busy} />}
      {showVideoTemplate && <VideoTemplateSelect {...videoTemplates} busy={busy} />}
      {showVoiceTemplate && <VoiceTemplateSelect {...voiceTemplates} busy={busy} />}
      {!custom && <>
        <Button variant="link" disabled={busy || name === null} onClick={() => setName(null)}>使用目录名称</Button>
        <TextField label="描述" value={description ?? ''} placeholder={model.description ?? ''} disabled={busy} multiline
          sanitize={value => Array.from(value).slice(0, 500).join('')} onChange={event => setDescription(event.target.value)} />
        <Button variant="link" disabled={busy || description === null} onClick={() => setDescription(null)}>使用目录描述</Button>
      </>}
      {showCapabilities && (
        <details className="rounded-medium border border-stroke-normal p-[12px]">
          <summary className="cursor-pointer text-text-primary">高级能力</summary>
          <div className="mt-[12px] flex flex-col gap-[10px]">
            <div className="flex items-center gap-[8px]">
              <Checkbox aria-label="支持图片输入" checked={vision} disabled={busy} onChange={() => setVision(value => !value)} />
              <span>支持图片输入</span>
            </div>
            <TextField label="上下文窗口（tokens）" value={contextWindow} inputMode="numeric" disabled={busy}
              onChange={event => setContextWindow(event.target.value)} />
            <TextField label="最大输出（tokens）" value={maxOutputTokens} inputMode="numeric" disabled={busy}
              onChange={event => setMaxOutputTokens(event.target.value)} />
            {!validTokens && <p role="status" className="m-0 text-text-danger">请输入正整数，最大输出不能超过上下文窗口。</p>}
          </div>
        </details>
      )}
      {custom && onDelete && (
        <div>
          <Button variant="danger" size="small" disabled={busy} onClick={() => setConfirmDelete(true)}>删除此模型</Button>
        </div>
      )}
    </ConfirmDialog>
  );
}
