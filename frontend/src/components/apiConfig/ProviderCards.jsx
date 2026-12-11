import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Ellipsis } from 'lucide-react';
import Toggle from '../Toggle';
import { Button, DropdownMenu, IconButton } from '../ui';
import { API_CONFIG_LAYER } from './ApiConfigLayers.js';
import { ONELINK_CARD } from './CustomProviderConfig.js';

function cardStatus(card, allowed) {
  if (!card.hasKey) return '未配置 API Key';
  if (!allowed) return '当前不可用';
  if (!card.enabled) return '已停用';
  if (card.credentialAuthState === 'rejected') return '凭据不可用';
  const lastTest = card.lastTestStatus ?? card.lastAttempt?.status;
  if (lastTest === 'connected') return '已连接';
  if (lastTest === 'failed') return '测试失败';
  return '已启用';
}

export default function ProviderCards({
  aggregate, selectedId, busy, onSelect, onAdd, onEdit, onToggle, onTest, onPin, onDelete,
}) {
  const [menu, setMenu] = useState(null);
  const cards = [{ ...aggregate.onelink, id: ONELINK_CARD, displayName: 'OneLinkAI' }, ...aggregate.customProviders];
  const customEnabled = aggregate.customProvidersEnabled;
  const menuItems = (card) => card.id === ONELINK_CARD
    ? [{ key: 'test', label: '测试连接 / 发现模型', onClick: () => onTest(card.id) }]
    : [
        ...(customEnabled ? [
          { key: 'test', label: '测试连接', onClick: () => onTest(card.id) },
          { key: 'pin', label: '置顶优先', disabled: aggregate.customProviders[0].id === card.id, onClick: () => onPin(card.id) },
        ] : []),
        { key: 'delete', label: '删除服务商', danger: true, onClick: () => onDelete(card.id) },
      ];
  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    return () => {
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
    };
  }, [menu]);

  const menuCard = cards.find(card => card.id === menu?.id);
  return (
    <section aria-label="服务商" className="flex shrink-0 gap-[8px] overflow-x-auto pb-[4px]" onKeyDown={event => {
      if (event.key === 'Escape' && menuCard) {
        event.stopPropagation();
        setMenu(null);
      }
    }}>
      {cards.map(card => {
        const canWrite = card.id === ONELINK_CARD || customEnabled;
        const canOpenMenu = card.id !== ONELINK_CARD || card.hasKey;
        return (
          <div key={card.id} className={`flex w-[194px] shrink-0 flex-col gap-[8px] rounded-medium border p-[10px]
            ${selectedId === card.id ? 'border-stroke-active bg-blue-alpha-10' : 'border-stroke-normal bg-surface-card'}`}>
            <div className="flex min-w-0 items-center gap-[6px]">
              <button type="button" aria-pressed={selectedId === card.id} title={card.displayName}
                className="min-w-0 flex-1 truncate rounded-small text-left font-font-weight-medium text-text-primary focus-visible:outline focus-visible:outline-brand-main"
                onClick={() => { setMenu(null); onSelect(card.id); }}>{card.displayName}</button>
              {canWrite && card.hasKey && (
                <button type="button" role="switch" aria-label={`启用${card.displayName}`} aria-checked={card.enabled}
                  className="shrink-0 rounded-full focus-visible:outline focus-visible:outline-brand-main disabled:opacity-50"
                  disabled={busy} onClick={() => onToggle(card.id)}>
                  <span aria-hidden="true" className="pointer-events-none block"><Toggle value={card.enabled} /></span>
                </button>
              )}
              {canOpenMenu && (
                <IconButton variant="link" className="!size-[20px]" aria-label={`${card.displayName}更多操作`} aria-haspopup="menu"
                  disabled={busy} aria-expanded={menu?.id === card.id}
                  onClick={event => {
                    const { right, bottom } = event.currentTarget.getBoundingClientRect();
                    setMenu(menu?.id === card.id ? null : {
                      id: card.id, left: Math.max(8, right - 176),
                      top: Math.min(bottom + 4, window.innerHeight - 126),
                    });
                  }}><Ellipsis size={16} aria-hidden="true" /></IconButton>
              )}
            </div>
            <div className="flex items-center justify-between gap-[6px] text-font-size-12 text-text-secondary">
              <span className="truncate">{cardStatus(card, canWrite)}</span>
              <Button variant="link" size="small" disabled={busy} onClick={() => onEdit(card.id)}>
                {canWrite ? '编辑' : '查看'}
              </Button>
            </div>
          </div>
        );
      })}
      {customEnabled && (
        <Button variant="secondary" disabled={busy} className="!h-auto shrink-0" onClick={onAdd}>+ 自定义服务商</Button>
      )}
      {menuCard && !busy && createPortal(
        <DropdownMenu width="176px" items={menuItems(menuCard)} onClose={() => setMenu(null)}
          style={{ position: 'fixed', left: menu.left, top: menu.top, bottom: 'auto', right: 'auto', zIndex: API_CONFIG_LAYER.cardMenu }} />,
        document.body,
      )}
    </section>
  );
}
