/** Compare the chosen output's frozen inputs against currently connected node versions. */
export function getCanvasUpstreamUpdates(nodes, edges) {
  const upstreamUpdatedIds = new Set(), upstreamUpdateKeys = new Map();
  const byId = new Map(nodes.map((node) => [node.id, node.data.canvasNodeState]));
  const connected = new Set(edges.map((edge) => JSON.stringify([edge.source, edge.target])));
  for (const target of nodes) {
    const changes = [];
    for (const used of target.data.canvasNodeState?.usedInputs ?? []) {
      if (!connected.has(JSON.stringify([used.nodeId, target.id]))) continue;
      const source = byId.get(used.nodeId);
      if (source && (source.outputVersion !== used.outputVersion || source.currentResultId !== used.resultId)) {
        changes.push([used.nodeId, source.outputVersion, source.currentResultId]);
      }
    }
    if (changes.length) {
      upstreamUpdatedIds.add(target.id);
      upstreamUpdateKeys.set(target.id, JSON.stringify(changes));
    }
  }
  return { upstreamUpdatedIds, upstreamUpdateKeys };
}
