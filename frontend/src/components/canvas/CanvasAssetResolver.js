import { getCanvasMediaIdentity } from './CanvasDocument.js';

const readOrderByView = new WeakMap();
let nextReadOrder = 0;

export function getCanvasAssetView(entry, type) {
  const identity = getCanvasMediaIdentity(entry);
  const materialId = identity.materialId;
  if (!entry?.available) return { ...identity, asset_type: type, availability: 'missing',
    url: undefined, originalUrl: undefined, downloadUrl: undefined, thumbnailUrl: undefined,
    posterUrl: undefined, previewVideoUrl: undefined, hlsUrl: undefined,
  };
  return {
    ...identity,
    ...(materialId ? { liveMaterialAssetId: materialId, isSeedanceMaterial: true } : { asset_id: identity.assetId }),
    asset_type: type, contentType: entry.contentType, size: entry.size,
    url: entry.originalUrl,
    originalUrl: entry.originalUrl,
    downloadUrl: entry.downloadUrl,
    thumbnailUrl: entry.thumbnailUrl,
    posterUrl: entry.posterUrl,
    previewVideoUrl: entry.previewVideoUrl,
    hlsUrl: entry.hlsUrl,
    width: entry.width,
    height: entry.height,
    durationSeconds: entry.durationSeconds,
    transcript: entry.transcript,
    availability: 'ready',
    previewUnavailable: entry.previewUnavailable === true,
  };
}

const assetKey = (asset) => asset?.materialId ?? asset?.liveMaterialAssetId ?? asset?.asset_id;

export function getCanvasAssetIdentities(node, { includeHistory = false, outputs = [] } = {}) {
  const state = node.data.canvasNodeState;
  const rows = [state?.currentResult ?? node.data.documentMedia, ...outputs];
  if (includeHistory) {
    rows.push(node.data.documentMedia);
    for (const batch of state?.batches ?? []) rows.push(...batch.outputs);
  }
  return rows.map(getCanvasMediaIdentity);
}

export async function resolveCanvasDocumentAssets(canvasId, nodes, resolve, { signal, ...scope } = {}) {
  const perNode = nodes.map((node) => getCanvasAssetIdentities(node, scope));
  const references = perNode.flat();
  const assetIds = [...new Set(references.flatMap(({ assetId }) => assetId ? [assetId] : []))];
  const materialIds = [...new Set(references.flatMap(({ materialId }) => materialId ? [materialId] : []))];
  const batchOrderById = new Map();
  const onBatchStart = (batchAssetIds, batchMaterialIds) => {
    const order = ++nextReadOrder;
    for (const id of batchAssetIds) batchOrderById.set(id, order);
    for (const id of batchMaterialIds) batchOrderById.set(id, order);
  };
  const { assets, materials } = assetIds.length || materialIds.length
    ? await resolve({ canvasId, assetIds, materialIds, signal, onBatchStart }) : { assets: [], materials: [] };
  const byId = new Map([
    ...assets.map((entry) => [entry.assetId, entry]),
    ...materials.map((entry) => [entry.materialId, entry]),
  ]);
  return nodes.map((node, index) => {
    // 仅交回本次签名，迟到响应不能用请求前的缓存覆盖其他候选。
    const resultAssetViews = {};
    for (const { assetId, materialId } of perNode[index]) {
      const id = materialId ?? assetId;
      const entry = byId.get(id);
      if (!entry) continue;
      const view = getCanvasAssetView(entry, node.type);
      readOrderByView.set(view, batchOrderById.get(id));
      resultAssetViews[id] = view;
    }
    const base = node.data.asset;
    const key = assetKey(base);
    const asset = key && resultAssetViews[key] ? { ...base, ...resultAssetViews[key] } : base;
    return { ...node, data: { ...node.data, resultAssetViews, asset, assetUnavailable: asset?.availability === 'missing' } };
  });
}

export function mergeResolvedCanvasNode(current, resolved) {
  const fresh = resolved.data.resultAssetViews;
  if (!Object.keys(fresh).length) return current;
  const base = current.data.asset;
  const key = assetKey(base);
  const views = { ...current.data.resultAssetViews };
  for (const { assetId, materialId } of getCanvasAssetIdentities(current, { includeHistory: true })) {
    const id = materialId ?? assetId;
    if (!fresh[id]) continue;
    // 同一素材以包含它的签名批次发出顺序为准。
    const currentOrder = readOrderByView.get(views[id]) ?? 0;
    if ((readOrderByView.get(fresh[id]) ?? 0) >= currentOrder) views[id] = fresh[id];
  }
  const selected = key && fresh[key] && views[key] === fresh[key];
  const asset = selected && !current.data.canvasPendingResult?.length ? { ...base, ...fresh[key] } : base;
  return { ...current, data: { ...current.data, resultAssetViews: views, asset,
    assetUnavailable: asset?.availability === 'missing', transcript: current.data.canvasNodeState?.currentResult?.transcript ?? asset?.transcript ?? '',
  } };
}

export function mergeResolvedCanvasNodes(current, resolved) {
  const byId = new Map(resolved.map((node) => [node.id, node]));
  return current.map((node) => byId.has(node.id) ? mergeResolvedCanvasNode(node, byId.get(node.id)) : node);
}
