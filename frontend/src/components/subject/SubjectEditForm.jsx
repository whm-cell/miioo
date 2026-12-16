/**
 * @file SubjectEditForm.jsx
 * @structure-index
 *
 * ─── 组件职责 ───────────────────────────────────────────────────────
 *   SubjectEditForm 组合主体编辑面板左侧的文本、生成参数、参考图和生成模式
 *
 * ─── 依赖边界 ───────────────────────────────────────────────────────
 *   只接收字段值、选项和显式变更回调
 *   不调用 API、不读取 Store、不依赖页面组件或任务轮询
 *
 * ─── 更新记录 ───────────────────────────────────────────────────────
 *   2026-07-17  从 SubjectPage 的 EditSubjectPanel 抽离左侧表单组合
 * 2026-12-16 SubjectEditForm L21 向参考图入口传递当前模型格式。
 */
import RefImageField from './RefImageField';
import SubjectGenerationMode from './SubjectGenerationMode';
import SubjectGenerationOptions from './SubjectGenerationOptions';
import SubjectTextFields from './SubjectTextFields';

export default function SubjectEditForm({
  projectId,
  kind,
  tabLabel,
  attributes,
  fieldsDisabled,
  name,
  description,
  descriptionAction,
  prompt,
  imageModels,
  modelsLoading,
  selectedModel,
  selectedResolution,
  availableResolutions,
  refImageIds,
  maxRefImages, allowedInputFormats,
  genMode,
  onNameChange,
  onDescriptionChange,
  onPromptChange,
  onAttributeChange,
  onNameBlur,
  onDescriptionBlur,
  onPromptBlur,
  onModelChange,
  onResolutionChange,
  onRefImagesChange,
  referenceBusy,
  children,
  onGenModeChange,
}) {
  return (
    <div style={{ width: 'round(70%, 1px)', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '20px', paddingLeft: '24px', paddingRight: '12px', paddingTop: '8px', paddingBottom: '80px', background: '#161616', height: '100%', boxSizing: 'border-box' }}>
      <SubjectTextFields
        kind={kind}
        tabLabel={tabLabel}
        attributes={attributes}
        disabled={fieldsDisabled}
        name={name}
        description={description}
        descriptionAction={descriptionAction}
        prompt={prompt}
        onNameChange={onNameChange}
        onDescriptionChange={onDescriptionChange}
        onPromptChange={onPromptChange}
        onAttributeChange={onAttributeChange}
        onNameBlur={onNameBlur}
        onDescriptionBlur={onDescriptionBlur}
        onPromptBlur={onPromptBlur}
      />

      <SubjectGenerationOptions
        imageModels={imageModels}
        modelsLoading={modelsLoading}
        selectedModel={selectedModel}
        selectedResolution={selectedResolution}
        availableResolutions={availableResolutions}
        onModelChange={onModelChange}
        onResolutionChange={onResolutionChange}
      />

      <RefImageField
        maxImages={maxRefImages} allowedInputFormats={allowedInputFormats}
        projectId={projectId}
        refImageIds={refImageIds}
        onRefImagesChange={onRefImagesChange}
        busy={referenceBusy}
      />

      {children}

      <SubjectGenerationMode value={genMode} onChange={onGenModeChange} />
    </div>
  );
}
