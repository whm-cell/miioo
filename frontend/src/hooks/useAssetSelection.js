import { useEffect, useMemo, useState } from 'react';

export function reconcileAssetSelection(selected, loadedIds) {
  const available = new Set(loadedIds);
  const current = [...selected].filter(id => available.has(id));
  return current.length === selected.size ? selected : new Set(current);
}

export function selectAllLoadedAssets(selected, loadedIds, limit) {
  if (loadedIds.length > limit) return selected;
  if (loadedIds.length && loadedIds.every(id => selected.has(id))) return new Set();
  return new Set(loadedIds);
}

export function useAssetSelection(limit, loadedIds) {
  const [batchMode, setBatchMode] = useState(false);
  const [selection, setSelection] = useState(new Set());
  const selected = useMemo(() => reconcileAssetSelection(selection, loadedIds), [selection, loadedIds]);

  useEffect(() => {
    if (selected === selection) return;
    let canceled = false;
    queueMicrotask(() => {
      if (!canceled) setSelection(previous => reconcileAssetSelection(previous, loadedIds));
    });
    return () => { canceled = true; };
  }, [loadedIds, selected, selection]);

  const toggleSelect = (id) => {
    setSelection(previous => {
      const next = new Set(reconcileAssetSelection(previous, loadedIds));
      if (next.has(id)) next.delete(id);
      else if (next.size < limit) next.add(id);
      return next;
    });
  };
  const selectAll = () => setSelection(previous => selectAllLoadedAssets(previous, loadedIds, limit));
  const exitBatch = () => {
    setBatchMode(false);
    setSelection(new Set());
  };

  return {
    batchMode, selected, toggleSelect, selectAll, exitBatch,
    enterBatch: () => setBatchMode(true),
    allSelected: loadedIds.length > 0 && loadedIds.every(id => selected.has(id)),
    selectAllDisabled: loadedIds.length > limit,
  };
}
