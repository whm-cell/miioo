import { useEffect, useRef, useState } from 'react';
import { apiCreateEpisode, apiDeleteEpisode, apiGetEpisodes, apiSaveEpisodeScript, apiUpdateEpisode } from '../../api/subject.js';
import ConfirmDialog from '../ConfirmDialog';
import { Button, TextField } from '../ui';

export default function ProjectEpisodes({ projectId, episodes, archived, onChange }) {
  const [listOpen, setListOpen] = useState(false);
  const [draft, setDraft] = useState(null);
  const [deleting, setDeleting] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const lifecycle = useRef(null);
  useEffect(() => {
    const controller = new AbortController();
    lifecycle.current = controller;
    return () => controller.abort();
  }, [projectId]);
  const refresh = async signal => {
    const items = await apiGetEpisodes(projectId, { signal });
    if (!signal.aborted) onChange(items);
  };
  const run = async (action) => {
    const { signal } = lifecycle.current;
    setBusy(true);
    setError('');
    try { await action(signal); }
    catch (failure) { if (!signal.aborted) setError(failure.message); }
    finally { if (!signal.aborted) setBusy(false); }
  };
  const edit = episode => {
    setError('');
    setDraft({
      ...(episode ?? { episodeNumber: Math.max(0, ...episodes.map(item => item.episodeNumber)) + 1, title: '', summary: '', text: '' }),
      original: episode,
      requestId: crypto.randomUUID(),
      textRequestId: crypto.randomUUID(),
    });
  };
  const save = () => run(async signal => {
    const { id, requestId, textRequestId, title, episodeNumber, summary, text, original } = draft;
    const number = Number(episodeNumber);
    if (!title.trim() || !Number.isInteger(number) || number < 1 || number > 100000) throw new Error('请输入有效的集号和标题');
    const fields = { title: title.trim(), episodeNumber: number, summary };
    let current = original;
    if (!id) current = await apiCreateEpisode(projectId, { requestId, ...fields, signal });
    else if (Object.entries(fields).some(([key, value]) => original[key] !== value)) {
      current = await apiUpdateEpisode(id, { baseRevision: original.revision, ...fields, signal });
    }
    setDraft(previous => ({ ...previous, id: current.id, original: current }));
    if (text !== current.text) {
      current = await apiSaveEpisodeScript(current.id, { baseRevision: current.revision, requestId: textRequestId, text, signal });
      setDraft(previous => ({ ...previous, original: current }));
    }
    await refresh(signal);
    setDraft(null);
  });
  const remove = () => run(async signal => {
    await apiDeleteEpisode(deleting.id, { baseRevision: deleting.revision, signal });
    setDeleting(null);
    await refresh(signal);
  });
  if (archived) return null;
  return <div className="w-full max-w-[960px]">
    <Button size="small" variant="secondary" aria-expanded={listOpen} onClick={() => setListOpen(previous => !previous)}>管理正式分集</Button>
    {listOpen && <div className="mt-[8px] flex flex-col gap-[8px]">
      <Button size="small" variant="secondary" className="self-start" onClick={() => edit()}>新增分集</Button>
      {episodes.map(episode => <div key={episode.id} className="flex items-center gap-[8px]">
        <span className="grow">第 {episode.episodeNumber} 集 · {episode.title}</span>
        <Button size="small" variant="secondary" onClick={() => edit(episode)}>编辑</Button>
        <Button size="small" variant="danger" onClick={() => { setError(''); setDeleting(episode); }}>删除</Button>
      </div>)}
      {error && !draft && !deleting && <p role="alert">{error}</p>}
    </div>}
    {draft && <ConfirmDialog title={draft.id ? '编辑正式分集' : '新增正式分集'} manageFocus busy={busy}
      confirmText="保存" confirmVariant="accent" onConfirm={save} onCancel={() => setDraft(null)}>
      <div className="flex flex-col gap-[8px]">
        <TextField label="集号" inputMode="numeric" value={String(draft.episodeNumber)} onChange={event => setDraft({ ...draft, episodeNumber: event.target.value })} />
        <TextField label="标题" value={draft.title} maxLength={100} onChange={event => setDraft({ ...draft, title: event.target.value })} />
        <TextField label="摘要" multiline value={draft.summary} maxLength={3000} onChange={event => setDraft({ ...draft, summary: event.target.value })} />
        <TextField label="分集正文" multiline value={draft.text} onChange={event => setDraft({ ...draft, text: event.target.value })} />
        {error && <p role="alert">{error}</p>}
      </div>
    </ConfirmDialog>}
    {deleting && <ConfirmDialog title="删除正式分集？" busy={busy} manageFocus onConfirm={remove} onCancel={() => setDeleting(null)}>
      <p>「{deleting.title}」及其分集关联将被删除。</p>
      {error && <p role="alert">{error}</p>}
    </ConfirmDialog>}
  </div>;
}
