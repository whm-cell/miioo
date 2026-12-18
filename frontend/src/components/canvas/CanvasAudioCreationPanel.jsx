/**
 * 音频节点高级创作编排：复用配音编辑器、音色和工具栏。
 * 草稿由常驻节点外壳持有；这里只管理菜单、焦点及编辑器 DOM，不调用生成接口。
 * 2026-09-28 底栏分为参数行与高级操作行，发送按钮位于第二行右侧。
 * 2026-09-28 发送先补选音色，再校验台词；确认音色不自动发送。

 * 2026-10-23：模型目录仅采用服务器可用项，失败/空目录暂停提交并保留草稿。
 * 当前定义定位：CanvasAudioCreationPanel L27。
 * 2026-12-02 W5 配音沿用草稿和台词编辑，上游正文由后端冻结。
 * 2026-12-12 按当前 TTS 目录核对草稿音色，工具栏仅显示画布实际提交的参数。
 * 2026-12-18 发送前复核官方音色，切换型号或音色后丢弃迟到回执。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, ComposerSurface } from '../ui';
import CreationPromptEditor from '../creation/CreationPromptEditor';
import CreationDubbingAdvancedToolbar from '../creation/CreationDubbingAdvancedToolbar';
import { CreationDubbingParams } from '../creation/CreationInputSurface';
import DubbingVoiceModal from '../creation/CreationDubbingVoiceModal';
import CreationSendButton from '../creation/CreationSendButton';
import { interjectionLabels, useCreationPromptInteraction } from '../creation/useCreationPromptInteraction';
import { canUseDubbingVoice, readUsableDubbingVoice } from '../../api/voices.js';
import CanvasMediaControls from './CanvasMediaControls';
import { readCreationDocumentText } from '../creation/CreationDocumentTextReader';

const NO_FILES = [];

export default function CanvasAudioCreationPanel({ nodeId, prompt = '', promptSnapshot, controls, generating, generationError, executionAction, onExecutionAction, draft, onDraftChange, onPromptChange, onGenerate, expanded = false, onExpandedChange }) {
  const [voiceOpen, setVoiceOpen] = useState(false);
  const paramsExpanded = expanded;
  const [feedback, setFeedback] = useState('');
  const [hasText, setHasText] = useState(Boolean(prompt.trim()));
  const [characterCount, setCharacterCount] = useState(prompt.length);
  const [prefillData] = useState(() => ({ prompt, promptHTML: promptSnapshot?.html ?? draft?.snapshot?.html }));
  const lastRequestTextRef = useRef(prompt);
  const lastHtmlRef = useRef(promptSnapshot?.html ?? draft?.snapshot?.html);
  const showToast = useCallback((_type, message) => setFeedback(message), []);
  const editor = useCreationPromptInteraction({
    files: NO_FILES, genType: 'dubbing', dubbingAdvancedEnabled: true,
    prefillVersion: 1,
    prefillData,
    showToast,
    handleFileSelect: () => setFeedback('音频创作输入区仅支持文字，请通过音色按钮选择音色'),
  });
  const { editorRef, getPromptSnapshot } = editor;
  const markers = controls.capabilities?.textMarkers;
  const voice = controls.model && canUseDubbingVoice(draft?.voice, controls.model, controls.providerId) ? draft.voice : null;
  const checking = useRef(null);
  useEffect(() => () => { checking.current?.abort(); checking.current = null; }, [controls.model, draft?.voice, generating]);
  const latest = useRef(null);
  useEffect(() => { latest.current = { onDraftChange, onPromptChange }; });

  const syncDraft = useCallback(() => {
    const snapshot = getPromptSnapshot();
    setHasText(Boolean(snapshot.requestText?.trim()));
    setCharacterCount((snapshot.text ?? '').length);
    latest.current.onDraftChange((current) => current?.snapshot?.html === snapshot.html
      ? current : { ...current, snapshot });
    if (lastRequestTextRef.current !== snapshot.requestText || lastHtmlRef.current !== snapshot.html) {
      lastRequestTextRef.current = snapshot.requestText;
      lastHtmlRef.current = snapshot.html;
      latest.current.onPromptChange?.(snapshot.requestText, snapshot);
    }
  }, [getPromptSnapshot]);

  useEffect(() => {
    const element = editorRef.current;
    const observer = new MutationObserver(syncDraft);
    observer.observe(element, { childList: true, subtree: true, characterData: true });
    let active = true;
    // 预填发生在订阅之前，首次读取等待本轮编辑器 DOM 初始化结束。
    queueMicrotask(() => { if (active) syncDraft(); });
    return () => { active = false; observer.disconnect(); };
  }, [editorRef, syncDraft]);

  const modelAvailable = !generating && !controls.loading && controls.options.some(option => option.value === controls.model);
  const send = () => {
    if (!modelAvailable) return;
    setFeedback('');
    if (!voice?.id) { setVoiceOpen(true); return; }
    const snapshot = getPromptSnapshot();
    if (!controls.model) { setFeedback('请先选择模型'); return; }
    const generate = () => onGenerate?.({ nodeId, prompt: snapshot.requestText, model: controls.model, capabilities: controls.capabilities, params: {
      speed: controls.dubbingSpeed, pitch: controls.dubbingPitch, volume: controls.dubbingVolume,
      voiceRef: voice.id,
    } });
    if (voice.modelRefs === undefined) return generate();
    if (checking.current) return;
    const controller = new AbortController();
    checking.current = controller;
    return readUsableDubbingVoice(voice.id, controls.model, controls.providerId, controller.signal)
      .then(() => { if (!controller.signal.aborted) return generate(); })
      .catch(error => { if (!controller.signal.aborted) setFeedback(error.message); })
      .finally(() => { if (checking.current === controller) checking.current = null; });
  };
  // 节点输入框有 inverse-zoom，不能直接除以画布 zoom；使用实际 DOM 缩放。
  const localPosition = (position) => {
    if (!position) return position;
    const scale = position.scale || 1;
    return { top: position.top / scale, left: position.left / scale };
  };

  return <section className="canvas-creation-panel canvas-audio-creation-panel nodrag nowheel" aria-label="音频节点创作输入" onKeyDown={(event) => event.stopPropagation()}>
    <ComposerSurface width="100%" focused={editor.focused} beamActive={!expanded} toolbar={<>
      {paramsExpanded && <div className="canvas-audio-creation-panel__advanced-row">
        <CreationDubbingAdvancedToolbar
          section="actions"
          onDocumentSelect={async (file) => {
            try {
              const text = await readCreationDocumentText(file);
              editor.restoreContent({ text: text.slice(0, 3000) });
              syncDraft();
              if (text.length > 3000) setFeedback('文件正文超过 3000 字，已保留前 3000 字');
            } catch (error) { setFeedback(error.message || '文件正文读取失败'); }
          }}
          hasTextSelection={editor.hasTextSelection}
          showEmotion={markers?.segmentedEmotion === true}
          showPause={markers?.pause === true}
          showInterjections={Boolean(markers?.interjections?.length)}
          onEmotionClick={editor.openEmotionMenu}
          onPauseClick={() => editor.openInlineMenu('pause')}
          onInterjectionClick={() => editor.openInlineMenu('interjection')}
        />
      </div>}
      <div className="canvas-audio-creation-panel__advanced-row">
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px', flex: 1, minWidth: 0 }}>
          <CanvasMediaControls nodeType="audio" controls={controls} showDubbingAdjust={false} />
          <CreationDubbingParams paramsExpanded={paramsExpanded} hideToggle={expanded} onParamsExpandedChange={(value) => { syncDraft(); onExpandedChange?.(value); }}
            speed={controls.dubbingSpeed} pitch={controls.dubbingPitch} volume={controls.dubbingVolume}
            onSpeedChange={controls.setDubbingSpeed} onPitchChange={controls.setDubbingPitch} onVolumeChange={controls.setDubbingVolume}
            promptCharacterCount={characterCount} effectSpec={null} />
        </div>
        <CreationSendButton onClick={send} disabled={!modelAvailable} />
      </div>
    </>}>
      {expanded && <div style={{ height: '32px', paddingRight: '44px', flexShrink: 0 }}>
        <Button variant="secondary" className="!shadow-none"
          style={{ height: '32px', paddingLeft: '16px', paddingRight: '16px', cursor: 'pointer' }}
          contentClassName={voice?.id ? '!text-[14px] !text-[#FFFFFFCC]' : '!text-[12px] !text-brand-main'}
          onClick={() => setVoiceOpen(true)}>{voice?.name || '选择音色'}</Button>
      </div>}
      <CreationPromptEditor
        voiceWrapGap={12}
        lineHeight="22px" placeholderText="请输入要生成的文本内容"
        editorRef={editorRef} files={NO_FILES} genType="dubbing" dubbingAdvancedEnabled
        hasContent={hasText} allowDocumentUpload={false}
        onInput={() => { editor.handleInput(); syncDraft(); }}
        onBeforeInput={editor.handleBeforeInput} onPaste={editor.handlePaste}
        onKeyDown={(event) => editor.handleKeyDown(event, send)}
        onFocus={editor.handleEditorFocus} onBlur={() => { editor.handleEditorBlur(); syncDraft(); }}
        emotionMenuPosition={markers?.segmentedEmotion ? editor.emotionMenuPosition : null} emotionMenuSelectedEmotion={editor.emotionMenuSelectedEmotion}
        onEmotionSelect={editor.applyEmotion}
        pauseMenuPosition={markers?.pause ? localPosition(editor.pauseMenuPosition) : null}
        interjectionMenuPosition={markers?.interjections?.length ? localPosition(editor.interjectionMenuPosition) : null}
        allowedInterjections={interjectionLabels(markers?.interjections)}
        onPauseSelect={(value) => editor.insertInlineTag(`#${value.replace('s', '')}#`, 'pause')}
        onPauseCustomInput={(value) => editor.insertInlineTag(`#${value}#`, 'pause')}
        onInterjectionSelect={(value) => editor.insertInlineTag(value, 'interjection')}
        voiceControl={expanded ? null : { selectionButton: true, voiceId: voice?.id, voiceName: voice?.name, onOpen: () => setVoiceOpen(true),
          onRemove: () => onDraftChange((current) => ({ ...current, voice: null })) }}
      />
    </ComposerSurface>
    {draft?.voice?.modelRefs && !voice && !controls.loading && !generating && <div role="status" className="canvas-audio-creation-panel__feedback">
      {modelAvailable ? '原音色与当前模型不匹配，请重选音色或模型。' : '原模型不可用，请重选模型。'}
    </div>}
    {(feedback || generationError) && (onExecutionAction
      ? <button type="button" className="canvas-audio-creation-panel__feedback" onClick={onExecutionAction}>
          {executionAction === 'recover' ? '恢复原任务' : '查询原任务'} · {generationError}
        </button>
      : <div role="status" className="canvas-audio-creation-panel__feedback">{feedback || generationError}</div>)}
    <DubbingVoiceModal open={voiceOpen && Boolean(controls.model)} zIndex={expanded ? 1100 : 110} onClose={() => setVoiceOpen(false)}
      currentVoice={voice?.id} modelRef={controls.model} providerId={controls.providerId} showToast={showToast}
      onDeleted={id => onDraftChange(current => current.voice?.id === id ? { ...current, voice: null } : current)}
      onConfirm={(_id, _name, _tab, _source, selected) => {
        const choice = selected.modelRefs === undefined ? selected : { ...selected, selectedModelRef: controls.model };
        onDraftChange(current => ({ ...current, voice: choice }));
        setVoiceOpen(false);
      }} />
  </section>;
}
