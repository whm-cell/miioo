/**
 * @file CanvasGenerationHistory.jsx
 * @structure-index
 *   媒体类型、分页与错误转换       L49
 *   历史入口与画布切换             L71
 *   弹窗状态、请求代际和预览重试     L84
 *   清空分页与监听历史变化          L108
 *   加载第一页及中止旧请求          L148
 *   输出重签与预览失败处理          L186
 *   详情、下载、添加及删除          L227
 *   追加分页与分组筛选             L309
 *   弹窗、画布选择和媒体筛选         L377
 *   历史卡片与分页按钮             L421
 *   详情和删除确认                 L523
 * ─── 更新记录 ───
 *   2026-12-17 使用历史输出预览和按需重签。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { publishAssetChange, subscribeAssetChanges } from '../../utils/assetManagementEvents';
import { ArrowDownToLine, Trash2, X } from 'lucide-react';
import {
  apiDeleteCanvasGenerationHistory,
  apiListCanvasGenerationHistory,
} from '../../api/canvas';
import { apiResolveMediaAssets, apiResolveMediaDownload } from '../../api/MediaAssets';
import { downloadResolvedAsset } from '../../api/assetDownload';
import { getAuthRequestSignal, getAuthSessionGeneration, assertAuthSessionGeneration } from '../../api/request';
import CanvasLibraryDetail from '../assets/CanvasLibraryDetail';
import { canvasLibraryAudioUrl } from '../assets/CanvasLibraryItems';
import ConfirmDialog from '../ConfirmDialog';
import { showGlobalToast } from '../../stores/toastStore';
import { startDownloadFeedback } from '../../utils/downloadFeedback';
import {
  canvasGenerationFilename,
  canvasGenerationRecordKey,
  groupCanvasGenerationRecords,
  isCanvasGenerationRecordReady,
  mergeCanvasGenerationRecords,
  mergeValidatedCanvasGenerationDetail,
  sortCanvasGenerationRecords,
} from '../../utils/canvasGenerationHistoryAdapter';
import { AddToCanvasIcon, Button, Select, Tooltip } from '../ui';
import DotsLoading from '../DotsLoading';
import CanvasNodeIcon from './CanvasNodeIcon';
import generationHistoryEmptyIcon from '../../assets/generation-history-empty.svg';
import './CanvasGenerationHistory.css';

const TYPES = [{ id: 'all', label: '全部' }, { id: 'image', label: '图片' }, { id: 'video', label: '视频' }, { id: 'audio', label: '音频' }];
const TYPE_LABEL = { image: '图片', video: '视频', audio: '音频' };
const PAGE_SIZE = 50;
const PREVIEW_RETRY_LIMIT = 1;

function normalizedPage(page, deletedIds) {
  return mergeCanvasGenerationRecords(page?.items)
    .filter((record) => !record.historyId || !deletedIds.has(record.historyId));
}

function generationHistoryErrorMessage(error, fallback = '生成历史读取失败') {
  if (error?.code === 'INVALID_CURSOR') return '分页已失效，请重新加载第一页';
  switch (Number(error?.status)) {
    case 401: return '登录已过期，请重新登录';
    case 403: return '无法访问该画布的生成历史';
    case 404: return '画布或历史不存在，或无权访问';
    case 422: return '请求参数无效，请刷新后重试';
    case 500: return '生成历史服务异常，请稍后重试';
    default: return error?.message || fallback;
  }
}

export default function CanvasGenerationHistory({ open, canvasId, targetCanvasId, ...props }) {
  if (!open) return null;

  return (
    <CanvasGenerationHistoryDialog
      key={`${targetCanvasId || canvasId || ''}:${canvasId || ''}`}
      canvasId={canvasId}
      targetCanvasId={targetCanvasId}
      {...props}
    />
  );
}

function CanvasGenerationHistoryDialog({ canvasId, canvases = [], targetCanvasId, onClose, onAddToCanvas }) {
  const initialSourceId = targetCanvasId || canvasId || '';
  const [selection, setSelection] = useState({ sourceCanvasId: initialSourceId, type: 'all', retry: 0 });
  const [records, setRecords] = useState([]);
  const [cursor, setCursor] = useState(null);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState('');
  const [moreError, setMoreError] = useState('');
  const [selected, setSelected] = useState(null);
  const [busyId, setBusyId] = useState('');
  const [detailBusyId, setDetailBusyId] = useState('');
  const [pendingDelete, setPendingDelete] = useState(null);
  const [previewFailed, setPreviewFailed] = useState(() => new Set());
  const generation = useRef(0);
  const [account] = useState(getAuthSessionGeneration);
  const controller = useRef(null);
  const moreLock = useRef(false);
  const deletedIds = useRef(new Set());
  const previewAttempts = useRef(new Map());
  const previewLoading = useRef(new Set());
  const sourceCanvasId = selection.sourceCanvasId;
  const resolvedTargetCanvasId = targetCanvasId || canvasId || sourceCanvasId;

  const resetLoadedState = useCallback(({ resetDeletedIds = false } = {}) => {
    generation.current += 1;
    controller.current?.abort();
    controller.current = null;
    moreLock.current = false;
    if (resetDeletedIds) deletedIds.current.clear();
    previewAttempts.current.clear();
    previewLoading.current.clear();
    setRecords([]);
    setCursor(null);
    setLoading(false);
    setLoadingMore(false);
    setError('');
    setMoreError('');
    setSelected(null);
    setBusyId('');
    setDetailBusyId('');
    setPendingDelete(null);
    setPreviewFailed(new Set());
  }, []);

  useEffect(() => subscribeAssetChanges(({ domain, detail }) => {
    if (domain !== 'history' && domain !== 'focus') return;
    if (detail?.action === 'delete') (detail.historyIds || []).forEach((id) => deletedIds.current.add(id));
    else deletedIds.current.clear();
    moreLock.current = false;
    setLoadingMore(false);
    setSelected(null);
    setSelection((current) => ({ ...current, retry: current.retry + 1 }));
  }), []);

  const replaceRecord = useCallback((record) => {
    const key = canvasGenerationRecordKey(record);
    if (!key) return;
    setRecords((current) => sortCanvasGenerationRecords(current.map((item) => (
      canvasGenerationRecordKey(item) === key ? record : item
    ))));
    setSelected((current) => (
      current && canvasGenerationRecordKey(current) === key ? record : current
    ));
  }, []);

  useEffect(() => {
    if (!sourceCanvasId) return undefined;

    const requestGeneration = ++generation.current;
    const requestController = new AbortController();
    const signal = getAuthRequestSignal(requestController.signal);
    controller.current = requestController;
    const load = async () => {
      setLoading(true);
      try {
        assertAuthSessionGeneration(account);
        const page = await apiListCanvasGenerationHistory(sourceCanvasId, {
          targetCanvasId: resolvedTargetCanvasId,
          type: selection.type,
          limit: PAGE_SIZE,
          signal,
        });
        if (signal.aborted || requestGeneration !== generation.current) return;
        const initialRecords = normalizedPage(page, deletedIds.current);
        setRecords(initialRecords);
        setCursor(page?.next_cursor || null);
        setError('');
      } catch (loadError) {
        if (signal.aborted || requestGeneration !== generation.current || loadError.name === 'AbortError') return;
        setError(generationHistoryErrorMessage(loadError));
      } finally {
        if (!signal.aborted && requestGeneration === generation.current) setLoading(false);
      }
    };
    void load();
    return () => {
      requestController.abort();
      if (controller.current === requestController) controller.current = null;
    };
  }, [account, resolvedTargetCanvasId, selection.retry, selection.type, sourceCanvasId]);

  const refreshRecord = useCallback(async (record) => {
    if (!isCanvasGenerationRecordReady(record)) throw new Error(record?.availabilityLabel || '素材不可用');
    assertAuthSessionGeneration(account);
    const signal = getAuthRequestSignal(controller.current.signal);
    const { assets } = await apiResolveMediaAssets({ assetIds: [record.assetId] }, { signal });
    signal.throwIfAborted();
    assertAuthSessionGeneration(account);
    const detail = assets[0];
    const refreshed = mergeValidatedCanvasGenerationDetail(record, detail);
    if (!refreshed) throw new Error('生成结果详情不可用，请刷新历史后重试');
    replaceRecord(refreshed);
    setPreviewFailed((current) => {
      if (!current.has(record.assetId)) return current;
      const next = new Set(current);
      next.delete(record.assetId);
      return next;
    });
    return refreshed;
  }, [account, replaceRecord]);

  const refreshPreview = useCallback(async (record) => {
    if (!isCanvasGenerationRecordReady(record) || previewLoading.current.has(record.assetId)) return;
    const attempts = previewAttempts.current.get(record.assetId) || 0;
    if (attempts >= PREVIEW_RETRY_LIMIT) {
      setPreviewFailed((current) => new Set(current).add(record.assetId));
      return;
    }
    previewAttempts.current.set(record.assetId, attempts + 1);
    previewLoading.current.add(record.assetId);
    try {
      await refreshRecord(record);
    } catch (previewError) {
      if (previewError.name !== 'AbortError') {
        setPreviewFailed((current) => new Set(current).add(record.assetId));
        showGlobalToast(previewError.message || '预览地址已过期，无法重新读取', 'error');
      }
    } finally {
      previewLoading.current.delete(record.assetId);
    }
  }, [refreshRecord]);

  const openDetail = useCallback(async (record) => {
    if (!isCanvasGenerationRecordReady(record) || detailBusyId) return;
    setDetailBusyId(record.historyId || record.assetId);
    try {
      assertAuthSessionGeneration(account);
      const detail = record.asset.expiresAt > Date.now() ? record : await refreshRecord(record);
      setSelected(detail);
    } catch (detailError) {
      if (detailError.name !== 'AbortError') showGlobalToast(detailError.message || '历史素材详情读取失败', 'error');
    } finally {
      setDetailBusyId('');
    }
  }, [account, detailBusyId, refreshRecord]);

  const download = async (record) => {
    const actionId = record.historyId || record.assetId;
    if (busyId) return;
    setBusyId(actionId);
    const feedback = startDownloadFeedback();
    try {
      assertAuthSessionGeneration(account);
      const signal = getAuthRequestSignal(controller.current.signal);
      const source = { kind: 'generation_history', historyId: record.historyId };
      await downloadResolvedAsset(() => apiResolveMediaDownload(source, { signal }), {
        signal, filename: canvasGenerationFilename(record),
      });
      await feedback.complete('下载成功');
    } catch (downloadError) {
      await feedback.fail(downloadError.message || '下载失败，请稍后重试');
    } finally {
      setBusyId('');
    }
  };

  const add = async (record) => {
    const actionId = record.historyId || record.assetId;
    if (busyId) return;
    setBusyId(actionId);
    try {
      const refreshed = await refreshRecord(record);
      const added = await onAddToCanvas?.(refreshed.asset);
      if (!added) throw new Error('未能添加到画布，请重试');
      setSelected(null);
      onClose?.();
    } catch (addError) {
      if (addError.name !== 'AbortError') showGlobalToast(addError.message || '添加到画布失败', 'error');
    } finally {
      setBusyId('');
    }
  };

  const requestRemove = (record) => {
    if (busyId || !record?.historyId) return;
    setPendingDelete(record);
  };

  const remove = async () => {
    const record = pendingDelete;
    const actionId = record.historyId || record.assetId;
    if (busyId || !record.historyId) return;
    setBusyId(actionId);
    try {
      assertAuthSessionGeneration(account);
      await apiDeleteCanvasGenerationHistory(sourceCanvasId, record.historyId, {
        targetCanvasId: resolvedTargetCanvasId, signal: controller.current.signal,
      });
      deletedIds.current.add(record.historyId);
      setRecords((current) => current.filter((item) => item.historyId !== record.historyId));
      setSelected((current) => (
        current && current.historyId === record.historyId ? null : current
      ));
      publishAssetChange('history', { action: 'delete', historyIds: [record.historyId] });
      publishAssetChange('recycle');
      showGlobalToast('历史记录已删除', 'success');
    } catch (deleteError) {
      showGlobalToast(deleteError.message || '删除生成历史失败', 'error');
    } finally {
      setBusyId('');
      setPendingDelete(null);
    }
  };

  const loadMore = async () => {
    if (!cursor || loading || loadingMore || moreLock.current) return;
    const requestGeneration = generation.current;
    const nextCursor = cursor;
    moreLock.current = true;
    setLoadingMore(true);
    setMoreError('');
    try {
      assertAuthSessionGeneration(account);
      const signal = getAuthRequestSignal(controller.current.signal);
      const page = await apiListCanvasGenerationHistory(sourceCanvasId, {
        signal, targetCanvasId: resolvedTargetCanvasId,
        type: selection.type,
        limit: PAGE_SIZE,
        cursor: nextCursor,
      });
      if (signal.aborted || requestGeneration !== generation.current) return;
      const pageRecords = normalizedPage(page, deletedIds.current);
      setRecords((current) => mergeCanvasGenerationRecords(
        current.map(record => record.raw), pageRecords.map(record => record.raw),
      ));
      const returnedCursor = page?.next_cursor || null;
      setCursor(returnedCursor === nextCursor ? null : returnedCursor);
    } catch (moreLoadError) {
      if (requestGeneration === generation.current && moreLoadError.name !== 'AbortError') {
        if (moreLoadError?.code === 'INVALID_CURSOR') {
          setRecords([]);
          setCursor(null);
          setMoreError('');
          setSelected(null);
          showGlobalToast('分页已失效，已重新加载第一页', 'info');
          setSelection((current) => ({ ...current, retry: current.retry + 1 }));
        } else {
          setMoreError(generationHistoryErrorMessage(moreLoadError, '更多历史读取失败'));
        }
      }
    } finally {
      if (requestGeneration === generation.current) {
        moreLock.current = false;
        setLoadingMore(false);
      }
    }
  };

  const groups = useMemo(() => groupCanvasGenerationRecords(records), [records]);

  const changeSource = (value) => {
    if (sourceCanvasId === value) return;
    resetLoadedState({ resetDeletedIds: true });
    setSelection((current) => ({ ...current, sourceCanvasId: value }));
  };
  const changeType = (value) => {
    if (selection.type === value) return;
    resetLoadedState();
    setSelection((current) => ({ ...current, type: value }));
  };
  const retry = () => {
    resetLoadedState();
    setSelection((current) => ({ ...current, retry: current.retry + 1 }));
  };
  const detailEntry = selected ? {
    id: selected.assetId,
    type: 'asset',
    asset_id: selected.assetId,
    asset: selected.asset,
    taskId: selected.raw.taskId,
  } : null;

  return createPortal(
    <div className="canvas-generation-history__overlay" role="presentation" onMouseDown={(event) => {
      if (event.target === event.currentTarget && !busyId) {
        setSelected(null);
        onClose?.();
      }
    }}>
      <section className="canvas-generation-history" role="dialog" aria-modal="true" aria-label="生成历史">
        <header className="canvas-generation-history__header">
          <span>生成历史</span>
          <button type="button" aria-label="关闭生成历史" onClick={onClose}><X size={16} /></button>
        </header>
        <div className="canvas-generation-history__controls">
          <div className="canvas-generation-history__selectors">
            <Select
              value={sourceCanvasId || ''}
              displayValue={canvases.find((item) => item.id === sourceCanvasId)?.title
                || canvases.find((item) => item.id === sourceCanvasId)?.name
                || '选择画布'}
              hideTriggerBorder
              width="154px"
              menuMaxHeight="261px"
              menuAriaLabel="切换画布"
              options={canvases.map((item) => ({
                value: item.id,
                label: item.title || item.name || '未命名画布',
              }))}
              onChange={changeSource}
            />
          </div>
          <nav className="canvas-generation-history__tabs" aria-label="生成历史类型">
            {TYPES.map((item) => (
              <button
                key={item.id}
                type="button"
                aria-current={selection.type === item.id ? 'page' : undefined}
                className={selection.type === item.id ? 'is-active' : ''}
                onClick={() => changeType(item.id)}
              >
                {item.label}
              </button>
            ))}
          </nav>
        </div>
        <div className="canvas-generation-history__body">
          {loading && records.length === 0 && <div role="status" className="canvas-generation-history__state"><DotsLoading size={6} color="#2DC3E1" gap={4} /></div>}
          {!loading && error && <div className="canvas-generation-history__state"><p>{error}</p><Button variant="link" onClick={retry}>重试</Button></div>}
          {!loading && !error && records.length === 0 && (
            <div className="canvas-generation-history__state canvas-generation-history__empty">
              <img src={generationHistoryEmptyIcon} width={48} height={48} alt="" aria-hidden="true" />
              <p>暂无生成历史</p>
            </div>
          )}
          {!error && groups.map(([day, items]) => (
            <section className="canvas-generation-history__day" key={day}>
              <h3>{day}</h3>
              <div className="canvas-generation-history__grid">
                {items.map((record) => {
                  const ready = isCanvasGenerationRecordReady(record);
                  const videoPoster = record.type === 'video'
                    ? record.asset.thumbnail_url || record.asset.poster_url
                    : '';
                  const preview = (record.type === 'image' && record.asset.thumbnail_url)
                    || record.asset.preview_url
                    || record.asset.url
                    || canvasLibraryAudioUrl(record.asset);
                  const previewUnavailable = !ready || previewFailed.has(record.assetId) || !(videoPoster || preview);
                  const cardBusy = busyId === (record.historyId || record.assetId)
                    || detailBusyId === (record.historyId || record.assetId);
                  return (
                    <article
                      className={`canvas-generation-history__card${ready ? '' : ' is-unavailable'}`}
                      key={canvasGenerationRecordKey(record)}
                      onClick={() => void openDetail(record)}
                      onKeyDown={(event) => {
                        if (ready && (event.key === 'Enter' || event.key === ' ')) {
                          event.preventDefault();
                          void openDetail(record);
                        }
                      }}
                      role="button"
                      tabIndex={ready ? 0 : -1}
                      aria-disabled={!ready}
                      aria-label={ready ? `查看${TYPE_LABEL[record.type]}详情` : `${TYPE_LABEL[record.type]}不可用`}
                    >
                      {previewUnavailable ? (
                        <div className="canvas-generation-history__unavailable">
                          <span>{ready ? '预览正在更新' : record.availabilityLabel}</span>
                        </div>
                      ) : record.type === 'audio' ? (
                        <div className="canvas-generation-history__audio" aria-hidden="true">
                          <CanvasNodeIcon nodeType="audio" size={24} />
                        </div>
                      ) : videoPoster ? (
                        <img
                          src={videoPoster}
                          alt={record.asset.name || '生成视频'}
                          loading="lazy"
                          decoding="async"
                          onError={() => void refreshPreview(record)}
                        />
                      ) : record.type === 'video' ? (
                        <video
                          src={preview}
                          poster={record.asset.poster_url}
                          muted
                          preload="metadata"
                          onError={() => void refreshPreview(record)}
                        />
                      ) : (
                        <img
                          src={preview}
                          alt={record.asset.name || '生成图片'}
                          loading="lazy"
                          onError={() => void refreshPreview(record)}
                        />
                      )}
                      <div className="canvas-generation-history__actions" onClick={(event) => event.stopPropagation()}>
                        <Tooltip label="添加到画布" placement="top" offset={8}>
                          <button type="button" aria-label="添加到画布" disabled={!ready || cardBusy} onClick={() => void add(record)}><AddToCanvasIcon size={16} /></button>
                        </Tooltip>
                        <Tooltip label="下载" placement="top" offset={8}>
                          <button type="button" aria-label="下载" disabled={!ready || cardBusy} onClick={() => void download(record)}><ArrowDownToLine size={16} /></button>
                        </Tooltip>
                        <Tooltip label="删除历史记录" placement="top" offset={8}>
                          <button type="button" aria-label="删除历史记录" disabled={cardBusy || !record.historyId} onClick={() => requestRemove(record)}><Trash2 size={16} /></button>
                        </Tooltip>
                      </div>
                    </article>
                  );
                })}
              </div>
            </section>
          ))}
          {!!records.length && (
            <div className="canvas-generation-history__more">
              {moreError && <span>{moreError}</span>}
              {cursor && (
                <Button variant="secondary" loading={loadingMore} disabled={loadingMore} onClick={() => void loadMore()}>
                  {moreError ? '重新加载' : '加载更多'}
                </Button>
              )}
            </div>
          )}
        </div>
        {selected && (
          <CanvasLibraryDetail
            key={`${selected.historyId}:${selected.assetId}:${selected.asset.revision || 0}`}
            entry={detailEntry}
            historyMode
            onAddToCanvas={() => void add(selected)}
            onDownload={() => void download(selected)}
            onDelete={() => requestRemove(selected)}
            onClose={() => setSelected(null)}
          />
        )}
      </section>
      {pendingDelete && (
        <ConfirmDialog
          title="确认删除生成历史？"
          description="只会从生成历史中隐藏这条记录；对应的资产、文件和画布节点不会被删除。"
          busy={Boolean(busyId)}
          manageFocus
          confirmText={busyId ? '删除中...' : '删除历史'}
          onCancel={() => { if (!busyId) setPendingDelete(null); }}
          onConfirm={() => void remove()}
        />
      )}
    </div>,
    document.body,
  );
}
