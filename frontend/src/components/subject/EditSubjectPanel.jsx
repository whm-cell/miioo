/**
 * @file EditSubjectPanel.jsx
 * @structure-index
 *   面板负责编辑草稿、共享主体 revision，以及候选和参考图写入顺序。
 *   2026-12-03  复用原编辑表单、图列、模型控件及详情。接入候选定稿、编辑、字段梳理及同源历史。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  apiAddSubjectImageFromAsset, apiBindSubjectReferenceImages, apiDeleteSubjectImage,
  apiDownloadSubjectImage, apiEditSubjectCandidate,
  apiGetSubjectDetail, apiSetPrimarySubjectImage, apiUnsetPrimarySubjectImage, apiUpdateSubject,
  apiUploadSubjectCandidateImage, apiUploadSubjectReferenceImage,
} from '../../api/subject.js';
import { useAvailableModels } from '../../hooks/useAvailableModels.js';
import { downloadBlob } from '../../utils/downloadBlob.js';
import { startDownloadFeedback } from '../../utils/downloadFeedback.js';
import ConfirmDialog from '../ConfirmDialog';
import ModelReadStatus from '../feedback/ModelReadStatus';
import { Button, TextField } from '../ui';
import SubjectEditForm from './SubjectEditForm';
import SubjectEpisodes from './SubjectEpisodes';
import SubjectGenerationAction from './SubjectGenerationAction';
import SubjectGenerationHistory from './SubjectGenerationHistory';
import SubjectImageList from './SubjectImageList';
import SubjectPanelHeader from './SubjectPanelHeader';
import { buildSubjectGenerationParams } from './SubjectGenerationParams.js';
import { normalizeSubjectImageModels } from './SubjectModelAdapter.js';

const draftFields = subject => ({
  name: subject.name, description: subject.description, displayPrompt: subject.displayPrompt,
  generationMode: subject.generationMode, attributes: JSON.stringify(subject.attributes, null, 2),
});

function imageView(item) {
  return {
    id: item.id, assetId: item.assetId, url: item.image_url, rawUrl: item.image_url,
    thumbnailUrl: item.thumbnail_url, settled: item.is_primary, prompt: item.displayPrompt,
    detailSource: item.source === 'project_upload' ? 'local-upload'
      : item.source === 'library_selected' ? 'asset-library' : 'ai-generated',
  };
}

export default function EditSubjectPanel({
  projectId, subject, tab, tabLabel, onClose, refreshToken, onSubjectChange, onCopy, isGenerating,
  submitTask, onRefreshSubjects, onDownloadHistory, archived, taskUnresolved,
}) {
  const [draft, setDraft] = useState(() => draftFields(subject));
  const [details, setDetails] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [readAttempt, setReadAttempt] = useState(0);
  const [detailId, setDetailId] = useState(null);
  const [modelChoice, setModelChoice] = useState('');
  const [sizeChoice, setSizeChoice] = useState('');
  const [historyOpen, setHistoryOpen] = useState(false);
  const [episodesOpen, setEpisodesOpen] = useState(false);
  const [modelEdit, setModelEdit] = useState(null);
  const [instruction, setInstruction] = useState('');
  const [removing, setRemoving] = useState(null);
  const scopeRef = useRef(null);
  const revisionRef = useRef(subject.revision);
  const detailsRef = useRef(null);
  const changesRef = useRef({});
  const queueRef = useRef(Promise.resolve());
  const saveTimerRef = useRef(null);
  const readSequence = useRef(0);
  const subjectChangeRef = useRef(onSubjectChange);
  useEffect(() => { subjectChangeRef.current = onSubjectChange; }, [onSubjectChange]);

  const imageCatalog = useAvailableModels('image');
  const textCatalog = useAvailableModels('chat');
  const imageModels = useMemo(() => normalizeSubjectImageModels(imageCatalog.models), [imageCatalog.models]);
  const model = imageModels.find(item => item.value === modelChoice) ?? imageModels.find(item => item.isDefault) ?? imageModels[0];
  const modelRef = model?.value ?? '';
  const defaultSize = model?.resolutions.includes(model.defaultResolution) ? model.defaultResolution : model?.resolutions[0];
  const size = model?.resolutions.includes(sizeChoice) ? sizeChoice : defaultSize ?? '';
  const textModel = textCatalog.models.find(item => item.isDefault) ?? textCatalog.models[0];

  const load = useCallback(async (signal) => {
    const sequence = ++readSequence.current;
    const result = await apiGetSubjectDetail(projectId, subject.id, { signal });
    if (signal.aborted || sequence !== readSequence.current || result.revision < revisionRef.current) return;
    revisionRef.current = result.revision;
    detailsRef.current = result;
    setDetails(result);
    setDraft({ ...draftFields(result), ...changesRef.current });
  }, [projectId, subject.id]);

  useEffect(() => {
    const controller = new AbortController();
    scopeRef.current = controller;
    return () => {
      controller.abort();
      clearTimeout(saveTimerRef.current);
    };
  }, [projectId, subject.id]);
  useEffect(() => {
    const controller = scopeRef.current;
    void load(controller.signal).catch(cause => { if (!controller.signal.aborted) setError(cause.message); });
  }, [load, readAttempt, refreshToken]);

  const enqueue = (action, visualBusy = true) => {
    const signal = scopeRef.current.signal;
    const queued = queueRef.current.then(async () => {
      signal.throwIfAborted();
      if (visualBusy) setBusy(true);
      setError('');
      try { return await action(signal); }
      catch (cause) {
        if (!signal.aborted) setError(cause.message);
        throw cause;
      } finally {
        if (visualBusy && !signal.aborted) setBusy(false);
      }
    });
    queueRef.current = queued.catch(() => {});
    return queued;
  };

  const persistDraft = async signal => {
    if (archived) throw new Error('项目已归档');
    const edits = { ...changesRef.current };
    if (!Object.keys(edits).length) return;
    const fields = { ...edits };
    if (typeof fields.attributes === 'string') {
      fields.attributes = JSON.parse(fields.attributes);
      if (!fields.attributes || Array.isArray(fields.attributes) || typeof fields.attributes !== 'object'
        || Object.values(fields.attributes).some(value => typeof value !== 'string')) {
        throw new Error('主体属性须为键和值均为文本的对象');
      }
    }
    const updated = await apiUpdateSubject(projectId, subject.id, { ...fields, baseRevision: revisionRef.current, signal });
    revisionRef.current = updated.revision;
    for (const [key, value] of Object.entries(edits)) {
      if (changesRef.current[key] === value) delete changesRef.current[key];
    }
    subjectChangeRef.current?.(updated);
  };

  const changeDraft = (name, value) => {
    changesRef.current[name] = value;
    setDraft(previous => ({ ...previous, [name]: value }));
    clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => {
      void enqueue(persistDraft, false).catch(() => {});
    }, 450);
  };

  const change = (action, { reload = true, propagate = false } = {}) => {
    clearTimeout(saveTimerRef.current);
    const operation = enqueue(async signal => {
      if (!details) throw new Error('请先读取主体详情');
      await persistDraft(signal);
      const result = await action({ baseRevision: revisionRef.current, signal });
      if (result?.revision) revisionRef.current = result.revision;
      if (reload) await load(signal);
      return result ?? true;
    });
    return propagate ? operation : operation.catch(() => false);
  };

  const close = async () => {
    clearTimeout(saveTimerRef.current);
    try { await enqueue(persistDraft, false); onClose(); }
    catch { /* The unsaved draft stays open with its error. */ }
  };

  const referenceImages = details?.reference_images.map(item => ({
    assetId: item.assetId, primary: item.primary, url: item.image_url,
  })) ?? [];
  const images = details?.candidates.items.map(imageView).reverse() ?? [];

  const handleReferences = async ({ remove, add, file }) => change(async options => {
    const uploaded = file ? await apiUploadSubjectReferenceImage(file, options) : add;
    const previous = detailsRef.current.references.filter(item => item.assetId !== remove);
    const assetIds = [...new Set([...previous.map(item => item.assetId), ...(uploaded ? [uploaded] : [])])];
    const primaryAssetId = previous.find(item => item.primary)?.assetId ?? assetIds[0] ?? null;
    return apiBindSubjectReferenceImages(projectId, subject.id, { ...options, assetIds, primaryAssetId });
  });

  const handleUpload = fileOrAsset => change(options => typeof fileOrAsset === 'string'
    ? apiAddSubjectImageFromAsset(projectId, subject.id, fileOrAsset, options)
    : apiUploadSubjectCandidateImage(projectId, subject.id, fileOrAsset, options));

  const handlePrimary = (image, _index, settled) => change(options => {
    if (settled) return apiSetPrimarySubjectImage(projectId, subject.id, image.id, options);
    if (detailsRef.current.candidates.primaryCandidateId === image.id) {
      return apiUnsetPrimarySubjectImage(projectId, subject.id, options);
    }
  });

  const handleDownload = async (candidateId) => {
    const candidate = images.find(item => item.id === candidateId);
    if (!candidate) return;
    const feedback = startDownloadFeedback();
    try {
      const blob = await apiDownloadSubjectImage(projectId, candidate.assetId, { onProgress: feedback.setProgress });
      downloadBlob(blob, subject.name);
      await feedback.complete();
    } catch (cause) { await feedback.fail(cause.message); }
  };

  const mode = draft.generationMode;
  const submit = (action, input) => change(({ baseRevision }) =>
    submitTask({ type: 'subject-single', subjectId: subject.id, tab }, {
      action, subjectId: subject.id, input: { ...input, baseRevision },
    }), { reload: false });

  const handleGenerate = () => submit('generation', buildSubjectGenerationParams({
    model, resolution: size, generationMode: mode,
  }));

  const handleExtract = () => submit('fields', { modelRef: textModel.modelRef });

  const handleGeometry = (candidateId, file) => change(options => apiEditSubjectCandidate(projectId, subject.id, {
    ...options, candidateId, mode: 'uploaded', file,
  }), { propagate: true });

  const handleEdit = async () => {
    const saved = await submit('edit', {
      candidateId: modelEdit, mode: 'model', modelRef, instruction: instruction.trim(),
    });
    if (saved) setModelEdit(null);
  };

  const ready = Boolean(details && !busy && !archived);
  const canSubmitTask = ready && !isGenerating && !taskUnresolved;
  return <>
    <div onClick={close} style={{ position: 'fixed', inset: 0, zIndex: 49, background: 'transparent' }} />
    <div onClick={event => event.stopPropagation()} style={{
      position: 'fixed', top: '60px', right: '24px', bottom: '24px', width: '600px', zIndex: 50,
      display: 'flex', flexDirection: 'column', background: '#161616', border: '1px solid #FFFFFF14',
      borderRadius: '16px', boxShadow: '#00000099 0px 24px 64px', overflow: 'hidden',
    }}>
      <SubjectPanelHeader tabLabel={tabLabel} onClose={close} />
      <ModelReadStatus loading={imageCatalog.loading} error={imageCatalog.error} empty={!imageModels.length} onRetry={imageCatalog.retry} />
      {error && <div role="alert" className="px-[24px]">{error}
        <Button size="small" variant="secondary" onClick={() => setReadAttempt(value => value + 1)}>重新读取</Button>
      </div>}
      <div style={{ flex: 1, display: 'flex', alignItems: 'flex-start', overflow: 'hidden' }}>
        <SubjectEditForm projectId={projectId}
          name={draft.name} description={draft.description} prompt={draft.displayPrompt}
          imageModels={imageModels} modelsLoading={imageCatalog.loading} selectedModel={modelRef}
          selectedResolution={size} availableResolutions={model?.resolutions ?? []} refImageIds={referenceImages}
          maxRefImages={model?.maxRefImages ?? 0} genMode={mode} referenceBusy={!ready}
          onNameChange={event => { if (!archived) changeDraft('name', event.target.value); }}
          onDescriptionChange={event => { if (!archived) changeDraft('description', event.target.value); }}
          onPromptChange={event => { if (!archived) changeDraft('displayPrompt', event.target.value); }}
          onModelChange={setModelChoice} onResolutionChange={setSizeChoice}
          onRefImagesChange={handleReferences} onGenModeChange={value => { if (!archived) changeDraft('generationMode', value); }}>
          <TextField label="主体属性" multiline value={draft.attributes} readOnly={archived}
            onChange={event => changeDraft('attributes', event.target.value)} />
          <div className="flex flex-wrap gap-[8px]">
            <Button size="small" variant="secondary" disabled={!ready} onClick={() => change(options => onCopy(subject, options), { reload: false })}>复制主体</Button>
            <Button size="small" variant="secondary" disabled={!ready} onClick={() => setEpisodesOpen(true)}>管理出现分集</Button>
            <Button size="small" variant="secondary" disabled={!canSubmitTask || !textModel} onClick={handleExtract}>梳理主体字段</Button>
            <Button size="small" variant="secondary" onClick={() => setHistoryOpen(true)}>生成历史</Button>
          </div>
        </SubjectEditForm>
        <SubjectImageList projectId={projectId} subject={subject} generatedImages={images}
          candidateImagesLoading={!details && !error} generating={isGenerating}
          mediaDetailOpen={Boolean(detailId)} mediaDetailActiveIdx={images.filter(image => image.url).findIndex(image => image.id === detailId)}
          onOpenDetail={index => setDetailId(images[index]?.id)} onCloseDetail={() => setDetailId(null)}
          onUpload={ready ? handleUpload : undefined} onDownload={handleDownload}
          onSettledChange={ready ? handlePrimary : undefined}
          onDelete={ready ? setRemoving : undefined}
          onGeometryEdit={ready ? handleGeometry : undefined}
          onModelEdit={canSubmitTask && model?.supportsEdit ? id => { setInstruction(''); setModelEdit(id); } : undefined} />
      </div>
      <SubjectGenerationAction disabled={!canSubmitTask || !model} onGenerate={handleGenerate} />
    </div>
    {historyOpen && <SubjectGenerationHistory subjectId={subject.id} onDownload={onDownloadHistory} onClose={() => setHistoryOpen(false)} />}
    {episodesOpen && <SubjectEpisodes projectId={projectId} subjectId={subject.id}
      onSaved={onRefreshSubjects} onClose={() => setEpisodesOpen(false)} />}
    {modelEdit && <ConfirmDialog title="编辑候选图" confirmText="生成" confirmVariant="accent" busy={busy} manageFocus
      confirmDisabled={!canSubmitTask || !instruction.trim()} onConfirm={handleEdit} onCancel={() => setModelEdit(null)}>
      <TextField label="编辑要求" multiline value={instruction} maxLength={8000} onChange={event => setInstruction(event.target.value)} />
    </ConfirmDialog>}
    {removing && <ConfirmDialog title="移除候选图？" description="此操作移除主体的候选图记录，生成历史与参考图保留。"
      confirmText="移除" busy={busy} onCancel={() => setRemoving(null)}
      onConfirm={async () => {
        if (await change(options => apiDeleteSubjectImage(projectId, subject.id, removing, options))) {
          if (detailId === removing) setDetailId(null);
          setRemoving(null);
        }
      }} />}
  </>;
}
