import { useCallback, useLayoutEffect, useRef } from 'react';
import { apiCreateCanvasNodeResult, apiGetCanvasDocument, apiGetCanvasNodeResults, apiSelectCanvasNodeResult } from '../../api/canvas';
import { resolveAssets } from '../../api/AssetLibrary';
import { getAuthSessionGeneration } from '../../api/request';
import { showGlobalToast } from '../../stores/toastStore';
import { getCanvasMediaIdentity, readCanvasDocument, serializeCanvasDocument } from './CanvasDocument';
import { applyCanvasNodeState, canvasNodeStateFromBatches, restoreCanvasNodeStates } from './CanvasServerResults';
import { getCanvasAssetIdentities, mergeResolvedCanvasNode, mergeResolvedCanvasNodes, resolveCanvasDocumentAssets } from './CanvasAssetResolver';
import { stageCanvasTransferredResults } from './CanvasNodeActions';

export function canvasSaveKey(document, nodes = []) {
  return JSON.stringify([document, nodes.flatMap((node) => (node.data.canvasPendingResult ?? [])
    .map((intent) => intent.requestId))]);
}

function stabilize(value) {
  if (Array.isArray(value)) return value.map(stabilize);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, stabilize(value[key])]));
}

function stripServerTargets(document, targets) {
  return { ...document,
    records: document.records.filter((record) => !targets.has(record.id)),
    businessBindings: document.businessBindings.filter((binding) => !targets.has(binding.fromId) && !targets.has(binding.toId)),
  };
}

function graphWithServerTargets(base, remote, targets) {
  const local = readCanvasDocument(base);
  const addition = readCanvasDocument(remote).nodes.filter((node) => targets.has(node.id));
  return serializeCanvasDocument([...local.nodes, ...addition], [], local.viewport);
}

export function useCanvasServerState({ canvasId, ownerRef, importBlockingRef, getNodes, setNodes, viewport,
  ready, readOnly, onRevision, acknowledgeRef }) {
  const latest = useRef(null);
  useLayoutEffect(() => { latest.current = { viewport, ready, readOnly, onRevision }; }, [viewport, ready, readOnly, onRevision]);

  const currentOwner = useCallback(() => {
    const owner = ownerRef.current;
    if (!owner || owner.canvasId !== canvasId || owner.signal.aborted || owner.generation !== getAuthSessionGeneration()) {
      throw new DOMException('画布会话已结束', 'AbortError');
    }
    return owner;
  }, [canvasId, ownerRef]);

  const refreshMedia = useCallback(async (ids, signal, scope) => {
    const owner = currentOwner();
    const present = new Set(ids);
    const nodes = getNodes().filter((node) => present.has(node.id));
    const resolved = await resolveCanvasDocumentAssets(canvasId, nodes, resolveAssets, { ...scope, signal: signal ?? owner.signal });
    if (currentOwner() !== owner) return [];
    setNodes((existing) => mergeResolvedCanvasNodes(existing, resolved),
      { origin: 'system', record: false });
    return getNodes().filter((node) => present.has(node.id));
  }, [currentOwner, canvasId, getNodes, setNodes]);

  const loadResultBatches = useCallback(async (nodeId, signal) => {
    const owner = currentOwner();
    const response = await apiGetCanvasNodeResults(canvasId, nodeId, { signal: signal ?? owner.signal });
    if (currentOwner() !== owner) return null;
    setNodes((nodes) => nodes.map((node) => node.id === nodeId ? canvasNodeStateFromBatches(node, response) : node),
      { origin: 'system', record: false });
    return getNodes().find((node) => node.id === nodeId);
  }, [currentOwner, canvasId, setNodes, getNodes]);

  const loadResults = useCallback(async (nodeId, signal, { onSelection, ...scope } = {}) => {
    if (onSelection && !getNodes().find((node) => node.id === nodeId)?.data.canvasNodeState?.currentResultId) return null;
    if (!await loadResultBatches(nodeId, signal)) return null;
    const [node] = await refreshMedia([nodeId], signal, scope);
    return node;
  }, [getNodes, loadResultBatches, refreshMedia]);

  const saveWork = useCallback(async (owner, queue, { retry = false, title, importIds } = {}) => {
    if (currentOwner() !== owner) throw new DOMException('画布会话已结束', 'AbortError');
    if (latest.current.readOnly) return { revision: queue.revision() };
    // 读文件时还没有节点，撤销删除也会剥离暂存标记。重命名和执行在出队时统一检查导入会话。
    if (importBlockingRef?.current) throw new Error('请先完成或撤销本次画布导入');
    const nodes = getNodes();
    const document = serializeCanvasDocument(nodes, [], latest.current.viewport);
    const response = await queue.save(canvasId, queue.revision(), document, { retry, title });
    if (currentOwner() !== owner) throw new DOMException('画布会话已结束', 'AbortError');
    latest.current.onRevision(response.revision);
    // 上次导入保存中断时，已确认的结果和纯输入不会再次产生 POST。
    const touched = new Set(owner.unrefreshedImportIds);
    for (let snapshot of nodes) {
      if (queue.wasRemoved(snapshot.id)) {
        const fresh = await apiGetCanvasNodeResults(canvasId, snapshot.id, { signal: owner.signal });
        if (currentOwner() !== owner) throw new DOMException('画布会话已结束', 'AbortError');
        const restored = getNodes().find((item) => item.id === snapshot.id);
        if (!restored) continue;
        snapshot = canvasNodeStateFromBatches(stageCanvasTransferredResults(restored), fresh);
        setNodes((items) => items.map((item) => item.id === snapshot.id ? snapshot : item), { origin: 'system', record: false });
        queue.restored(snapshot.id);
      }
      for (const intent of snapshot.data.canvasPendingResult ?? []) {
        if (currentOwner() !== owner) throw new DOMException('画布会话已结束', 'AbortError');
        const node = getNodes().find((item) => item.id === snapshot.id);
        if (!node?.data.canvasPendingResult?.some((item) => item.requestId === intent.requestId)) break;
        let attempt = owner.resultIntents.get(intent.requestId);
        if (attempt?.error && !retry) throw attempt.error;
        if (!attempt) {
          attempt = { expectedOutputVersion: node.data.canvasNodeState?.outputVersion ?? 0 };
          owner.resultIntents.set(intent.requestId, attempt);
        }
        let committed;
        try {
          committed = await apiCreateCanvasNodeResult(canvasId, node.id, {
            ...intent.value, requestId: intent.requestId, expectedOutputVersion: attempt.expectedOutputVersion, signal: owner.signal,
          });
        } catch (error) {
          if (error.status === 413) {
            error.saveScope = 'node-result';
            error.nodeId = node.id;
            error.nodeLabel = node.data.label || node.id;
          }
          attempt.error = error;
          if (error.code === 'OUTPUT_VERSION_CONFLICT') {
            try {
              const fresh = await apiGetCanvasNodeResults(canvasId, node.id, { signal: owner.signal });
              attempt.expectedOutputVersion = fresh.outputVersion;
              if (currentOwner() === owner) setNodes((items) => items.map((item) => item.id === node.id ? canvasNodeStateFromBatches(item, fresh) : item),
                { origin: 'system', record: false });
            } catch (readError) {
              showGlobalToast(readError.message, 'error');
            }
          }
          throw error;
        }
        if (currentOwner() !== owner) throw new DOMException('画布会话已结束', 'AbortError');
        owner.resultIntents.delete(intent.requestId);
        // 文件导入会等待结果和纯输入媒体一起刷新。
        if (!importIds?.has(node.id)) touched.add(node.id);
        setNodes((items) => items.map((item) => item.id === node.id ? applyCanvasNodeState(item, committed, {
          batches: [...(item.data.canvasNodeState?.batches ?? []).filter((batch) => batch.batchId !== committed.batch?.batchId),
            ...(committed.batch ? [committed.batch] : [])],
          acknowledged: intent.requestId, asset: intent.asset,
        }) : item), { origin: 'system', record: false });
      }
    }
    owner.unrefreshedImportIds = undefined;
    if (touched.size) void refreshMedia([...touched], owner.signal).catch((error) => {
      if (!owner.signal.aborted) showGlobalToast(error.message, 'warning');
    });
    return { ...response, document };
  }, [currentOwner, getNodes, setNodes, canvasId, refreshMedia, importBlockingRef]);

  const persist = useCallback(async (retry = false, { title, importIds } = {}) => {
    if (!latest.current.ready) return false;
    if (latest.current.readOnly) return { readOnly: true };
    const owner = currentOwner();
    const feedback = acknowledgeRef.current;
    feedback?.start?.();
    try {
      const result = await owner.session.mutate((queue) => saveWork(owner, queue, { retry, title, importIds }));
      if (currentOwner() !== owner) return false;
      feedback?.(result.document);
      return result;
    } catch (error) {
      if (importIds) owner.unrefreshedImportIds = new Set([...(owner.unrefreshedImportIds ?? []), ...importIds]);
      if (!owner.signal.aborted) feedback?.fail?.();
      throw error;
    }
  }, [currentOwner, acknowledgeRef, saveWork]);

  const dispatch = useCallback(async (nodeId, send, { signal, expectedResultId } = {}) => {
    if (!latest.current.ready || latest.current.readOnly) throw new Error('当前画布没有可写入的会话');
    const owner = currentOwner();
    const feedback = acknowledgeRef.current;
    feedback?.start?.();
    return owner.session.mutate(async (queue) => {
      let saved;
      try { saved = await saveWork(owner, queue); }
      catch (error) { feedback?.fail?.(); throw error; }
      feedback?.(saved.document);
      signal?.throwIfAborted();
      const node = getNodes().find((item) => item.id === nodeId);
      if (!node) throw new Error('当前节点已不存在');
      if (expectedResultId !== undefined && (node.data.canvasNodeState?.currentResultId ?? null) !== expectedResultId) {
        throw new Error('源节点的当前结果已变化，请重新打开编辑');
      }
      return send({ baseRevision: queue.revision(), expectedOutputVersion: node.data.canvasNodeState?.outputVersion ?? 0 }, signal ?? owner.signal);
    });
  }, [currentOwner, getNodes, saveWork, acknowledgeRef]);

  const select = useCallback(async (nodeId, resultId) => {
    const owner = currentOwner();
    if (latest.current.readOnly || owner.selection.has(nodeId)) return;
    const node = getNodes().find((item) => item.id === nodeId);
    if (!node?.data.canvasNodeState || node.data.canvasNodeState.currentResultId === resultId || node.data.canvasPendingResult?.length
      || node.data.generating || node.data.submissionLocked) return;
    owner.selection.add(nodeId);
    const patch = (data) => {
      if (!owner.signal.aborted) setNodes((nodes) => nodes.map((item) => item.id === nodeId
        ? { ...item, data: { ...item.data, ...data } } : item), { origin: 'system', record: false });
    };
    patch({ selectionPending: true, selectionError: '' });
    try {
      await owner.session.mutate(async () => {
        const state = getNodes().find((item) => item.id === nodeId)?.data.canvasNodeState;
        if (!state) return;
        const result = await apiSelectCanvasNodeResult(canvasId, nodeId, { expectedOutputVersion: state.outputVersion, resultId, signal: owner.signal });
        if (currentOwner() === owner) setNodes((nodes) => nodes.map((item) => item.id === nodeId ? applyCanvasNodeState(item, result) : item),
          { origin: 'system', record: false });
      });
      await refreshMedia([nodeId], owner.signal);
    } catch (error) {
      const conflict = error.code === 'OUTPUT_VERSION_CONFLICT';
      patch({ selectionError: conflict ? '当前结果已在其他窗口变化，请核对后重新选择' : error.message });
      try { await loadResults(nodeId, owner.signal, { includeHistory: conflict }); } catch (readError) {
        if (!owner.signal.aborted) showGlobalToast(readError.message, 'error');
      }
    } finally {
      owner.selection.delete(nodeId);
      patch({ selectionPending: false });
    }
  }, [currentOwner, getNodes, setNodes, canvasId, refreshMedia, loadResults]);

  const synchronize = useCallback(async (execution, signal) => {
    const targetId = execution.targetNodeId;
    if (!targetId) {
      const { nodeId, outputs } = execution;
      const source = getNodes().find((node) => node.id === nodeId);
      if (!source) return null;
      const owner = currentOwner();
      const requestSignal = signal ?? owner.signal;
      const [response, signing] = await Promise.all([
        apiGetCanvasNodeResults(canvasId, nodeId, { signal: requestSignal }),
        resolveCanvasDocumentAssets(canvasId, [source], resolveAssets, { signal: requestSignal, outputs })
          .then(([resolved]) => ({ resolved }), (error) => ({ error })),
      ]);
      requestSignal.throwIfAborted();
      if (currentOwner() !== owner) return null;
      setNodes((nodes) => nodes.map((node) => {
        if (node.id !== nodeId) return node;
        const versioned = canvasNodeStateFromBatches(node, response);
        return 'resolved' in signing ? mergeResolvedCanvasNode(versioned, signing.resolved) : versioned;
      }), { origin: 'system', record: false });
      if ('error' in signing) throw signing.error;
      const current = getNodes().find((node) => node.id === nodeId);
      if (!current) return null;
      const { materialId, assetId } = getCanvasMediaIdentity(current.data.canvasNodeState?.currentResult);
      const selectedId = materialId ?? assetId;
      const requested = getCanvasAssetIdentities(source, { outputs });
      if (selectedId && !requested.some((identity) => (identity.materialId ?? identity.assetId) === selectedId)) {
        const [hydrated] = await refreshMedia([nodeId], requestSignal);
        return hydrated;
      }
      return current;
    }
    const owner = currentOwner();
    const added = await owner.session.mutate(async (queue) => {
      const remote = await apiGetCanvasDocument(canvasId, { signal });
      if (currentOwner() !== owner) return [];
      if (queue.revision() === remote.revision) return [];
      const targets = new Set([targetId, ...getNodes().map((node) => node.data.canvasExecution?.targetNodeId).filter(Boolean)]);
      const base = queue.savedDocument();
      for (const record of base.records) targets.delete(record.id);
      if (JSON.stringify(stabilize(stripServerTargets(remote.document, targets))) !== JSON.stringify(stabilize(base))) {
        throw Object.assign(new Error('画布与其他窗口的修改发生冲突，请保留草稿并重新打开核对编辑结果'), { status: 409, code: 'REVISION_CONFLICT' });
      }
      const restored = readCanvasDocument(remote);
      const nodes = restoreCanvasNodeStates(restored.nodes.filter((node) => targets.has(node.id)), remote.nodeStates);
      const projection = graphWithServerTargets(base, remote.document, targets);
      queue.accept(remote.revision, projection, remote.document);
      latest.current.onRevision(remote.revision);
      acknowledgeRef.current?.(projection);
      setNodes((current) => [...current, ...nodes.filter((node) => !current.some((item) => item.id === node.id))],
        { origin: 'load', record: false });
      return nodes.map((node) => node.id);
    });
    const ids = [...new Set([...added, targetId])];
    await refreshMedia(ids, signal);
    return getNodes().find((node) => node.id === targetId);
  }, [currentOwner, canvasId, getNodes, setNodes, acknowledgeRef, refreshMedia]);

  return { persist, select, loadResultBatches, loadResults, dispatch, synchronize, refreshMedia };
}
