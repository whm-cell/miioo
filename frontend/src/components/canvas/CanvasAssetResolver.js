import { getCanvasMediaIdentity } from './CanvasDocument.js';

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
    asset_type: type,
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

function identities(node) {
  const rows = [node.data.documentMedia, node.data.canvasNodeState?.currentResult];
  for (const batch of node.data.canvasNodeState?.batches ?? []) rows.push(...batch.outputs);
  return rows.map(getCanvasMediaIdentity);
}

export async function resolveCanvasDocumentAssets(canvasId, nodes, resolve, { signal } = {}) {
  const references = nodes.flatMap(identities);
  const assetIds = [...new Set(references.flatMap(({ assetId }) => assetId ? [assetId] : []))];
  const materialIds = [...new Set(references.flatMap(({ materialId }) => materialId ? [materialId] : []))];
  if (!assetIds.length && !materialIds.length) return nodes;
  const { assets, materials } = await resolve({ canvasId, assetIds, materialIds, signal });
  const byId = new Map([
    ...assets.map((entry) => [entry.assetId, entry]),
    ...materials.map((entry) => [entry.materialId, entry]),
  ]);
  return nodes.map((node) => {
    const resultAssetViews = { ...node.data.resultAssetViews };
    for (const { assetId, materialId } of identities(node)) {
      const id = materialId ?? assetId;
      const view = byId.get(id);
      if (view) resultAssetViews[id] = { ...resultAssetViews[id], ...getCanvasAssetView(view, node.type) };
    }
    const base = node.data.asset;
    const key = base?.materialId ?? base?.asset_id;
    const asset = key && resultAssetViews[key] ? { ...base, ...resultAssetViews[key] } : base;
    return { ...node, data: { ...node.data, resultAssetViews, asset, assetUnavailable: asset?.availability === 'missing' } };
  });
}

function mergeResolvedCanvasNode(current, resolved) {
  const base = current.data.asset;
  const key = base?.materialId ?? base?.liveMaterialAssetId ?? base?.asset_id;
  const views = { ...current.data.resultAssetViews };
  for (const { assetId, materialId } of identities(current)) {
    const id = materialId ?? assetId;
    if (resolved.data.resultAssetViews?.[id]) views[id] = resolved.data.resultAssetViews[id];
  }
  const asset = key && views[key] && !current.data.canvasPendingResult?.length ? { ...base, ...views[key] } : base;
  return { ...current, data: { ...current.data, resultAssetViews: views, asset,
    assetUnavailable: asset?.availability === 'missing', transcript: current.data.canvasNodeState?.currentResult?.transcript ?? asset?.transcript ?? '',
  } };
}

export function mergeResolvedCanvasNodes(current, resolved) {
  const byId = new Map(resolved.map((node) => [node.id, node]));
  return current.map((node) => byId.has(node.id) ? mergeResolvedCanvasNode(node, byId.get(node.id)) : node);
}
