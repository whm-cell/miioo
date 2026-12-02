import { useCallback, useEffect, useRef, useState } from 'react';
import { apiListAssetHistory, resolveAssets } from '../../api/assets.js';
import { apiGetWorkbenchAudioRecord, apiListWorkbenchAudioRecords } from '../../api/creation.js';
import { apiGetLiveMaterialAsset } from '../../api/liveMaterials.js';
import { apiGetAudioVoice } from '../../api/voices.js';
import { getAuthRequestSignal } from '../../api/request.js';
import { groupWorkbenchHistory, restoreWorkbenchSnapshot, toWorkbenchCard } from '../../utils/WorkbenchHistory.js';
import useAssetCursor from '../assets/useAssetCursor';

export function useWorkbenchHistory({ userId, mediaType, report }) {
  const [revision, setRevision] = useState(0);
  const [suppressed, setSuppressed] = useState({ ids: new Set(), untilRevision: 0 });
  const [prefill, setPrefill] = useState(null);
  const [loadingPrefill, setLoadingPrefill] = useState(false);
  const prefillRequest = useRef(null);
  const publishTimer = useRef(null);
  const wantPublished = useRef(new Map());
  const records = useRef(new Map());
  const nextAudioRecord = useRef(undefined);
  const refresh = useCallback(() => setRevision(value => value + 1), []);
  const read = useCallback(async ({ cursor, signal }) => {
    const result = await apiListAssetHistory({ source: 'workbench', mediaType, cursor, limit: 20, signal });
    const assetIds = [...new Set(result.items.filter(item => item.available).map(item => item.assetId))];
    if (!assetIds.length) return { ...result, context: { revision } };
    const { assets } = await resolveAssets({ assetIds, signal });
    const previews = new Map(assets.map(item => [item.assetId, item]));
    return {
      ...result,
      context: { revision },
      items: result.items.map(item => {
        const preview = previews.get(item.assetId);
        return preview?.available ? { ...item, preview: { ...item.preview, ...preview } } : { ...item, preview: null, available: false };
      }),
    };
  }, [mediaType, revision]);
  const page = useAssetCursor(read, { active: Boolean(userId), revision, queryKey: mediaType });
  const groups = groupWorkbenchHistory(page.items.filter(item => page.context?.revision >= suppressed.untilRevision || !suppressed.ids.has(item.historyId)))
    .map(group => ({ taskId: group.taskId, outputs: group.outputs.map(toWorkbenchCard) }));
  const cards = groups.flatMap(group => group.outputs);

  useEffect(() => {
    if (mediaType !== 'audio' || !userId) return;
    const controller = new AbortController();
    const signal = getAuthRequestSignal(controller.signal);
    apiListWorkbenchAudioRecords({ limit: 100, signal }).then(page => {
      signal.throwIfAborted();
      for (const record of page.items) records.current.set(record.jobId, record);
      nextAudioRecord.current = page.nextCursor;
    }).catch(error => { if (!signal.aborted) report('warning', error.message); });
    return () => controller.abort();
  }, [mediaType, userId, report]);

  useEffect(() => {
    const published = new Set(page.items.map(item => item.taskId));
    for (const id of wantPublished.current.keys()) {
      if (published.has(id)) wantPublished.current.delete(id);
    }
  }, [page.items]);

  useEffect(() => () => {
    clearTimeout(publishTimer.current);
    prefillRequest.current?.abort();
  }, []);

  const notifyPublished = useCallback((job, record) => {
    if (record) records.current.set(job.id, record);
    wantPublished.current.set(job.id, 0);
    const checkAgain = () => {
      for (const [id, attempts] of wantPublished.current) {
        if (attempts >= 5) wantPublished.current.delete(id);
        else wantPublished.current.set(id, attempts + 1);
      }
      if (!wantPublished.current.size) return;
      refresh();
      publishTimer.current = setTimeout(checkAgain, 4000);
    };
    clearTimeout(publishTimer.current);
    checkAgain();
  }, [refresh]);

  const beginPrefill = () => {
    prefillRequest.current?.abort();
    const controller = new AbortController();
    prefillRequest.current = controller;
    setLoadingPrefill(true);
    return getAuthRequestSignal(controller.signal);
  };
  const finishPrefill = signal => { if (!signal.aborted) setLoadingPrefill(false); };

  const reedit = async card => {
    const signal = beginPrefill();
    try {
      const next = await restoreWorkbenchSnapshot(card, { resolve: resolveAssets, getMaterial: apiGetLiveMaterialAsset, getVoice: apiGetAudioVoice, signal });
      signal.throwIfAborted();
      setPrefill({ ...next, type: card.mediaType });
      return true;
    } catch (error) { if (!signal.aborted) report('error', error.message); }
    finally { finishPrefill(signal); }
    return false;
  };

  const clearPrefill = () => {
    prefillRequest.current?.abort();
    setPrefill(null);
    setLoadingPrefill(false);
  };

  const refreshCard = async (card, signal) => {
    const { assets: [preview] } = await resolveAssets({ assetIds: [card.assetId], signal });
    if (!preview?.available) throw new Error('当前作品已不可用，请刷新历史');
    const next = toWorkbenchCard({ ...card, preview: { ...card.preview, ...preview } });
    if (card.mediaType !== 'audio') return next;
    let record = records.current.get(card.taskId);
    while (!record && nextAudioRecord.current) {
      const page = await apiListWorkbenchAudioRecords({ before: nextAudioRecord.current, limit: 100, signal });
      for (const item of page.items) records.current.set(item.jobId, item);
      nextAudioRecord.current = page.nextCursor;
      record = records.current.get(card.taskId);
    }
    if (record?.recordId) record = await apiGetWorkbenchAudioRecord(record.recordId, { signal });
    if (record) return { ...next, voiceName: record.voiceSnapshot?.name, voiceId: record.voiceRef, ...record.parameters };
    return next;
  };

  return {
    ...page, cards, groups, refresh, notifyPublished, reedit, prefill, setPrefill, clearPrefill, loadingPrefill, refreshCard,
    suppress: ids => setSuppressed(previous => ({
      ids: new Set([...(page.context?.revision >= previous.untilRevision ? [] : previous.ids), ...ids]),
      untilRevision: revision + 1,
    })),
  };
}
