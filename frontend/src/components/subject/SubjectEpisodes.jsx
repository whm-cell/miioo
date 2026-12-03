import { useEffect, useRef, useState } from 'react';
import { apiGetEpisodes, apiGetSubjects, apiSetEpisodeSubjects } from '../../api/subject.js';
import Checkbox from '../Checkbox';
import ConfirmDialog from '../ConfirmDialog';

export default function SubjectEpisodes({ projectId, subjectId, onClose, onSaved }) {
  const [state, setState] = useState({ items: [], editing: {}, loading: true });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const scope = useRef(null);
  useEffect(() => {
    const controller = new AbortController();
    scope.current = controller;
    const load = async () => {
      const episodes = await apiGetEpisodes(projectId, { signal: controller.signal });
      const items = await Promise.all(episodes.map(async episode => ({
        episode,
        members: (await apiGetSubjects(projectId, { episodeId: episode.id, signal: controller.signal })).map(item => item.id),
      })));
      if (!controller.signal.aborted) setState({ items, editing: {}, loading: false });
    };
    load().catch(cause => { if (!controller.signal.aborted) setError(cause.message); });
    return () => controller.abort();
  }, [projectId]);

  const toggle = (episode, members) => setState(previous => ({
    ...previous,
    editing: { ...previous.editing, [episode.id]: !(previous.editing[episode.id] ?? members.includes(subjectId)) },
  }));

  const save = async () => {
    const signal = scope.current.signal;
    if (busy || state.loading) return;
    setBusy(true);
    setError('');
    try {
      for (const item of state.items) {
        const { id, revision } = item.episode;
        const next = state.editing[id];
        if (next === undefined || next === item.members.includes(subjectId)) continue;
        const subjectIds = next ? [...item.members, subjectId] : item.members.filter(member => member !== subjectId);
        const updated = await apiSetEpisodeSubjects(projectId, id, { baseRevision: revision, subjectIds, signal });
        setState(previous => ({ ...previous, items: previous.items.map(entry => entry.episode.id === id
          ? { episode: { ...entry.episode, revision: updated.revision }, members: updated.subjectIds } : entry) }));
      }
      await onSaved?.();
      if (!signal.aborted) onClose();
    } catch (cause) { if (!signal.aborted) setError(cause.message); }
    finally { if (!signal.aborted) setBusy(false); }
  };

  return <ConfirmDialog title="主体出现的分集" confirmText="保存" manageFocus busy={busy}
    confirmDisabled={state.loading || !state.items.length} onConfirm={save} onCancel={onClose}>
    <div className="flex max-h-[320px] flex-col gap-[8px] overflow-auto">
      {state.items.map(({ episode, members }) => <label key={episode.id} className="flex items-center gap-[8px]">
        <Checkbox checked={state.editing[episode.id] ?? members.includes(subjectId)}
          onChange={() => toggle(episode, members)} />
        第 {episode.episodeNumber} 集 · {episode.title}
      </label>)}
      {state.loading && !error && <p>正在读取正式分集</p>}
      {!state.loading && !state.items.length && <p>暂无正式分集</p>}
      {error && <p role="alert">{error}</p>}
    </div>
  </ConfirmDialog>;
}
