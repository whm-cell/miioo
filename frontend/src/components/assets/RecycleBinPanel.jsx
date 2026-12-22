import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { RotateCcw, Trash2 } from 'lucide-react';
import Button from '../ui/Button';
import { useActiveAssetSelection } from './AssetTabActivity';
import { useAssetAsyncScope } from '../../hooks/useAssetAsyncScope';
import { assetManagementApi as defaultAssetManagementApi } from '../../api/assetManagement';
import { getErrorMessage } from '../../api/error';
import { AssetBatchActions, AssetPanelStatus, BatchTextAction, notifyAssetNotice, LoadMore, contentShell, panelShell, selectedItems, stableKey, toggleSelected } from './AssetManagementShared';
import ConfirmDialog from '../ConfirmDialog';
import { publishAssetChange, subscribeAssetChanges } from '../../utils/assetManagementEvents';
import RecycleBinCard from './RecycleBinCard';
import AssetFolderGrid from './AssetFolderGrid';
import { useAssetSelectionAnchor } from './AssetFloatingToolbar';
import { groupAssetsByDate } from '../../utils/historyTimeline';

export default function RecycleBinPanel({ accountKey, api = defaultAssetManagementApi }) {
  const selectionAnchor = useAssetSelectionAnchor();
  const captureAction = useAssetAsyncScope(accountKey);
  const [detailId, setDetailId] = useState(null);
  const active = useActiveAssetSelection(detailId ? 1 : 0, () => setDetailId(null));
  const capturePreview = useAssetAsyncScope(JSON.stringify([accountKey, active]));
  const previewRequest = useRef(null);
  const [items, setItems] = useState([]);
  const [cursor, setCursor] = useState(null);
  const [selected, setSelected] = useState(new Set());
  const [loading, setLoading] = useState(true);
  const [moreLoading, setMoreLoading] = useState(false);
  const [error, setError] = useState('');
  const [moreError, setMoreError] = useState('');
  const [busy, setBusy] = useState(false);
  const [dialog, setDialog] = useState(null);
  const requestId = useRef(0);
  const chosen = useMemo(() => selectedItems(items, selected), [items, selected]);
  const timeline = useMemo(() => groupAssetsByDate(items), [items]);

  const load = useCallback(async ({ append = false, pageCursor } = {}) => {
    const id = ++requestId.current;
    if (append) setMoreLoading(true);
    else {
      setCursor(null);
      setLoading(true);
    }
    setMoreError('');
    if (!append) setError('');
    const ticket = captureAction();
    try {
      const page = await api.recycle.list({ cursor: append ? pageCursor : undefined, signal: ticket.signal });
      if (id !== requestId.current || !ticket.isCurrent()) return;
      setItems((current) => append ? [...current, ...page.items] : page.items);
      setCursor(page.next_cursor);
    } catch (requestError) {
      if (id !== requestId.current || !ticket.isCurrent()) return;
      const message = getErrorMessage(requestError, '回收站加载失败');
      append ? setMoreError(message) : setError(message);
    } finally {
      ticket.release();
      if (id === requestId.current) { setLoading(false); setMoreLoading(false); }
    }
  }, [api, captureAction]);

  // 回收历史不具备普通重签权限。签名过期后只重新读取原分页并核对批次。
  const readPreview = useCallback(async (item) => {
    previewRequest.current?.cancel();
    if (!active) return null;
    if (item.root_type !== 'history' || item.media?.expiresAt > Date.now()) return item;
    const ticket = capturePreview();
    previewRequest.current = ticket;
    const request = requestId.current;
    try {
      const page = await api.recycle.list({ cursor: item.pageCursor, signal: ticket.signal });
      if (!ticket.isCurrent() || request !== requestId.current) return null;
      const fresh = page.items.find(row => row.id === item.id && row.root_type === 'history');
      if (!fresh) { load(); return null; }
      setItems(items => items.map(row => row.id === item.id ? fresh : row));
      return fresh.available ? fresh : null;
    } catch (error) {
      if (ticket.isCurrent()) notifyAssetNotice(getErrorMessage(error, '回收站加载失败'));
      return null;
    } finally { ticket.release(); }
  }, [active, api, capturePreview, load]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- 账号变化时不能保留旧账号的回收站结果。
    setItems([]); setCursor(null); setSelected(new Set()); notifyAssetNotice(''); load();
    return () => { requestId.current += 1; };
  }, [accountKey]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => subscribeAssetChanges(({ domain }) => {
    if (domain === 'recycle') load();
  }), [load]);

  async function run(action, success) {
    const ticket = captureAction();
    setBusy(true); notifyAssetNotice('');
    try {
      const result = await action(ticket.signal);
      if (!ticket.isCurrent()) return null;
      notifyAssetNotice(success(result)); setDialog(null); return result;
    } catch (actionError) {
      if (ticket.isCurrent()) notifyAssetNotice(getErrorMessage(actionError, '操作失败，请重试')); return null;
    } finally { if (ticket.isCurrent()) setBusy(false); ticket.release(); }
  }

  async function restore(targets = chosen) {
    await applyBatch('restore', '恢复', targets);
  }

  async function purge() {
    await applyBatch('purge', '彻底删除', dialog.items);
  }

  async function applyBatch(action, verb, targets) {
    const ids = targets.map((item) => item.id);
    const result = await run(signal => api.recycle[action](ids, { signal }), (response) => {
      if (action === 'purge') return `已${verb}${response.purgedBatchCount}个批次`;
      const restored = response.items;
      const relocated = restored.filter(item => item.renamed || item.fallbackToRoot);
      if (relocated.length) return '已恢复' + restored.length + '项，实际位置为' + relocated.map(item => item.actual_path).join('、');
      if (restored.length === 1) return `已恢复至${restored[0].actual_path}`;
      return `已成功恢复${restored.length}项至原位置`;
    });
    if (result) {
      const completed = new Set(targets.map(stableKey));
      setItems(current => current.filter(item => !completed.has(stableKey(item))));
      setSelected((current) => new Set([...current].filter(key => !completed.has(key))));
      publishAssetChange('recycle');
      if (action === 'purge') publishAssetChange('storage');
      if (action === 'restore') { publishAssetChange('history', { action: 'restore' }); publishAssetChange('library'); }
    }
  }

  async function empty() {
    const result = await run(signal => api.recycle.empty({ signal }),
      response => `已清理${response.purgedBatchCount}个批次`);
    if (result) {
      setItems([]);
      setSelected(new Set());
      publishAssetChange('recycle');
      publishAssetChange('storage');
    }
  }

  return (
    <section className={panelShell} aria-label="回收站" onClickCapture={selectionAnchor.onClickCapture} onKeyDownCapture={selectionAnchor.onKeyDownCapture}>
      <div className="flex min-h-[48px] shrink-0 flex-wrap items-center gap-[24px] px-[24px] py-[8px]">
        <p className="text-[14px] leading-[24px] text-text-secondary">保存30天，超出将自动清理，<Button variant="link" disabled={!items.length || busy} onClick={() => setDialog({ type: 'empty' })} className="!inline-flex !h-auto align-baseline">立即清空</Button></p>
          <AssetBatchActions anchor={selectionAnchor.anchor} count={chosen.length} busy={busy} onClear={() => setSelected(new Set())}>
            <BatchTextAction icon={<RotateCcw size={16} />} disabled={busy} onClick={() => restore()}>恢复到原位置</BatchTextAction>
            <BatchTextAction icon={<Trash2 size={16} />} disabled={busy} dangerOnHover onClick={() => setDialog({ type: 'purge', items: chosen })}>彻底删除</BatchTextAction>
          </AssetBatchActions>
      </div>
      <AssetPanelStatus loading={loading} error={error} empty={!items.length} emptyText="回收站为空" onRetry={() => load()}>
        <div className={contentShell} style={{ paddingTop: 8 }}>
          <div className="flex flex-col gap-[16px]">
            {timeline.map((group) => (
              <section key={group.date} aria-label={group.date}>
                <h2 className="mb-[8px] flex items-center gap-[12px] text-[14px] font-normal leading-[20px] text-white/60">
                  {group.date}
                  {(() => {
                    const days = Math.min(...group.items.map((item) => Number.isFinite(item.remaining_days) ? item.remaining_days : Infinity));
                    return days >= 1 && days <= 3 ? <span className="text-text-danger">{days}天后自动清理</span> : null;
                  })()}
                </h2>
                <AssetFolderGrid>
            {group.items.map((item) => {
              const key = stableKey(item);
              return (
                <RecycleBinCard
                  key={key}
                  item={item}
                  busy={busy}
                  detailOpen={active && detailId === item.id}
                  onCloseDetail={() => setDetailId(null)}
                  onOpenDetail={async () => { if (await readPreview(item)) setDetailId(item.id); }}
                  onRefreshHistory={readPreview}
                  onRestore={() => restore([item])}
                  onPurge={() => setDialog({ type: 'purge', items: [item] })}
                  selected={selected.has(key)}
                  selectionMode={selected.size > 0}
                  onToggleSelect={() => setSelected((value) => toggleSelected(value, key))}
                />
              );
            })}
                </AssetFolderGrid>
              </section>
            ))}
          </div>
          <LoadMore cursor={cursor} loading={moreLoading} error={moreError} onLoad={() => load({ append: true, pageCursor: cursor })} />
        </div>
      </AssetPanelStatus>
      {dialog?.type === 'purge' && <ConfirmDialog title="彻底删除" manageFocus busy={busy} confirmText="彻底删除" description="彻底删除后无法恢复。已被角色、分镜、画布等位置使用的内容不受影响。" onCancel={() => setDialog(null)} onConfirm={purge} />}
      {dialog?.type === 'empty' && <ConfirmDialog title="清空回收站" manageFocus busy={busy} confirmText="确认清空" description="清空后无法恢复。已被角色、分镜、画布等位置使用的内容不受影响。" onCancel={() => setDialog(null)} onConfirm={empty} />}
    </section>
  );
}
