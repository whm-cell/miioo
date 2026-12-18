/** 创作工作台组合编辑器、当前能力表单、选材和提交前校验。 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { getAuthRequestSignal } from '../../api/request.js';
import { workbenchErrorMessage } from '../../api/creation.js';
import { canUseDubbingVoice, readUsableDubbingVoice } from '../../api/voices.js';
import { prepareWorkbenchReferences, videoReferenceParameters } from '../../api/WorkbenchReferences.js';
import {
  audioCapabilities, audioParameterIssues, imageCapabilities, imageParameterIssues, imagePayloadParameters,
  imageReferenceAllowed, validateAudioText, videoModes, videoParameterIssues, videoPayloadParameters, videoReferenceControls,
} from '../../utils/WorkbenchParameters.js';
import { mediaAccept, referenceFormatIssue } from '../../utils/MediaInputFormats.js';
import { TextButton } from '../ui';
import CreationFileCard from './CreationFileCard';
import CreationAudioFileCard from './CreationAudioFileCard';
import CreationInputSurface from './CreationInputSurface';
import { ALLOWED_AUDIO_EXTS, ALLOWED_IMAGE_EXTS, ALLOWED_VIDEO_EXTS } from './CreationFileUtils';
import { readCreationDocumentText } from './CreationDocumentTextReader';
import { captureCreationDraftScope, readCreationDraft, saveCreationDraft } from './CreationDraftStorage';
import { interjectionLabels, legacyDubbingPrompt, useCreationPromptInteraction } from './useCreationPromptInteraction';
import { selectWorkbenchModel, useWorkbenchVideoCapabilities } from './useWorkbenchModels';
import { referenceForDraft, referenceFromPicker, useWorkbenchReferences } from './useWorkbenchReferences';
import { DubbingParameterSettings, SubjectReferenceFields } from './CreationParameterOptions';

import { migrateWorkbenchDraft, resolveWorkbenchDraft } from './WorkbenchDraft.js';

const EMPTY_VALUES = {};
const INPUT_ID_FIELDS = ['prompt', 'firstFrame', 'lastFrame', 'references', 'subjects'];
const signsAs = entry => entry.assetId ?? entry._uid;
const TONE_SETTINGS = ['pitch', 'intensity', 'timbre'];

function draftReference(reference) {
  return { ...referenceForDraft(reference), file: reference.assetId ? undefined : reference.file };
}

function withoutInputFields(parameters) {
  return Object.fromEntries(Object.entries(parameters).filter(([key]) => !INPUT_ID_FIELDS.includes(key)));
}

function buildVideoPreviewParameters(references) {
  const prepared = references.map(entry => ({ ...entry, assetId: entry.materialId ? undefined : signsAs(entry) }));
  return videoReferenceParameters(prepared);
}

export default function CreationInputCard({
  genType, onGenTypeChange, onSubmit, onCancelGeneration, activeAudioJob, submitting, showToast,
  prefill, loadingPrefill, dubbingParamsExpanded, onDubbingParamsExpandedChange,
  apiConfigured, onShowNoModelNotice, cloneJobs, onRecoverClone, modelDirectory,
}) {
  const [selectedModel, setSelectedModel] = useState('');
  const [values, setValues] = useState(EMPTY_VALUES);
  const [voice, setVoice] = useState(null);
  const [voiceModalOpen, setVoiceModalOpen] = useState(false);
  const [assetPickerOpen, setAssetPickerOpen] = useState(false);
  const [frameAssetTarget, setFrameAssetTarget] = useState(null);
  const [prefillIssue, setPrefillIssue] = useState('');
  const [revision, setRevision] = useState(0);
  const [text, setText] = useState('');
  const [hydrated, setHydrated] = useState(false);
  const [draftError, setDraftError] = useState('');
  const [draftAttempt, setDraftAttempt] = useState(0);
  const [subjectName, setSubjectName] = useState('');
  const [draftScope] = useState(captureCreationDraftScope);
  const [editorPrefill, setEditorPrefill] = useState(null);
  const initialPrefill = useRef(prefill);
  const appliedPrefill = useRef(null);
  const directory = selectWorkbenchModel(modelDirectory, genType, selectedModel);
  const { model, modelRef } = directory;
  const video = useWorkbenchVideoCapabilities(genType === 'video' && model ? modelRef : null);
  const modes = videoModes(video.capability);
  const mode = modes.find(entry => entry.mode === (values.mode ?? modes[0]?.mode));
  const image = genType === 'image' ? imageCapabilities(model) : null;
  const audio = genType === 'dubbing' ? audioCapabilities(model) : null;
  const videoControls = videoReferenceControls(mode);
  const allowedInputFormats = genType === 'image' ? image?.allowedInputImageTypes : mode?.parameters.allowedInputMedia;
  const uploadExts = genType === 'image' ? ALLOWED_IMAGE_EXTS : [
    ...(videoControls.image ? ALLOWED_IMAGE_EXTS : []),
    ...(videoControls.video ? ALLOWED_VIDEO_EXTS : []),
    ...(videoControls.audio ? ALLOWED_AUDIO_EXTS : []),
  ];
  const { items: references, replace, add, addFiles, remove } = useWorkbenchReferences(genType, showToast);
  const formatIssues = new Map();
  for (const entry of references) {
    const issue = referenceFormatIssue(entry, allowedInputFormats);
    if (issue) formatIssues.set(entry._uid, issue);
  }
  const promptFiles = references.filter(entry => !entry.slot);
  const media = Object.fromEntries(references.filter(entry => entry.materialId).map(entry => [entry.materialId, entry]));
  const hasReferenceInput = genType === 'image' ? imageReferenceAllowed(image)
    : videoControls.image || videoControls.video || videoControls.audio || videoControls.certifiedImages || videoControls.certifiedVideos;
  const busy = !!submitting || loadingPrefill || !hydrated;
  const allowNext = (entries) => {
    for (const entry of entries) {
      const issue = referenceFormatIssue(entry, allowedInputFormats);
      if (issue) throw new Error(issue);
    }
    if (genType === 'image') {
      if (entries.some(entry => entry.mediaType !== 'image' || entry.materialId || entry.slot)) throw new Error('请选择图片作为参考图');
      if (entries.length > (image?.maxReferenceImages ?? 0)) {
        throw new Error('参考图数量超过当前模型上限');
      }
    } else {
      if (entries.some(entry => entry.slot && (!videoControls.frameFields.includes(entry.slot) || entry.mediaType !== 'image'))) {
        throw new Error('当前模式不支持该首尾帧');
      }
      const ordinary = entries.filter(entry => !entry.slot && !entry.materialId);
      if (ordinary.some(entry => !videoControls[entry.mediaType])) throw new Error('当前模式不支持该参考媒体');
      if (entries.length > (mode?.parameters.maxInputs ?? 0)) throw new Error('参考媒体数量超过当前模式上限');
      for (const [mediaType, limit] of [['image', 'maxImages'], ['video', 'maxVideos'], ['audio', 'maxAudios']]) {
        if (entries.filter(entry => entry.mediaType === mediaType).length > (mode?.parameters[limit] ?? 0)) {
          throw new Error('所选素材超过当前模式的对应类型上限');
        }
      }
      if (mode?.mode === 'reference_subjects') {
        if (entries.some(entry => !entry.subject || new TextEncoder().encode(entry.subject).length > 128)) {
          throw new Error('请填写主体名称，最多 128 字节');
        }
        const subjectCounts = new Map();
        entries.forEach(entry => subjectCounts.set(entry.subject, (subjectCounts.get(entry.subject) ?? 0) + 1));
        if (subjectCounts.size > mode.parameters.maxSubjects || [...subjectCounts.values()].some(count => count > mode.parameters.maxSubjectImages)) {
          throw new Error('主体参考数量超过当前模式上限');
        }
      }
    }
  };
  const withSubject = entry => mode?.mode === 'reference_subjects' && !entry.slot
    ? { ...entry, subject: entry.subject ?? subjectName.trim() } : entry;
  const addReferenceFiles = (inputs, slot = videoControls.frameFields[0]) => {
    if (slot && inputs.length > 1) return showToast('warning', '每个首尾帧只能选择一张图片');
    return mode?.mode === 'reference_subjects'
      ? addFiles(inputs, entries => allowNext(entries.map(withSubject)), undefined, withSubject)
      : addFiles(inputs, allowNext, slot);
  };

  const prompt = useCreationPromptInteraction({
    files: promptFiles, disabled: busy || Boolean(activeAudioJob), genType,
    refMode: videoControls.frameFields.length ? 'frame' : 'all', showToast,
    handleFileSelect: addReferenceFiles, removeFile: index => remove(promptFiles[index]?._uid),
    prefillVersion: revision, prefillData: editorPrefill,
    dubbingAdvancedEnabled: genType === 'dubbing', deferParameterValidation: true,
    onTextChange: setText,
  });

  const applyPrefill = useCallback(next => {
      setVoice(next.voice ?? null);
      setSelectedModel(next.modelRef ?? '');
      setValues(withoutInputFields(next.parameters ?? {}));
      setPrefillIssue(next.unavailable ?? '');
      replace(next.references ?? []);
      setEditorPrefill({ prompt: next.prompt ?? '' });
      setRevision(value => value + 1);
  }, [replace]);

  useEffect(() => {
    const controller = new AbortController();
    const signal = getAuthRequestSignal(controller.signal);
    async function restore() {
      if (initialPrefill.current && !initialPrefill.current.append) { setHydrated(true); return; }
      const draft = await readCreationDraft(genType, draftScope);
      if (signal.aborted) return;
      if (draft) {
        const next = await resolveWorkbenchDraft(migrateWorkbenchDraft(draft, genType, legacyDubbingPrompt), { signal });
        if (!signal.aborted && (!appliedPrefill.current || appliedPrefill.current.append)) applyPrefill(next);
      }
      if (!signal.aborted) setHydrated(true);
    }
    void Promise.resolve().then(restore).catch(error => {
      if (!signal.aborted) setDraftError(error.message);
    });
    return () => controller.abort();
  }, [applyPrefill, draftAttempt, draftScope, genType]);

  useEffect(() => {
    if (!prefill || (prefill.append && !hydrated) || appliedPrefill.current === prefill) return;
    let current = true;
    queueMicrotask(() => {
      if (!current) return;
      appliedPrefill.current = prefill;
      if (!prefill.append) { applyPrefill(prefill); return; }
      const slot = prefill.references[0]?.slot;
      const ids = new Set(prefill.references.map(entry => entry.assetId ?? entry.materialId));
      replace([...references.filter(entry => slot ? entry.slot !== slot : !ids.has(entry.assetId ?? entry.materialId)), ...prefill.references]);
      if (prefill.frame) {
        const nextMode = modes.find(entry => entry.mode === 'first_frame') ?? modes.find(entry => entry.mode === 'start_end');
        if (nextMode) setValues(previous => ({ ...previous, mode: nextMode.mode }));
      }
    });
    return () => { current = false; };
  }, [applyPrefill, hydrated, modes, prefill, references, replace]);

  const { getPromptSnapshot } = prompt;
  const draftSnapshot = useRef(null);
  useEffect(() => {
    if (!hydrated) return;
    const draft = {
      prompt: getPromptSnapshot().requestText ?? text, modelRef: selectedModel, parameters: values,
      references: references.map(draftReference), voiceRef: voice?.voiceRef, unavailable: prefillIssue,
    };
    draftSnapshot.current = draft;
    const timer = setTimeout(() => { void saveCreationDraft(genType, draft, draftScope); }, 250);
    return () => clearTimeout(timer);
  }, [draftScope, genType, hydrated, prefillIssue, getPromptSnapshot, references, selectedModel, text, values, voice?.voiceRef]);

  useEffect(() => () => {
    if (draftSnapshot.current) void saveCreationDraft(genType, draftSnapshot.current, draftScope);
  }, [draftScope, genType]);

  const patch = (field, value) => setValues(previous => {
    const next = { ...previous, [field]: value };
    if (value === undefined) delete next[field];
    return next;
  });
  const changeModel = next => {
    setSelectedModel(next);
    const nextModel = directory.models.find(item => item.modelRef === next);
    if (genType === 'dubbing' && voice && voice.modelRefs === undefined && !canUseDubbingVoice(voice, next, nextModel?.providerId)) setVoice(null);
    if (genType === 'image' && nextModel?.image?.parameters?.maxN === 1) patch('n', undefined);
  };
  const openPicker = (slot = null) => {
    setFrameAssetTarget(slot);
    setAssetPickerOpen(true);
  };
  const setFrame = (slot, file) => {
    if (!file) { remove(references.find(entry => entry.slot === slot)?._uid); return; }
    addReferenceFiles([file], slot);
  };
  const canAcceptAsset = asset => {
    const item = referenceFromPicker(asset, frameAssetTarget);
    if (frameAssetTarget) return !item.materialId && item.mediaType === 'image';
    if (genType === 'image') return !item.materialId && item.mediaType === 'image';
    if (item.materialId) return item.mediaType === 'image' ? videoControls.certifiedImages : item.mediaType === 'video' && videoControls.certifiedVideos;
    return videoControls[item.mediaType] === true;
  };

  const visualParameters = withoutInputFields(values);
  const settings = genType === 'video' ? {
    ...visualParameters, ...buildVideoPreviewParameters(references), mode: values.mode ?? mode?.mode,
    ...(mode?.parameters.requiresResolution && values.resolution === undefined
      ? { resolution: mode.parameters.resolutions[0] } : {}),
  } : visualParameters;
  const parameterIssues = !model ? [] : genType === 'image' ? imageParameterIssues(image, visualParameters, promptFiles.map(signsAs))
    : genType === 'video' ? videoParameterIssues(settings, mode, media)
      : audioParameterIssues(visualParameters, audio);
  const extraFrames = genType === 'video' ? references.filter(entry => entry.slot && !videoControls.frameFields.includes(entry.slot)) : [];
  const unavailable = references.filter(entry => entry.available === false);
  const mediaDirectoryUnready = genType !== 'dubbing' && (directory.loading || Boolean(directory.error));
  const forcedMissingModel = selectedModel && !model && !directory.loading && !mediaDirectoryUnready;
  const modelSelectionRequired = !model && (apiConfigured || (genType !== 'dubbing' && directory.models.length > 0));
  const invalidVoice = voice && (!model || !canUseDubbingVoice(voice, model.modelRef, model.providerId));
  const currentVoice = invalidVoice ? undefined : voice?.voiceRef;

  const send = async () => {
    if (activeAudioJob) { onCancelGeneration(activeAudioJob); return; }
    if (mediaDirectoryUnready) return;
    if (!apiConfigured && !directory.models.length) { onShowNoModelNotice?.(); return; }
    if (!model || busy || !hydrated || (genType === 'video' && (video.loading || !video.capability?.available))) return;
    const content = getPromptSnapshot();
    const promptText = genType === 'dubbing' ? content.requestText : content.text;
    const problem = prefillIssue || formatIssues.values().next().value || (unavailable.length ? '请先移除或更换不可用的参考素材' : parameterIssues[0]);
    if (problem) { showToast('warning', problem); return; }
    const type = genType === 'dubbing' ? 'audio' : genType;
    if (type === 'audio' && !currentVoice) { setVoiceModalOpen(true); return; }
    await onSubmit(type, async signal => {
      if (type === 'audio') {
        validateAudioText(promptText, audio);
        if (voice.modelRefs !== undefined) await readUsableDubbingVoice(currentVoice, modelRef, model.providerId, signal);
        return { modelRef, voiceRef: currentVoice, text: promptText, parameters: visualParameters };
      }
      if (!promptText?.trim()) throw new Error('请输入提示词');
      const prepared = await prepareWorkbenchReferences(type, type === 'image' ? promptFiles : references, { signal, allowedInputFormats });
      // Bind successfully uploaded assets to the local cards for an explicit resubmit after a capability change.
      if (!signal.aborted && prepared.some(entry => entry.file)) replace(prepared);
      if (type === 'image') return {
        modelRef, parameters: imagePayloadParameters({ ...visualParameters, prompt: promptText, imageAssetIds: prepared.map(entry => entry.assetId) }, image),
      };
      const parameters = videoPayloadParameters({
        ...visualParameters, ...videoReferenceParameters(prepared), prompt: promptText, mode: settings.mode,
        resolution: settings.resolution,
      }, mode, media);
      return { modelRef, parameters, expectedCapabilitiesVersion: video.capability.capabilitiesVersion };
    }, video.reload);
  };

  const readDocument = async file => {
    const signal = getAuthRequestSignal();
    try {
      const content = await readCreationDocumentText(file);
      if (!signal.aborted) prompt.restoreContent({ text: content });
    } catch (error) { if (!signal.aborted) showToast('error', error.message); }
  };
  const retryReferences = async () => {
    const signal = getAuthRequestSignal();
    try {
      const next = await resolveWorkbenchDraft({ references, voiceRef: voice?.voiceRef }, { signal });
      signal.throwIfAborted();
      replace(next.references);
      if (next.voice) setVoice(previous => previous === voice ? next.voice : previous);
    } catch (error) { if (!signal.aborted) showToast('error', error.message); }
  };
  const subjects = [...new Set(references.flatMap(entry => entry.subject ? [entry.subject] : []))];
  const insertSubject = () => {
    if (!subjectName.trim()) return;
    prompt.editorRef.current?.focus();
    document.execCommand('insertText', false, `[@${subjectName.trim()}]`);
  };
  const changeEffect = (key, value) => setValues(previous => {
    const voiceModify = { ...previous.voiceModify };
    if (value === undefined) delete voiceModify[key];
    else voiceModify[key] = value;
    if (Object.keys(voiceModify).length) return { ...previous, voiceModify };
    const next = { ...previous };
    delete next.voiceModify;
    return next;
  });
  const markers = audio?.textMarkers;
  const effectSpec = audio?.voiceModify?.formats.includes(values.format ?? audio.defaultFormat) ? audio.voiceModify : null;
  const dubbingParams = audio && {
    speed: values.speed, pitch: values.pitch, volume: values.volume, ranges: audio,
    onSpeedChange: value => patch('speed', value), onPitchChange: value => patch('pitch', value), onVolumeChange: value => patch('volume', value),
    paramsExpanded: dubbingParamsExpanded, onParamsExpandedChange: onDubbingParamsExpandedChange,
    promptCharacterCount: [...text].length, promptCharacterLimit: audio.textMaxCodePoints,
    hasTextSelection: prompt.hasTextSelection,
    showEmotion: markers?.segmentedEmotion === true, showPause: markers?.pause === true, showInterjections: Boolean(markers?.interjections?.length),
    onEmotionClick: prompt.openEmotionMenu, onPauseClick: () => prompt.openInlineMenu('pause'),
    onInterjectionClick: () => prompt.openInlineMenu('interjection'),
    adjustmentOptions: <DubbingParameterSettings spec={audio} values={values} patch={patch} disabled={busy} />,
    effectSpec,
    effects: {
      toneValues: Object.fromEntries(TONE_SETTINGS.map(key => [key, values.voiceModify?.[key]])),
      selectedEffects: values.voiceModify?.soundEffects ? [values.voiceModify.soundEffects] : [],
    },
    onEffectToneChange: changeEffect, onEffectToggle: chosen => changeEffect('soundEffects', chosen[0]),
  };
  const resetParameters = () => { setValues(EMPTY_VALUES); setPrefillIssue(''); };
  const modelError = directory.error || video.error;
  const chooseModelHint = genType === 'video' ? '请选择视频模型' : '请选择图片模型';
  const mediaModelLabel = model?.modelRef ?? (directory.loading ? '读取中' : directory.error ? '模型加载失败'
    : directory.models.length ? chooseModelHint : '暂无可用模型');
  const modelLabel = genType === 'dubbing' ? (model?.modelRef ?? (directory.loading ? '读取中' : '暂无可用模型')) : mediaModelLabel;
  const info = prefillIssue || (forcedMissingModel ? '模型已下架或不可用'
    : modelError || (hydrated && !directory.loading && !directory.models.length ? '暂无可用模型' : ''));
  const notices = (
    <div aria-live="polite">
      {draftError && <p className="text-text-danger">{draftError} <TextButton onClick={() => { setDraftError(''); setDraftAttempt(value => value + 1); }}>重新读取草稿</TextButton></p>}
      {(references.some(entry => entry.readError) || voice?.readError) && <p className="text-text-danger">
        草稿已保留，部分素材或音色暂时无法读取 <TextButton onClick={retryReferences}>重新读取</TextButton>
      </p>}
      {info && <p className="text-text-danger">{info} {modelError && <TextButton onClick={directory.error ? directory.retry : () => {
        void video.reload(modelRef).catch(error => {
          if (error.name !== 'AbortError') showToast('error', workbenchErrorMessage(error));
        });
      }}>重新读取</TextButton>}</p>}
      {invalidVoice && !directory.loading && !voice.readError && <p className="text-text-danger">原音色已不可用或与当前模型不匹配，请重新选择。</p>}
      {extraFrames.filter(entry => entry.available !== false).map(entry => <p key={entry._uid} className="text-text-danger">当前模式不支持此首尾帧 <TextButton onClick={() => remove(entry._uid)}>移除</TextButton></p>)}
      {[...new Set(formatIssues.values())].map(issue => <p key={issue} className="text-text-danger">{issue}</p>)}
      {unavailable.map(entry => <p key={entry._uid} className="text-text-danger">{entry.name}已失效或无法访问 <TextButton onClick={() => remove(entry._uid)}>移除</TextButton></p>)}
      {!!parameterIssues.length && (Boolean(prefill) || Object.keys(values).length > 0) && parameterIssues.map(issue =>
        <p key={issue} className="text-text-danger">{issue}</p>)}
      {(prefillIssue || parameterIssues.some(issue => issue.includes('不支持参数'))) && <TextButton onClick={resetParameters}>清除旧参数</TextButton>}
    </div>
  );

  return (
    <CreationInputSurface
      width="100%" disabled={busy} promptDisabled={busy || Boolean(activeAudioJob)} focused={prompt.focused}
      upload={{
        genType, refMode: videoControls.frameFields.length ? 'frame' : 'all',
        allowedInputFormats, formatIssues,
        hideMediaUpload: !hasReferenceInput, frameFields: videoControls.frameFields,
        firstFrameFile: references.find(entry => entry.slot === 'firstFrame'),
        lastFrameFile: references.find(entry => entry.slot === 'lastFrame'),
        onFirstChange: file => setFrame('firstFrame', file), onLastChange: file => setFrame('lastFrame', file),
        onSwap: () => replace(references.map(entry => !entry.slot ? entry : { ...entry, slot: entry.slot === 'firstFrame' ? 'lastFrame' : 'firstFrame' })),
        onFirstAssetPick: () => openPicker('firstFrame'), onLastAssetPick: () => openPicker('lastFrame'),
        onFileSelect: addReferenceFiles, onAssetPick: () => openPicker(), allowedExts: uploadExts, acceptAttr: mediaAccept(allowedInputFormats, uploadExts.join(',')),
        voiceId: currentVoice, voiceName: voice?.name ?? '原音色',
        onOpenVoiceModal: () => setVoiceModalOpen(true), onVoiceRemove: () => setVoice(null),
      }}
      prompt={{
        editorRef: prompt.editorRef, files: promptFiles, hasContent: prompt.hasContent, genType,
        refMode: videoControls.frameFields.length ? 'frame' : 'all', dubbingAdvancedEnabled: genType === 'dubbing',
        onDocumentSelect: readDocument, onInput: event => {
          prompt.handleInput(event);
          setText(getPromptSnapshot().requestText ?? '');
        },
        onBeforeInput: prompt.handleBeforeInput, onKeyDown: event => prompt.handleKeyDown(event, send),
        onPaste: prompt.handlePaste, onFocus: prompt.handleEditorFocus, onBlur: prompt.handleEditorBlur,
        mentionOpen: prompt.mentionOpen, mentionQuery: prompt.mentionQuery, mentionPos: prompt.mentionPos, mentionMenuRef: prompt.mentionMenuRef,
        mentionIndex: prompt.mentionIndex, onMentionSelect: prompt.insertMention, onMentionIndexChange: prompt.setMentionIndex,
        emotionMenuPosition: audio?.textMarkers?.segmentedEmotion ? prompt.emotionMenuPosition : null,
        emotionMenuSelectedEmotion: prompt.emotionMenuSelectedEmotion, onEmotionSelect: prompt.applyEmotion,
        pauseMenuPosition: audio?.textMarkers?.pause ? prompt.pauseMenuPosition : null, interjectionMenuPosition: audio?.textMarkers?.interjections?.length ? prompt.interjectionMenuPosition : null,
        allowedInterjections: interjectionLabels(audio?.textMarkers?.interjections),
        onPauseSelect: value => prompt.insertInlineTag(`#${value.replace('s', '')}#`, 'pause'),
        onPauseCustomInput: value => prompt.insertInlineTag(`#${value}#`, 'pause'),
        onInterjectionSelect: value => prompt.insertInlineTag(value, 'interjection'),
        placeholderText: genType !== 'dubbing' && !hasReferenceInput ? '描述你想生成的内容' : undefined,
        notice: notices,
        renderFileCard: (entry, index) => entry.available === false ? null
          : entry.mediaType === 'audio'
            ? <CreationAudioFileCard key={entry._uid} file={entry} formatIssue={formatIssues.get(entry._uid)} onRemove={() => prompt.handleRemoveFile(index)} disabled={busy} onInsert={() => prompt.insertFromCard(entry)} />
            : <CreationFileCard key={entry._uid} file={entry} formatIssue={formatIssues.get(entry._uid)} onRemove={() => prompt.handleRemoveFile(index)} disabled={busy} onInsert={() => prompt.insertFromCard(entry)} />,
      }}
      controls={{
        genType, onGenTypeChange, model: modelLabel, modelOptions: directory.options,
        onModelChange: changeModel, onBeforeModelOpen: () => {
          if (mediaDirectoryUnready) return false;
          if (!apiConfigured && !directory.models.length) { onShowNoModelNotice?.(); return false; }
          if (genType !== 'dubbing' && !directory.options.length) return false;
        },
        imageParams: image && { spec: image, values, patch },
        videoParams: genType === 'video' ? { modes, mode, values: settings, patch, hasReferences: references.length > 0 } : null,
        subjectControl: mode?.mode === 'reference_subjects' && <SubjectReferenceFields value={subjectName} onChange={setSubjectName}
          subjects={subjects} onInsert={insertSubject} disabled={busy} />,
        dubbingParams,
      }}
      send={{
        onClick: send, disabled: !activeAudioJob && (busy || formatIssues.size > 0 || !hydrated || !prompt.hasContent || mediaDirectoryUnready || modelSelectionRequired || genType === 'video' && (video.loading || !mode)),
        loading: Boolean(submitting), cancelable: Boolean(activeAudioJob && !activeAudioJob.cancelRequested),
      }}
      overlays={{
        assetPickerOpen, onAssetPickerClose: () => setAssetPickerOpen(false), frameAssetTarget,
        onFrameAssetTargetClear: () => setFrameAssetTarget(null),
        onAssetConfirm: assets => add(assets.map(asset => withSubject(referenceFromPicker(asset, frameAssetTarget))), allowNext, frameAssetTarget),
        allowedInputFormats, assetPickerAccept: genType === 'image' ? 'image' : 'all', assetFilter: canAcceptAsset,
        assetPickerPreSelectedIds: frameAssetTarget ? [] : references.filter(entry => !entry.slot).map(entry => entry.materialId ?? entry.assetId).filter(Boolean),
        certifiedImages: videoControls.certifiedImages, certifiedVideos: videoControls.certifiedVideos,
        voiceModalOpen: voiceModalOpen && Boolean(model), onVoiceModalClose: () => setVoiceModalOpen(false),
        currentVoice, voiceModelRef: modelRef, voiceProviderId: model?.providerId, cloneJobs, onRecoverClone,
        onVoiceDeleted: id => setVoice(previous => previous?.voiceRef === id ? null : previous),
        onVoiceConfirm: (_id, _name, _tab, _source, selected) => {
          if (selected.modelRefs !== undefined) setSelectedModel(modelRef);
          setVoice(selected);
        }, showToast,
      }}
    />
  );
}
