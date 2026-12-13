import { getModelAvailability, hasChatContextWindow, isMusicDefaultPreset } from '../../api/config.js';
import { Button } from '../ui';
import ModelDefaultBadge from './ModelDefaultBadge';
import { getProviderModelMessage } from '../../utils/ProviderModelMessages.js';
import { getCustomProviderMessage, OUTPAINT_ONLY_MESSAGE } from './CustomProviderConfig.js';

export default function ModelCard({ model, usage, defaultEntry, busy, readOnly = false, allowActivate = false, onEdit, onUpdate, onDelete }) {
  const message = model.providerKind === 'custom' ? getCustomProviderMessage : getProviderModelMessage;
  const availability = getModelAvailability(model, usage ?? 'chat');
  const chat = usage === 'chat';
  const canSetPreference = ['chat', 'image', 'video', 'voice', 'music'].includes(usage);
  const isPersonal = chat ? model.isDefault : model.preferences?.find(pref => pref.usage === usage)?.isDefault === true;
  const isEnabled = chat ? model.enabled : availability?.enabled ?? true;
  const outpaintOnly = model.providerKind === 'custom' && usage === 'image' && model.operation === 'image.outpaint';
  const runnable = availability?.runnable === true;
  const selectable = runnable || availability?.selectable === true;
  const effective = defaultEntry?.modelRef === model.modelRef
    && (defaultEntry?.effective === true || isMusicDefaultPreset(defaultEntry));
  const isCurrentPersonal = isPersonal && (!allowActivate || effective);
  const border = effective ? 'border-blue-alpha-40 bg-blue-alpha-10' : 'border-transparent hover:bg-white-8';

  return (
    <li className={`flex flex-col gap-[6px] rounded-[8px] border p-[12px] transition-colors ${border}`}>
      <div className="flex flex-wrap items-center justify-between gap-[10px]">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-[6px]">
            <span className="min-w-0 [overflow-wrap:anywhere] text-font-size-14 text-text-primary">
              {model.name ?? model.modelId ?? model.modelRef}
            </span>
            {effective && defaultEntry.source === 'user' && <ModelDefaultBadge kind="user">个人默认</ModelDefaultBadge>}
            {effective && defaultEntry.source === 'platform' && <ModelDefaultBadge kind="platform">跟随系统默认</ModelDefaultBadge>}
            {chat && !hasChatContextWindow(model) && (
              <ModelDefaultBadge kind="context">缺上下文窗口 · 漫剧不可用</ModelDefaultBadge>
            )}
          </div>
          <div className="break-all text-font-size-12 text-text-secondary">{model.modelId}</div>
          {model.category === null && <span className="text-text-secondary">未分类</span>}
        </div>
        {!readOnly && <div className="flex flex-wrap items-center gap-[8px]">
          {canSetPreference && (
            <>
              {onDelete && !isEnabled ? (
                <Button variant="danger" disabled={busy} aria-haspopup="dialog" onClick={onDelete}>删除</Button>
              ) : <Button disabled={busy || outpaintOnly || !selectable || isCurrentPersonal}
                onClick={() => onUpdate({ usage, isDefault: true })}>
                {isCurrentPersonal ? '个人默认' : '设为默认'}
              </Button>}
              <Button variant="secondary" disabled={busy} onClick={() => onUpdate({ usage, enabled: !isEnabled })}>
                {isEnabled ? '停用' : '启用'}
              </Button>
            </>
          )}
          <Button variant="link" disabled={busy} onClick={onEdit}>编辑展示信息</Button>
        </div>}
      </div>
      {model.description !== null && <p className="m-[0px] break-words text-text-secondary">{model.description}</p>}
      {availability && (
        <span className="break-words text-text-secondary">
          {runnable ? '可运行'
            : outpaintOnly && availability.unavailableReason === 'ADAPTER_PENDING' ? OUTPAINT_ONLY_MESSAGE
              : message(availability.unavailableReason, '当前不可运行')}
        </span>
      )}
    </li>
  );
}
