import { createCanvasNodeResults } from './CanvasNodeResults.js';
import { getCanvasMediaIdentity } from './CanvasDocument.js';

function resultView(result, type) {
  return {
    id: result.resultId, index: result.index, type,
    ...(type === 'text' ? { content: result.text } : getCanvasMediaIdentity(result)),
  };
}

function batchView(batch, type) {
  const results = batch.outputs.map((output) => resultView(output, type)).toSorted((a, b) => a.index - b.index);
  const requestedCount = Math.max(1, ...results.map((output) => output.index + 1));
  const time = Date.parse(batch.createdAt);
  return {
    id: batch.batchId,
    source: type === 'image' && requestedCount > 1 ? 'generation' : type === 'text' ? 'edit' : 'upload',
    requestedCount, results, status: results.length === requestedCount ? 'complete' : 'partial',
    submittedAt: time, completedAt: time, taskIds: [], snapshot: { inputs: batch.usedInputs ?? [] },
  };
}

export function stageCanvasResult(node, value, asset = null, requestId = crypto.randomUUID()) {
  const next = { requestId, value, asset };
  return { ...node, data: { ...node.data,
    canvasPendingResult: [...(node.data.canvasPendingResult ?? []), next],
    ...(asset ? { asset, assetUnavailable: false } : { content: value.text }),
  } };
}

export function applyCanvasNodeState(node, state, { batches, acknowledged, asset } = {}) {
  if (!state || node?.id !== state.nodeId) return node;
  if (node.data.canvasNodeState && node.data.canvasNodeState.outputVersion > state.outputVersion) {
    return acknowledged ? applyCanvasNodeState(node, node.data.canvasNodeState, { acknowledged }) : node;
  }
  const priorBatches = node.data.canvasNodeState?.batches ?? [];
  const knownBatches = batches ?? priorBatches;
  const current = state.currentResult ?? knownBatches.flatMap((batch) => batch.outputs)
    .find((output) => output.resultId === state.currentResultId) ?? null;
  const currentId = current?.resultId ?? null;
  const projectedIdentity = current ? getCanvasMediaIdentity(current) : node.data.documentMedia ?? {};
  const mediaKey = projectedIdentity.materialId ?? projectedIdentity.assetId;
  let viewBatches = knownBatches.filter((batch) => batch.outputs.length).map((batch) => batchView(batch, node.type));
  if (current && !viewBatches.some((batch) => batch.results.some((result) => result.id === currentId))) {
    viewBatches = [...viewBatches, batchView({
      batchId: currentId, createdAt: '1970-01-01T00:00:00.000Z', outputs: [current], usedInputs: state.usedInputs,
    }, node.type)];
  }
  const nodeResults = current ? { ...createCanvasNodeResults(), batches: viewBatches,
    currentResultId: currentId, selections: [{ resultId: currentId, reason: 'select' }] } : undefined;
  const views = { ...node.data.resultAssetViews, ...(asset && mediaKey ? { [mediaKey]: asset } : {}) };
  const pending = (node.data.canvasPendingResult ?? []).filter((entry) => entry.requestId !== acknowledged);
  const draft = pending.at(-1);
  const material = projectedIdentity.materialId;
  const media = mediaKey ? { ...(views[mediaKey] ?? {}), ...projectedIdentity,
    ...(material ? { liveMaterialAssetId: material } : { asset_id: projectedIdentity.assetId }),
    asset_type: node.type,
  } : null;
  const data = {
    ...node.data,
    canvasNodeState: { ...state, currentResult: current, batches: knownBatches,
      batchesComplete: state.batchesComplete ?? node.data.canvasNodeState?.batchesComplete ?? false,
    },
    canvasPendingResult: pending,
    resultAssetViews: views,
    content: draft?.value?.text ?? current?.text ?? '',
    asset: draft?.asset ?? media,
    transcript: current?.transcript ?? media?.transcript ?? '',
    assetUnavailable: media?.availability === 'missing',
  };
  if (nodeResults) data.nodeResults = nodeResults;
  else delete data.nodeResults;
  return { ...node, data };
}

export function restoreCanvasNodeStates(nodes, states = []) {
  const byId = new Map(states.map((state) => [state.nodeId, state]));
  return nodes.map((node) => {
    const state = byId.get(node.id);
    if (!state && !node.data.documentMedia?.assetId && !node.data.documentMedia?.materialId) return node;
    return applyCanvasNodeState(node, state ?? { nodeId: node.id, outputVersion: 0, currentResult: null, usedInputs: [] });
  });
}

export function canvasNodeStateFromBatches(node, response) {
  const currentResult = response.batches.flatMap((batch) => batch.outputs)
    .find((result) => result.resultId === response.currentResultId) ?? null;
  const currentBatch = response.batches.find((batch) => batch.outputs.some((result) => result.resultId === response.currentResultId));
  return applyCanvasNodeState(node, { ...response, currentResult, usedInputs: currentBatch?.usedInputs ?? [], batchesComplete: true }, { batches: response.batches });
}
