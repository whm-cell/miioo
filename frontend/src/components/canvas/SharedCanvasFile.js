import { readCanvasDocument } from './CanvasDocument.js';
import { sharedCanvasOutputs } from './CanvasShareDocument.js';
import { serializeCanvasFile } from './CanvasFile.js';

export function serializeSharedCanvasFile(payload, graph, options) {
  const outputs = new Map(sharedCanvasOutputs(payload).map((item) => [item.nodeId, item]));
  const states = new Map(payload.nodeStates.map((state) => [state.nodeId, state]));
  const assetViews = Object.fromEntries(graph.nodes.flatMap((node) => node.data.asset?.assetId ? [[node.data.asset.assetId, node.data.asset]] : []));
  const { nodes, viewport } = readCanvasDocument(payload);
  const projected = nodes.map((node) => {
    const selected = outputs.get(node.id);
    if (!selected) return node;
    const state = states.get(node.id);
    const currentResult = state.outputs.find((output) => output.resultId === state.currentResultId);
    return { ...node, data: { ...node.data, resultAssetViews: assetViews,
      canvasNodeState: { currentResult, currentResultId: state.currentResultId, batches: state.outputs.length ? [{ outputs: state.outputs }] : [], batchesComplete: true },
    } };
  });
  return serializeCanvasFile(projected, payload.title ?? '分享画布', { ...options, viewport });
}

export function downloadSharedCanvasFile(text, title) {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = Array.from(title || '分享画布').map((char) => char.charCodeAt(0) < 32 || [60, 62, 58, 34, 47, 92, 124, 63, 42].includes(char.charCodeAt(0)) ? '_' : char).join('') + '.miioo.json';
  try {
    document.body.append(link);
    link.click();
  } finally {
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}
