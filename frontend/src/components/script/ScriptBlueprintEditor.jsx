import { useState } from 'react';
import ConfirmDialog from '../ConfirmDialog';
import { Button, TextField } from '../ui';

const SCRIPT_DESIGN_FIELDS = [
  ['storySynopsis', '故事梗概', 'synopsis'], ['storyBackground', '故事背景', 'background'],
  ['worldSetting', '世界观设定', 'world'], ['coreConflict', '核心冲突', 'conflict'],
];
const subjectLabels = { character: '角色', scene: '场景', prop: '道具' };

export default function ScriptBlueprintEditor({ editor, design, busy, error, onPatch, onExtract, onClose }) {
  const { action, kind, subject } = editor;
  const designValues = Object.fromEntries(SCRIPT_DESIGN_FIELDS.map(([key, , viewKey]) => [key, design[viewKey] ?? '']));
  const [draft, setDraft] = useState(() => action === 'design' ? designValues : {
    name: subject?.name ?? '', displayRole: subject?.displayRole ?? '', description: subject?.description ?? '', instruction: '',
  });
  const change = key => event => setDraft(previous => ({ ...previous, [key]: event.target.value }));
  const blueprintTask = action === 'extract';
  const isSubject = action === 'subject';
  const title = action === 'design' ? '编辑剧本设计' : blueprintTask ? '重新梳理剧本蓝图'
    : `${subject ? '编辑' : '添加'}${subjectLabels[kind]}`;

  const save = async () => {
    let saved;
    if (blueprintTask) saved = await onExtract(draft.instruction.trim() || undefined);
    else if (isSubject) {
      const changes = { name: draft.name.trim(), displayRole: kind === 'character' ? draft.displayRole : '', description: draft.description };
      saved = await onPatch(subject ? { op: 'updateSubject', kind, name: subject.name, changes }
        : { op: 'addSubject', subject: { kind, ...changes } });
    } else saved = await onPatch({ op: 'updateDesign', changes: draft });
    if (saved) onClose();
  };

  const remove = async () => {
    if (await onPatch({ op: 'removeSubject', kind, name: subject.name })) onClose();
  };

  return (
    <ConfirmDialog title={title} confirmText={blueprintTask ? '开始梳理' : '保存'} confirmVariant="primary"
      busy={busy} confirmDisabled={isSubject && !draft.name.trim()} manageFocus onConfirm={save} onCancel={onClose}>
      {error && <div role="alert" className="truncate" title={error}>{error}</div>}
      {action === 'design' && SCRIPT_DESIGN_FIELDS.map(([key, label]) => <TextField key={key}
        label={label} value={draft[key]} onChange={change(key)} multiline height="72px" disabled={busy} />)}
      {isSubject && <>
        <TextField label="名称" value={draft.name} onChange={change('name')} disabled={busy} />
        {kind === 'character' && <TextField label="角色定位" value={draft.displayRole} onChange={change('displayRole')} disabled={busy} />}
        <TextField label="描述" value={draft.description} onChange={change('description')} multiline height="96px" disabled={busy} />
        {subject && <Button type="button" variant="secondary" disabled={busy} onClick={remove}>移除此主体</Button>}
      </>}
      {blueprintTask && <TextField label="梳理要求（选填）" value={draft.instruction} onChange={change('instruction')}
        multiline height="96px" disabled={busy} />}
    </ConfirmDialog>
  );
}
