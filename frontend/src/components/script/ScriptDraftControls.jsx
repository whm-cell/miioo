import { useRef, useState } from 'react';
import ConfirmDialog from '../ConfirmDialog';
import { Button, TextField } from '../ui';

function ScriptHistory({ items, selected, onSelect }) {
  if (!items.length) return <p>暂无剧本修订</p>;
  return <div className="flex min-h-0 flex-col gap-[12px]">
    <div className="max-h-[160px] overflow-auto">
      {items.map(item => <Button key={item.id} variant={selected?.id === item.id ? 'accent' : 'secondary'}
        size="small" onClick={() => onSelect(item.id)}>
        版本 {item.revision} · {new Date(item.createdAt).toLocaleString()}
      </Button>)}
    </div>
    {selected && <TextField aria-label="版本正文" multiline readOnly value={selected.text} height="192px" />}
  </div>;
}

export default function ScriptDraftControls({
  workspace, disabled, archived, receipt, onEdit, onAdopt, onRevisions, onRevision, onRestore, onDownload,
  onImportScript, onImportStoryboard,
}) {
  const [dialog, setDialog] = useState(null);
  const [draft, setDraft] = useState('');
  const [items, setItems] = useState([]);
  const [selected, setSelected] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const scriptInput = useRef(null);
  const storyboardInput = useRef(null);
  const fileChange = (event, callback) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (file) callback?.(file);
  };
  if (!workspace) return null;

  const run = async (action) => {
    setBusy(true);
    setError('');
    try { return await action(); }
    catch (cause) { setError(cause.message); }
    finally { setBusy(false); }
  };
  const openHistory = () => {
    setDialog('history');
    setItems([]);
    setSelected(null);
    void run(async () => setItems(await onRevisions()));
  };
  const canWrite = !disabled && !archived;
  const editAllowed = canWrite && workspace.stage !== 'published';
  const source = workspace.sources.find(item => item.kind === 'upload');
  return <>
    <div className="flex flex-wrap gap-[8px] self-end">
      {editAllowed && onImportScript && <>
        <Button size="small" variant="secondary" onClick={() => scriptInput.current?.click()}>上传源文档</Button>
        <input ref={scriptInput} hidden type="file" accept=".txt,.md,.docx,.pdf" onChange={event => fileChange(event, onImportScript)} />
      </>}
      {canWrite && onImportStoryboard && <>
        <Button size="small" variant="secondary" onClick={() => storyboardInput.current?.click()}>导入分镜脚本</Button>
        <input ref={storyboardInput} hidden type="file" accept=".xlsx" onChange={event => fileChange(event, onImportStoryboard)} />
      </>}
      {source && <Button size="small" variant="secondary" onClick={() => onDownload(source)}>下载源文件</Button>}
      <Button size="small" variant="secondary" disabled={disabled} onClick={openHistory}>历史版本</Button>
      {editAllowed && <Button size="small" variant="secondary" onClick={() => {
        setDraft(workspace.text);
        setError('');
        setDialog('text');
      }}>编辑整稿</Button>}
      {editAllowed && receipt?.status === 'completed' && receipt.conversationId === workspace.conversationId
        && <Button size="small" variant="secondary" onClick={() => {
          setError('');
          setDialog(receipt);
        }}>采纳最近完成的对话</Button>}
    </div>
    {dialog && <ConfirmDialog
      title={dialog === 'text' ? '编辑整稿' : dialog === 'history' ? '剧本历史版本' : '采纳这轮对话'}
      confirmText={dialog === 'history' ? '恢复此版本' : dialog === 'text' ? '保存' : '采纳'}
      confirmVariant="accent" manageFocus dialogWidth="min(640px, 92vw)" busy={busy}
      confirmDisabled={dialog === 'history' ? !canWrite || !selected : !editAllowed}
      onCancel={() => setDialog(null)}
      onConfirm={() => run(async () => {
        if (dialog === 'text') await onEdit(draft);
        else if (dialog === 'history') await onRestore(selected.id);
        else await onAdopt(dialog.requestId);
        setDialog(null);
      })}>
      {dialog === 'text' && <TextField label="整稿正文" multiline height="240px" value={draft}
        onChange={event => setDraft(event.target.value)} />}
      {dialog === 'history' && <ScriptHistory items={items} selected={selected}
        onSelect={id => run(async () => { setSelected(null); setSelected(await onRevision(id)); })} />}
      {typeof dialog === 'object' && <p>{dialog.truncation?.message || '采纳后将用这一轮的已保存正文替换整稿。'}</p>}
      {error && <p role="alert">{error}</p>}
    </ConfirmDialog>}
  </>;
}
