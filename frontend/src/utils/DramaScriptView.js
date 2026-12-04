const groupedKinds = { character: 'characters', scene: 'scenes', prop: 'props' };

export function scriptOutlineView(structure, workspaceRevision) {
  if (!structure) return null;
  const { storySynopsis, storyBackground, worldSetting, coreConflict } = structure.scriptDesign;
  const subjects = { characters: [], scenes: [], props: [] };
  for (const subject of structure.subjects) subjects[groupedKinds[subject.kind]].push(subject);
  return {
    revision: workspaceRevision,
    scriptDesign: {
      synopsis: storySynopsis, background: storyBackground, world: worldSetting, conflict: coreConflict,
    },
    subjects,
    episodes: structure.items.map(item => ({
      ...item, id: item.itemId, content: item.text,
    })),
  };
}

export function scriptHistoryView(items) {
  const messages = [];
  let assistantIndex = null;
  for (const item of items) {
    if (item.role === 'user') assistantIndex = null;
    if (item.role === 'user' || item.role === 'assistant') {
      if (item.role === 'assistant') assistantIndex = messages.length;
      messages.push({
        id: item.seq, role: item.role, content: item.text,
        status: item.interrupted ? 'interrupted' : 'completed',
      });
    } else if (item.role === 'status' && assistantIndex !== null) {
      const latest = messages[assistantIndex];
      if (item.truncation) latest.errorMessage = item.truncation.message;
      if (item.status === 'failed' || item.status === 'unknown') latest.status = 'failed';
      if (item.status === 'interrupted' || item.status === 'cancelled') latest.status = 'interrupted';
    }
  }
  return messages;
}
