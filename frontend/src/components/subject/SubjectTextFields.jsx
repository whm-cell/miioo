/**
 * @file SubjectTextFields.jsx
 * @structure-index
 *
 * ─── 组件职责 ───────────────────────────────────────────────────────
 *   SubjectTextFields  主体编辑面板的名称、描述和提示词字段组合
 *   TextField            由 components/ui 提供的通用受控文本输入
 *
 * ─── 依赖边界 ───────────────────────────────────────────────────────
 *   只接收字段值、变更回调和失焦回调
 *   不调用 API、不读取 Store、不依赖页面组件或主体生成任务
 *
 * ─── 更新记录 ───────────────────────────────────────────────────────
 *   2026-07-15  从 SubjectPage 的 EditSubjectPanel 抽离文本字段组合
 *   2026-07-17  改为复用 components/ui/TextField，保留主体字段标签和保存回调
 *   2026-09-21  提示词增加 3000 字输入上限及现有 TextField 字数统计
 */
import TextField from '../ui/TextField';

const attributeFields = {
  character: [['role', '角色定位'], ['appearance', '外貌'], ['personality', '性格'],
    ['age', '年龄'], ['gender', '性别'], ['background', '背景']],
  scene: [['sceneType', '场景类型'], ['timeSetting', '时间设定'], ['atmosphere', '氛围']],
  prop: [['importance', '重要程度']],
};

export default function SubjectTextFields({
  kind,
  tabLabel,
  name,
  description,
  descriptionAction,
  prompt,
  attributes,
  disabled,
  onNameChange,
  onDescriptionChange,
  onPromptChange,
  onAttributeChange,
  onNameBlur,
  onDescriptionBlur,
  onPromptBlur,
}) {
  return (
    <>
      <TextField label={`${tabLabel}名称`} value={name} maxLength={100} disabled={disabled} onChange={onNameChange} onBlur={onNameBlur} />
      <div className="flex flex-col gap-[8px]">
        <TextField label="描述" value={description} multiline maxLength={3000} disabled={disabled} onChange={onDescriptionChange} onBlur={onDescriptionBlur} />
        {descriptionAction}
      </div>
      {(attributeFields[kind] ?? []).map(([key, label]) => <TextField key={key} label={label} value={attributes[key] ?? ''}
        multiline={key === 'background' || key === 'appearance'} maxLength={1000} disabled={disabled}
        onChange={event => onAttributeChange(key, event.target.value)} />)}
      <TextField label="提示词" value={prompt} multiline maxLength={3000} disabled={disabled} onChange={onPromptChange} onBlur={onPromptBlur} />
    </>
  );
}
