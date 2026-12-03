import { useEffect, useState } from 'react';
import { apiCreateUserStyle, apiDeleteUserStyle, apiGetVisualStyles, apiUpdateUserStyle } from '../../api/project.js';
import { NEW_VISUAL_STYLE_GROUPS, VISUAL_STYLE_LIST } from '../../config/visualStyles.js';
import ConfirmDialog from '../ConfirmDialog';
import { Button, Select, Tabs, TextField } from '../ui';

const PRESETS = [...new Map([
  ...VISUAL_STYLE_LIST, ...NEW_VISUAL_STYLE_GROUPS.flatMap(group => group.styles),
].map(style => [style.value, { value: style.value, label: style.label }])).values()];
const MODES = [{ value: 'apply', label: '应用风格' }, { value: 'manage', label: '管理自定义风格' }];

export default function ProjectVisualStyles({ value, onApply, disabled }) {
  const [styles, setStyles] = useState([]);
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState('apply');
  const [choice, setChoice] = useState('');
  const [freeStyle, setFreeStyle] = useState('');
  const [draft, setDraft] = useState(null);
  const [removing, setRemoving] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!open && !value.startsWith('custom:')) return;
    const controller = new AbortController();
    apiGetVisualStyles({ signal: controller.signal }).then(setStyles).catch(failure => {
      if (!controller.signal.aborted) setError(failure.message);
    });
    return () => controller.abort();
  }, [attempt, open, value]);

  const run = async action => {
    setBusy(true);
    setError('');
    try { await action(); }
    catch (failure) { setError(failure.message); }
    finally { setBusy(false); }
  };
  const save = () => run(async () => {
    const fields = { name: draft.name.trim(), profile: draft.profile };
    const updated = draft.id
      ? await apiUpdateUserStyle(draft.id, { ...fields, baseRevision: draft.revision })
      : await apiCreateUserStyle({ ...fields, requestId: draft.requestId });
    setStyles(previous => [...previous.filter(style => style.id !== updated.id), updated]);
    setDraft(null);
  });
  const remove = () => run(async () => {
    await apiDeleteUserStyle(removing.id, { baseRevision: removing.revision });
    setStyles(previous => previous.filter(style => style.id !== removing.id));
    setRemoving(null);
  });
  const selected = styles.find(style => `custom:${style.id}` === value);
  const options = [...PRESETS, ...styles.map(style => ({ value: `custom:${style.id}`, label: style.name }))];
  const nextStyle = choice || freeStyle.trim();
  const invalidDraft = draft && (!draft.name.trim() || !draft.profile.trim() || new TextEncoder().encode(draft.profile).length > 16 * 1024);
  const close = () => { setDraft(null); setRemoving(null); setOpen(false); };
  const openChooser = () => {
    const isNamedStyle = value.startsWith('custom:') || PRESETS.some(preset => preset.value === value);
    setChoice(isNamedStyle ? value : '');
    setFreeStyle(isNamedStyle ? '' : value);
    setMode('apply');
    setOpen(true);
  };
  const apply = () => run(async () => {
    if (await onApply(nextStyle) !== false) close();
  });
  return <div className="flex min-w-[160px] flex-col items-start gap-[8px]">
    {selected && <span>{selected.name}</span>}
    <Button size="small" variant="secondary" disabled={disabled} onClick={openChooser}>更换视觉风格</Button>
    {open && <ConfirmDialog title={removing ? '删除自定义风格？' : draft ? (draft.id ? '修改自定义风格' : '新增自定义风格') : '视觉风格'}
      onCancel={close} manageFocus busy={busy} showConfirm={mode === 'apply' || Boolean(draft || removing)}
      confirmDisabled={Boolean(invalidDraft) || (mode === 'apply' && (!nextStyle || Array.from(nextStyle).length > 1000))}
      confirmText={removing ? '删除' : mode === 'apply' ? '应用' : '保存'}
      onConfirm={removing ? remove : draft ? save : apply}>
      {!draft && !removing && <Tabs options={MODES} value={mode} onChange={setMode} />}
      {mode === 'apply' ? <div className="flex flex-col gap-[8px]">
        <Select label="预设或自定义风格" value={choice} options={options} onChange={next => { setChoice(next); setFreeStyle(''); }} />
        <TextField label="自由风格描述" value={freeStyle} multiline onChange={event => { setChoice(''); setFreeStyle(event.target.value); }} />
      </div> : removing ? <p>删除「{removing.name}」</p> : draft ? <>
        <TextField label="风格名称" value={draft.name} readOnly={busy} maxLength={50} onChange={event => setDraft({ ...draft, name: event.target.value })} />
        <TextField label="风格描述" value={draft.profile} readOnly={busy} multiline onChange={event => setDraft({ ...draft, profile: event.target.value })} />
      </> : <div className="flex max-h-[350px] flex-col gap-[8px] overflow-auto">
        <Button size="small" variant="secondary" onClick={() => {
          setError('');
          setDraft({ requestId: crypto.randomUUID(), name: '', profile: '' });
        }}>新增自定义风格</Button>
        {!styles.length && !error && <p>暂无自定义风格</p>}
        {styles.map(style => <div className="flex items-center gap-[8px]" key={style.id}>
          <span className="min-w-0 grow truncate">{style.name}</span>
          <Button size="small" variant="secondary" onClick={() => { setDraft(style); setError(''); }}>修改</Button>
          <Button size="small" variant="danger" onClick={() => { setRemoving(style); setError(''); }}>删除</Button>
        </div>)}
      </div>}
      {error && <p role="alert">{error} <Button size="small" variant="secondary" onClick={() => { setError(''); setAttempt(current => current + 1); }}>重新读取</Button></p>}
    </ConfirmDialog>}
  </div>;
}
