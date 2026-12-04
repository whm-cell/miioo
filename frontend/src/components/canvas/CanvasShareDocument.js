import { getCanvasMediaSize, prepareCanvasMediaAsset } from './CanvasMediaSize.js';
import { readCanvasDocument } from './CanvasDocument.js';
import { assertCanvasSharePrivacy } from './CanvasSharePrivacy.js';

export function safeCanvasMediaUrl(value) {
  if (typeof value !== 'string' || !value.trim() || value.startsWith('//') || value.includes('\\')) return undefined;
  try {
    const parsed = new URL(value, 'https://canvas.invalid/');
    return ['https:', 'http:'].includes(parsed.protocol) && !parsed.username && !parsed.password
      && (/^https?:/i.test(value) || value.startsWith('/')) ? value : undefined;
  } catch { return undefined; }
}

export function sharedCanvasOutputs(payload) {
  assertCanvasSharePrivacy(payload);
  const states = new Map(payload.nodeStates.map((state) => [state.nodeId, state]));
  return payload.document.records.flatMap((record) => {
    if (record.type !== 'free-canvas-node') return [];
    const state = states.get(record.id);
    const output = state?.outputs.find((item) => item.resultId === state.currentResultId);
    const content = output?.text;
    const assetId = output?.assetId ?? record.props.assetId;
    return [{ nodeId: record.id, type: record.props.nodeType, ...(content !== undefined ? { text: content } : assetId ? { assetId } : {}) }];
  });
}

export async function prepareCanvasShareMedia(graph, sign, { signal } = {}) {
  const ids = [...new Set(graph.nodes.map((node) => node.data.assetId).filter(Boolean))];
  const links = new Map();
  let index = 0;
  const read = async () => {
    while (index < ids.length) {
      const id = ids[index++];
      try {
        const view = await sign(id, signal);
        if (view.assetId === id) links.set(id, safeCanvasMediaUrl(view.url));
      } catch (error) {
        if (signal?.aborted || error.status !== 404) throw error;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(6, ids.length) }, read));
  const nodes = await Promise.all(graph.nodes.map(async (node) => {
    const { assetId, mediaType } = node.data;
    const url = links.get(assetId);
    if (!url) return node;
    const view = { assetId, asset_type: mediaType, availability: 'ready',
      url, originalUrl: url, previewUrl: url, original_url: url, preview_url: url };
    const asset = node.data.geometrySpecified ? view : await prepareCanvasMediaAsset(view);
    const size = node.data.geometrySpecified ? node.data.mediaSize : getCanvasMediaSize(asset) ?? node.data.mediaSize;
    return { ...node, data: { ...node.data, asset, mediaSize: size }, style: { ...node.style, width: size.width } };
  }));
  signal?.throwIfAborted();
  return { ...graph, nodes };
}

export function readCanvasShareDocument(payload) {
  const results = new Map(sharedCanvasOutputs(payload).map((item) => [item.nodeId, item]));
  const restored = readCanvasDocument(payload);
  const nodes = restored.nodes.map((node) => {
    if (node.type === 'canvasGroup') return { ...node, data: { ...node.data, readOnly: true } };
    const result = results.get(node.id);
    const mediaSize = { width: node.width ?? node.data.width ?? 240, height: node.height ?? node.data.height ?? 240 };
    return {
      id: node.id, type: 'shared', position: node.position,
      ...(node.parentId ? { parentId: node.parentId } : {}),
      data: { nodeType: node.type, mediaType: node.type, mediaSize,
        geometrySpecified: Number.isFinite(node.data.width) && Number.isFinite(node.data.height), assetId: result.assetId, content: result.text },
      style: { width: mediaSize.width },
    };
  });
  const edges = payload.document.businessBindings.filter((edge) => edge.enabled).map((edge) => ({
    id: edge.id, source: edge.fromId, target: edge.toId, type: 'default', style: { stroke: 'var(--color-stroke-accent)' },
  }));
  return { nodes, edges, viewport: restored.viewport };
}
