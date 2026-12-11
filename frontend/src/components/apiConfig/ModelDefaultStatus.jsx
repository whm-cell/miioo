import { hasChatContextWindow, isMusicDefaultPreset, resolveEffectiveDefaultModel } from '../../api/config.js';
import { Button } from '../ui';
import ModelDefaultBadge from './ModelDefaultBadge';
import { getProviderModelMessage } from '../../utils/ProviderModelMessages.js';

const DEFAULT_USAGES = [['chat', '对话'], ['image', '图片'], ['video', '视频'], ['voice', '配音'], ['music', '音乐']];
const STATUS_STYLES = {
  platform: 'border-blue-alpha-20 bg-blue-alpha-10 text-text-primary',
  user: 'border-green-alpha-20 bg-green-alpha-10 text-text-primary',
  invalid: 'border-red-alpha-40 bg-red-alpha-10 text-text-primary',
  unset: 'border-stroke-normal bg-surface-card text-text-secondary',
};
const STATUS_LABELS = { platform: '跟随系统', user: '个人默认', invalid: '默认已失效' };
const UNSET_MESSAGE = '当前用途未设置默认模型，请从下方可用模型中点击「设为默认」';
const CONTEXT_WARNING = '当前默认对话模型缺 contextWindow，漫剧剧本确认/主体/分镜将不可用';

function modelName(model) {
  return model?.name || model?.modelId;
}

function DefaultStatusRow({ usage, label, items, defaults, blocked, onRestore, personalDefaults }) {
  const { model, defaultEntry: entry } = resolveEffectiveDefaultModel(items, defaults, usage);
  const compact = label !== undefined;
  const personal = entry?.source === 'user';
  const fallback = entry?.personalFallback;
  const restorable = personalDefaults
    ? personalDefaults.find(item => item.usage === usage)
    : fallback ?? (personal ? entry : null);
  const musicPreset = isMusicDefaultPreset(entry);
  const valid = model !== null || musicPreset;
  const hasDefaultError = entry?.unavailableReason && entry.unavailableReason !== 'MODEL_DEFAULT_NOT_SET';
  const status = entry?.source == null
    ? hasDefaultError ? 'invalid' : 'unset'
    : valid ? entry.source : 'invalid';
  const name = modelName(model ?? (entry?.modelRef ? items.find(item => item.modelRef === entry.modelRef) : undefined));
  const platformName = !compact && personal && entry.platformModelRef
    ? modelName(items.find(item => item.modelRef === entry.platformModelRef))
    : undefined;
  const showContextWarning = usage === 'chat' && model !== null && !hasChatContextWindow(model);
  const rowStyle = compact
    ? 'flex min-w-0 flex-wrap items-center justify-between gap-[6px]'
    : `flex flex-wrap items-center justify-between gap-[10px] rounded-[10px] border px-[14px] py-[10px] text-font-size-12 leading-[18px] ${STATUS_STYLES[status]}`;

  return (
    <div className={rowStyle}>
      {compact && <span className="w-[44px] shrink-0 text-text-secondary">{label}</span>}
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-[6px]">
        {status === 'unset' ? (
          <span className="text-text-secondary">{compact ? '未设置默认模型' : UNSET_MESSAGE}</span>
        ) : (
          <>
            <ModelDefaultBadge kind={status}>{STATUS_LABELS[status]}</ModelDefaultBadge>
            {name && <span className="min-w-0 [overflow-wrap:anywhere] font-medium text-text-primary">{name}</span>}
            {status === 'invalid' && (
              <span>{entry.unavailableReason === 'MODEL_CONTEXT_WINDOW_REQUIRED' ? CONTEXT_WARNING
                : getProviderModelMessage(entry.unavailableReason, '当前默认模型不可用')}</span>
            )}
            {musicPreset && <span className="text-text-secondary">待模型路由适配</span>}
            {!compact && status === 'platform' && !fallback && <span className="text-text-secondary">管理员变更平台默认时将自动同步</span>}
            {!compact && personal && entry.platformModelRef && (
              <span className="min-w-0 [overflow-wrap:anywhere] text-text-secondary">
                {platformName ? `平台默认模型 ${platformName}` : '平台默认模型当前不可见'}
              </span>
            )}
          </>
        )}
        {status === 'platform' && fallback && (
          <span className="basis-full text-text-secondary">
            原个人默认已失效（{getProviderModelMessage(fallback.unavailableReason, '当前默认模型不可用')}），已自动回退平台默认
          </span>
        )}
        {showContextWarning && <span className="basis-full text-text-alert">{CONTEXT_WARNING}</span>}
      </div>
      {restorable && onRestore && (
        <Button variant="link" disabled={blocked} onClick={() => onRestore(restorable.modelRef ?? '', usage)}>{personalDefaults ? '清除本卡默认' : '恢复跟随系统'}</Button>
      )}
    </div>
  );
}

export default function ModelDefaultStatus({ category, items, defaults, blocked, onRestore, personalDefaults }) {
  if (category === undefined) {
    return (
      <section aria-label="各用途默认模型" className="grid grid-cols-1 gap-[6px] rounded-[10px] border border-stroke-normal bg-surface-card p-[12px] text-font-size-12 leading-[18px]">
        {DEFAULT_USAGES.map(([usage, label]) => (
          <DefaultStatusRow key={usage} usage={usage} label={label} items={items} defaults={defaults} blocked={blocked} onRestore={onRestore} personalDefaults={personalDefaults} />
        ))}
      </section>
    );
  }
  if (!DEFAULT_USAGES.some(([usage]) => usage === category)) return null;
  return <DefaultStatusRow usage={category} items={items} defaults={defaults} blocked={blocked} onRestore={onRestore} personalDefaults={personalDefaults} />;
}
