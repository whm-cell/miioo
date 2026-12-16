/**
 * @file CanvasCreationPanel.jsx
 * @structure-index
 * CanvasCreationPanel L35：2026-12-16 参考格式校验、公共创作皮肤、提示词、参考栏与发送动作。
 * 2026-11-04：文本节点有上游参考时显示参考栏，保留文本输入及发送逻辑，不展示自身正文。
 * 2026-10-19：图片与视频参考卡片点击复用创作编辑器的光标引用插入。
 * 2026-09-29：图片与视频复用创作页占位提示及素材引用编辑器。
 * 2026-09-28：中文组词保留本地草稿，确认后同步；隔离画布键盘事件。
 * 2026-09-28：音频委托独立高级编辑组件，草稿由外壳持有。
 * 2026-09-28：视频支持三类参考素材，首尾帧发送仅携带前两槽图片。
 * 2026-09-28：媒体底栏替换占位，发送回调携带当前参数，未接入实际生成。
 * 2026-09-28：输入框点击不冒泡触发节点延迟选中；仅结果生成中阻止重复写入。

 * 2026-10-23：模型目录仅采用服务器可用项，失败/空目录暂停提交并保留草稿。
 * 当前定义定位：CanvasCreationPanel L35。
 * 2026-12-02 W5 发送对接单次画布执行，原状态反馈位处理原任务查询和恢复。
 * 2026-12-04 文本生成只接受可用手选或目录默认引用，缺少选择时保留草稿 L54–58。
 * 2026-12-10 文本模型选项按聚合目录的服务商分组。
 * 2026-12-12 视频创作统一使用通用提示文案 L59。
 */
import { useRef, useState } from 'react';
import { Maximize2 } from 'lucide-react';
import CanvasPromptDialog from './CanvasPromptDialog';
import CanvasMediaControls from './CanvasMediaControls';
import { ComposerSurface, Select, IconButton } from '../ui';
import { getCanvasTextModelValue } from './CanvasTextModels';
import { groupProviderModelOptions } from '../../utils/ProviderModelOptions.js';
import CreationSendButton from '../creation/CreationSendButton';
import { referenceFormatIssue } from '../../utils/MediaInputFormats.js';
import CanvasReferenceBar from './CanvasReferenceBar';
import CanvasAudioCreationPanel from './CanvasAudioCreationPanel';
import CanvasMediaPromptEditor from './CanvasMediaPromptEditor';
import { getCanvasPromptFiles } from './CanvasPromptReferences';

export default function CanvasCreationPanel({ nodeId, nodeType, prompt = '', promptSnapshot, references = [], model = '', modelState = { options: [], loading: false }, generating = false, generationError = '', executionAction, onExecutionAction, mediaControls, audioDraft, onAudioDraftChange, onModelChange, onPromptChange, onGenerate, onAddReference, onRemoveReference, expanded = false, onExpandedChange }) {
  const [submitError, setSubmitError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [focused, setFocused] = useState(false);
  const [draft, setDraft] = useState(prompt);
  const [lastPrompt, setLastPrompt] = useState(prompt);
  const [composing, setComposing] = useState(false);
  const composingRef = useRef(false);
  const mediaSnapshotRef = useRef(promptSnapshot);
  const mediaEditorRef = useRef(null);
  // 外部导入仍同步到编辑器，输入法组词期间不覆盖本地文字。
  if (lastPrompt !== prompt && !composing) {
    setLastPrompt(prompt);
    setDraft(prompt);
  }
  if (nodeType === 'audio') {
    const audioPanel = <CanvasAudioCreationPanel nodeId={nodeId} prompt={prompt} promptSnapshot={promptSnapshot} controls={mediaControls} generating={generating} generationError={generationError} executionAction={executionAction} onExecutionAction={onExecutionAction} draft={audioDraft} onDraftChange={onAudioDraftChange} onPromptChange={onPromptChange} onGenerate={onGenerate} expanded={expanded} onExpandedChange={onExpandedChange} />;
    return expanded ? <CanvasPromptDialog onClose={() => onExpandedChange?.(false)}>{audioPanel}</CanvasPromptDialog> : audioPanel;
  }
  const textNode = nodeType === 'text';
  const selectedModel = getCanvasTextModelValue(modelState.options, model, modelState.defaultModelRef);
  const c = mediaControls;
  const checkedReferences = textNode ? references : references.map(reference => {
    const formatIssue = referenceFormatIssue(reference.asset, c?.allowedInputFormats);
    return formatIssue ? { ...reference, formatIssue, label: formatIssue } : reference;
  });
  const formatIssue = checkedReferences.find(reference => reference.formatIssue)?.formatIssue;
  const modelAvailable = textNode
    ? !modelState.loading && !modelState.error && Boolean(selectedModel)
    : !formatIssue && !c?.loading && c?.options.some(option => option.value === c.model) && Boolean(c.capabilities);
  const placeholder = nodeType === 'video' ? '描述你想生成的内容' : '描述你想要创作的内容';
  const mediaParams = nodeType === 'image' ? { ratio: c?.ratio, resolution: c?.resolution, count: c?.count }
    : nodeType === 'video' ? { ratio: c?.videoRatio, resolution: c?.videoResolution, duration: c?.videoDuration, refMode: c?.refMode, soundEnabled: c?.soundEnabled }
      : { speed: c?.dubbingSpeed, pitch: c?.dubbingPitch, volume: c?.dubbingVolume };

  const mediaNode = nodeType === 'image' || nodeType === 'video';
  const hasReferences = mediaNode || (textNode && references.length > 0);
  const referenceMode = nodeType === 'video' ? c?.refMode : 'all';
  const activeReferences = referenceMode === 'text_to_video'
    ? []
    : ['first_frame', 'last_frame'].includes(referenceMode)
      ? references.filter((reference) => reference.type === 'text' || (reference.slot < 1 && reference.asset?.asset_type === 'image'))
    : referenceMode === 'start_end'
      ? references.filter((reference) => reference.type === 'text' || (reference.slot < 2 && reference.asset?.asset_type === 'image'))
      : references;
  const send = (snapshot = mediaSnapshotRef.current) => {
    if (generating || submitting || composingRef.current || !modelAvailable) return;
    setSubmitError('');
    if (expanded) setSubmitting(true);
    onGenerate?.({ nodeId, prompt: mediaNode ? snapshot?.requestText ?? draft : draft,
      ...(expanded ? { onAccepted: () => { setSubmitting(false); onExpandedChange?.(false); }, onRejected: (message) => { setSubmitting(false); setSubmitError(message); } } : {}),
      references: activeReferences, model: textNode ? selectedModel : (nodeType === 'video' ? c.requestModel : c.model),
      ...(!textNode ? { promptHTML: snapshot?.html, params: mediaParams, imageReferenceLimit: c?.imageReferenceLimit,
        capabilities: c?.capabilities, onStaleCapabilities: c?.onStaleCapabilities, generationMode: c?.refMode } : {}),
    });
  };
  const videoTextMode = nodeType === 'video' && referenceMode === 'text_to_video';
  const panel = <section className="canvas-creation-panel nodrag nowheel" data-expanded={expanded} data-references={hasReferences} data-video-text-mode={videoTextMode && !references.some((reference) => reference.type === 'text')} aria-label="节点创作输入" onClick={(event) => event.stopPropagation()} onDoubleClick={(event) => event.stopPropagation()}>
    {mediaNode && !expanded && <div className="canvas-creation-panel__expand">
      <IconButton aria-label="展开编辑" variant="link"
        className="canvas-creation-panel__expand-button" onClick={() => onExpandedChange?.(true)}>
        <Maximize2 size={18} strokeWidth={1.5} />
      </IconButton>
    </div>}
    <ComposerSurface width="100%" focused={focused} beamActive={!expanded} toolbar={<>
      {textNode ? <Select
        value={selectedModel}
        displayValue={modelState.options.find(option => option.value === selectedModel)?.label
          || (modelState.error ? '模型加载失败' : modelState.options.length ? '请选择文本模型' : '暂无可用文本模型')}
        options={groupProviderModelOptions(modelState.options)}
        loading={modelState.loading}
        width="200px"
        menuPlacement="up"
        menuAriaLabel="文本模型"
        onChange={onModelChange}
      /> : <CanvasMediaControls nodeType={nodeType} controls={mediaControls} />}
      <div className="canvas-creation-panel__actions">
        <CreationSendButton onClick={() => send()} disabled={generating || submitting || !modelAvailable} />
      </div>
    </>}>
      {hasReferences && <CanvasReferenceBar nodeType={nodeType} allowedInputFormats={c?.allowedInputFormats} references={checkedReferences} mode={referenceMode} collapsed={videoTextMode} onAdd={onAddReference} onRemove={onRemoveReference}
        insertableIds={getCanvasPromptFiles(activeReferences, nodeType, referenceMode).map((file) => file._uid)}
        onInsert={(id) => mediaEditorRef.current?.insertReference(id)} />}
      {mediaNode ? <CanvasMediaPromptEditor
        ref={mediaEditorRef}
        nodeType={nodeType} mode={referenceMode} references={activeReferences}
        model={c?.model} capabilities={c?.videoCapabilities}
        placeholder={nodeType === 'video' ? placeholder : undefined}
        prompt={prompt} snapshot={promptSnapshot} composingRef={composingRef} expanded={expanded}
        onFocusChange={setFocused} onSend={send}
        onChange={(snapshot) => {
          mediaSnapshotRef.current = snapshot;
          setDraft(snapshot.requestText);
          onPromptChange?.(snapshot.requestText, snapshot);
        }}
      /> : <textarea
        className="composer-surface__editor canvas-creation-panel__editor"
        aria-label="创作描述"
        value={draft}
        onChange={(event) => {
          setDraft(event.target.value);
          if (!composingRef.current) onPromptChange?.(event.target.value);
        }}
        onCompositionStart={() => { composingRef.current = true; setComposing(true); }}
        onCompositionEnd={(event) => {
          composingRef.current = false;
          setComposing(false);
          setDraft(event.currentTarget.value);
          onPromptChange?.(event.currentTarget.value);
        }}
        onKeyDown={(event) => event.stopPropagation()}
        onKeyUp={(event) => event.stopPropagation()}
        onFocus={() => setFocused(true)}
        onBlur={(event) => {
          setFocused(false);
          composingRef.current = false;
          setComposing(false);
          onPromptChange?.(event.currentTarget.value);
        }}
        placeholder={placeholder}
        rows={2}
      />}
    </ComposerSurface>
    {formatIssue && <p role="alert" className="text-font-size-12 text-text-danger">{formatIssue}</p>}
    {(submitError || generationError) && (onExecutionAction
      ? <button type="button" className="text-[12px] text-text-danger" onClick={onExecutionAction}>
          {executionAction === 'recover' ? '恢复原任务' : '查询原任务'} · {generationError}
        </button>
      : <p role="alert" className="text-[12px] text-text-danger">{submitError || generationError}</p>)}
  </section>;
  return expanded ? <CanvasPromptDialog onClose={() => onExpandedChange?.(false)}>{panel}</CanvasPromptDialog> : panel;
}
