/** Linked text is displayed in the audio input while the execution freezes it by node identity. */
import { setCanvasSelection } from './CanvasGroups.js';

const joinText = (parts) => parts.filter((text) => text?.trim()).join('\n');

export function getCanvasAudioAuthoredText(node, entered) {
  const sync = node.data.textSync;
  if (!sync) return entered;
  if (entered === sync.prompt) return sync.base;
  if (typeof entered !== 'string') return entered;
  const linked = joinText(sync.parts.map((part) => part.text));
  if (!linked) return entered;
  if (entered === linked) return '';
  if (entered.endsWith('\n' + linked)) return entered.slice(0, -linked.length - 1);
  if (entered.startsWith(linked + '\n')) return entered.slice(linked.length + 1);
  return entered;
}

export function syncCanvasAudioText(nodes) {
  const sources = new Map(nodes.map((node) => [node.id, node]));
  let changed = false;
  const next = nodes.map((node) => {
    if (node.type !== 'audio') return node;
    const ids = node.data.textSourceIds ?? [];
    if (!ids.length && !node.data.textSync) return node;
    const base = getCanvasAudioAuthoredText(node, node.data.prompt ?? '');
    const parts = ids.flatMap((sourceId) => {
      const source = sources.get(sourceId);
      return source?.type === 'text' ? [{ sourceId, text: source.data.content ?? '' }] : [];
    });
    const prompt = joinText([base, ...parts.map((part) => part.text)]);
    const textSync = parts.length ? { base, parts, prompt } : undefined;
    if (node.data.prompt === prompt && JSON.stringify(node.data.textSync) === JSON.stringify(textSync)) return node;
    changed = true;
    return { ...node, data: { ...node.data, textSync, prompt,
      ...(prompt === node.data.prompt ? {} : {
        promptSnapshot: undefined, promptImportVersion: (node.data.promptImportVersion ?? 0) + 1,
      }),
    } };
  });
  return changed ? next : nodes;
}

export function isTextAudioConnection(nodes, connection) {
  const source = nodes.find((node) => node.id === connection.source);
  const target = nodes.find((node) => node.id === connection.target);
  return source?.type === 'text' && target?.type === 'audio'
    && (!connection.sourceHandle || connection.sourceHandle === 'text-output')
    && (!connection.targetHandle || connection.targetHandle === 'audio-input');
}

export function connectTextToAudio(nodes, connection) {
  if (!isTextAudioConnection(nodes, connection)) return nodes;
  const target = nodes.find((node) => node.id === connection.target);
  if (target.data.textSourceIds?.includes(connection.source)) return nodes;
  const connected = nodes.map((node) => node.id === target.id ? { ...node, data: {
    ...node.data, textSourceIds: [...(node.data.textSourceIds ?? []), connection.source], persistenceState: 'draft',
  } } : node);
  return setCanvasSelection(syncCanvasAudioText(connected), [target.id], true);
}

export function disconnectTextAudio(nodes, targetId, sourceId) {
  return syncCanvasAudioText(nodes.map((node) => node.id === targetId ? { ...node, data: {
    ...node.data, textSourceIds: (node.data.textSourceIds ?? []).filter((id) => sourceId != null && id !== sourceId),
  } } : node));
}

export function getTextAudioEdges(nodes) {
  const textIds = new Set(nodes.filter((node) => node.type === 'text').map((node) => node.id));
  return nodes.filter((node) => node.type === 'audio').flatMap((target) => (target.data.textSourceIds ?? [])
    .filter((source) => textIds.has(source)).map((source) => ({
      id: `audio-material:${source}:${target.id}`, source, target: target.id,
      sourceHandle: 'text-output', targetHandle: 'audio-input', style: { stroke: 'var(--color-stroke-accent)' },
    })));
}
