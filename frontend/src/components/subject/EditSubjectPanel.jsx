/**
 * @file EditSubjectPanel.jsx
 * @structure-index
 *   主体草稿和候选图映射  L50–L57
 *   面板入口、状态、模型和详情读取  L59–L118
 *   草稿保存、写入队列和关闭处理  L120–L192
 *   参考图、候选图、生成和描述操作  L194–L288，候选模型编辑 L252
 *   双栏表单、图片列表和移除确认  L289–L336
 *
 * 更新记录  2026-12-17 主体编辑失败说明截断并保留完整标题 L298。
 *   2026-12-03 复用原编辑表单、图列、模型控件与详情，接入 Mio 的定稿和编辑。
 *   2026-12-03 恢复原编辑表单的字段与布局，主体编辑按 revision 串行保存。
 *   2026-12-04 生图使用权威图片默认或手选，场景描述校验默认对话上下文。
 *   2026-12-07 模型编辑复用候选图参数构造，按目录能力提交异步标志。
 *   2026-12-09 模型编辑等待原任务，从同一次详情回读更新候选与对比图。
 *   2026-12-09 带 PNG 蒙版的候选编辑交由平台场景选模。
 *   2026-12-09 智能超清提交候选场景，支持档位随图片目录传给详情。
 *   2026-12-10 候选编辑沿平台扩图场景提交并显示该场景的失败原因。
 *   2026-12-11 将图片编辑目录传给图片列表 L319，场景不兼容由编辑器错误位提示。
 *   2026-12-15 候选和参考槽分离原图与缩略图，编辑和下载沿用资产编号。
 *   2026-12-16 候选列表与编辑结果复用主体候选映射，保留生成快照。
 * 2026-12-16 切换模型保留已绑定参考图，检查不兼容格式。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  apiAddSubjectImageFromAsset, apiBindSubjectReferenceImages, apiDeleteSubjectImage,
  apiDownloadSubjectImage, apiEditSubjectCandidate,
  apiGetSubjectDetail, apiSetPrimarySubjectImage, apiUnsetPrimarySubjectImage, apiUpdateSubject,
  apiUploadSubjectCandidateImage, apiUploadSubjectReferenceImage, subjectCandidateEditMessage,
} from '../../api/subject.js';
import { prepareImageEditCommand, resolveImageEditSelection } from '../../api/ImageEdit.js';
import { firstFormatIssue } from '../../utils/MediaInputFormats.js';
import { useAvailableModels } from '../../hooks/useAvailableModels.js';
import { SMART_UPSCALE_OPERATION } from '../../utils/MediaEditPolicy.js';
import { isUnsupportedScene } from '../../utils/ProviderModelMessages.js';
import { dramaDefaultChatModelError } from '../../utils/DramaDefaultChatModel.js';
import { downloadBlob } from '../../utils/downloadBlob.js';
import { startDownloadFeedback } from '../../utils/downloadFeedback.js';
import ConfirmDialog from '../ConfirmDialog';
import ModelReadStatus from '../feedback/ModelReadStatus';
import { Button } from '../ui';
import SubjectEditForm from './SubjectEditForm';
import SubjectGenerationAction from './SubjectGenerationAction';
import SubjectImageList from './SubjectImageList';
import SubjectPanelHeader from './SubjectPanelHeader';
import { buildSubjectGenerationParams } from './SubjectGenerationParams.js';
import { normalizeSubjectImageModels } from './SubjectModelAdapter.js';
import { mapSubjectImageResponse } from './SubjectImageMappers.js';

const draftFields = subject => ({
  name: subject.name, description: subject.description, displayPrompt: subject.displayPrompt,
  generationMode: subject.generationMode, attributes: subject.attributes ?? {},
});

function imageView(item) {
  return mapSubjectImageResponse(item);
}

export default function EditSubjectPanel({
  projectId, subject, tab, tabLabel, onClose, refreshToken, onSubjectChange, isGenerating,
  submitTask, archived, taskUnresolved, descriptionWorking,
}) {
  const [draft, setDraft] = useState(() => draftFields(subject));
  const [details, setDetails] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [readAttempt, setReadAttempt] = useState(0);
  const [detailId, setDetailId] = useState(null);
  const [modelChoice, setModelChoice] = useState('');
  const [sizeChoice, setSizeChoice] = useState('');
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
  const defaultImageModelRef = imageCatalog.defaultModel?.modelRef;
  const imageModels = useMemo(() => normalizeSubjectImageModels(imageCatalog.models, defaultImageModelRef),
    [imageCatalog.models, defaultImageModelRef]);
  const model = imageModels.find(item => item.value === modelChoice) ?? imageModels.find(item => item.isDefault) ?? null;
  const modelRef = model?.value ?? '';
  const defaultSize = model?.resolutions.includes(model.defaultResolution) ? model.defaultResolution : model?.resolutions[0];
  const size = model?.resolutions.includes(sizeChoice) ? sizeChoice : defaultSize ?? '';
  const canExtractDescription = subject.kind === 'scene' && !archived;
  const chatCatalog = useAvailableModels('chat', canExtractDescription);
  const descriptionModel = chatCatalog.defaultModel;
  const descriptionError = !chatCatalog.loading && !chatCatalog.error
    ? dramaDefaultChatModelError(descriptionModel, chatCatalog.defaultInfo) : '';

  const load = useCallback(async (signal) => {
    const sequence = ++readSequence.current;
    const result = await apiGetSubjectDetail(projectId, subject.id, { signal });
    if (signal.aborted || sequence !== readSequence.current || result.revision < revisionRef.current) return;
    revisionRef.current = result.revision;
    detailsRef.current = result;
    setDetails(result);
    setDraft({ ...draftFields(result), ...changesRef.current,
      attributes: { ...result.attributes, ...changesRef.current.attributes } });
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

  const enqueue = (action, visualBusy = true, candidateEdit = false) => {
    const signal = scopeRef.current.signal;
    const queued = queueRef.current.then(async () => {
      signal.throwIfAborted();
      if (visualBusy) setBusy(true);
      setError('');
      try { return await action(signal); }
      catch (cause) {
        const error = candidateEdit && cause.name !== 'AbortError'
          ? Object.assign(new Error(subjectCandidateEditMessage(cause, candidateEdit), { cause }), cause) : cause;
        if (!signal.aborted && !(candidateEdit && isUnsupportedScene(error.code))) setError(error.message);
        throw error;
      } finally {
        if (visualBusy && !signal.aborted) setBusy(false);
      }
    });
    queueRef.current = queued.catch(() => {});
    return queued;
  };

  const persistDraft = async signal => {
    const edits = { ...changesRef.current };
    if (!Object.keys(edits).length) return;
    if (archived) throw new Error('项目已归档');
    const input = edits.attributes ? { ...edits, attributes: { ...detailsRef.current.attributes, ...edits.attributes } } : edits;
    const updated = await apiUpdateSubject(projectId, subject.id, { ...input, baseRevision: revisionRef.current, signal });
    revisionRef.current = updated.revision;
    if (edits.attributes) {
      detailsRef.current = { ...detailsRef.current, attributes: updated.attributes };
      const pending = changesRef.current.attributes;
      for (const [key, value] of Object.entries(edits.attributes)) {
        if (pending[key] === value) delete pending[key];
      }
      if (!Object.keys(pending).length) delete changesRef.current.attributes;
    }
    for (const [key, value] of Object.entries(edits)) {
      if (key !== 'attributes' && changesRef.current[key] === value) delete changesRef.current[key];
    }
    subjectChangeRef.current?.(updated);
  };

  const changeDraft = (name, value, attribute) => {
    if (attribute) {
      changesRef.current.attributes = { ...changesRef.current.attributes, [attribute]: value };
      setDraft(previous => ({ ...previous, attributes: { ...previous.attributes, [attribute]: value } }));
    } else {
      changesRef.current[name] = value;
      setDraft(previous => ({ ...previous, [name]: value }));
    }
    clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => {
      void enqueue(persistDraft, false).catch(() => {});
    }, 450);
  };

  const change = (action, { reload = true, propagate = false, candidateEdit = false } = {}) => {
    clearTimeout(saveTimerRef.current);
    const operation = enqueue(async signal => {
      if (!details) throw new Error('请先读取主体详情');
      await persistDraft(signal);
      const result = await action({ baseRevision: revisionRef.current, signal });
      if (result?.revision) revisionRef.current = result.revision;
      if (reload) await load(signal);
      return result ?? true;
    }, true, candidateEdit);
    return propagate ? operation : operation.catch(() => false);
  };

  const close = async () => {
    clearTimeout(saveTimerRef.current);
    try { await enqueue(persistDraft, false); onClose(); }
    catch { /* The unsaved draft stays open with its error. */ }
  };

  const referenceImages = details?.reference_images.map(item => ({
    assetId: item.assetId, contentType: item.contentType, primary: item.primary, url: item.image_url, thumbnailUrl: item.thumbnail_url,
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

  const ready = Boolean(details && !busy && !archived);
  const canSubmitTask = ready && !isGenerating && !taskUnresolved;
  const formatIssue = firstFormatIssue(referenceImages, model?.allowedInputImageTypes);
  const canGenerate = canSubmitTask && !imageCatalog.loading && Boolean(model) && !formatIssue;
  const canSubmitDescription = canSubmitTask && !chatCatalog.loading && !chatCatalog.error && !descriptionError;

  const handleGenerate = () => {
    if (canGenerate) return submit('generation', buildSubjectGenerationParams({ model, resolution: size, generationMode: mode }));
  };

  const handleGeometry = (candidateId, file) => {
    if (!canSubmitTask) throw new Error('当前主体暂不能编辑候选图');
    return change(options => apiEditSubjectCandidate(projectId, subject.id, {
      ...options, candidateId, mode: 'uploaded', file,
    }), { propagate: true, candidateEdit: true });
  };

  const handleModelEdit = (candidate, options) => {
    if (!canSubmitTask || !candidate.assetId) throw new Error('当前主体暂不能编辑候选图');
    const source = { id: candidate.assetId, width: candidate.width, height: candidate.height };
    return change(async ({ baseRevision, signal }) => {
      const selection = await resolveImageEditSelection(source, { ...options, signal });
      const { routeMode, modelRef, parameters: command } = await prepareImageEditCommand(source, { signal }, selection);
      const { operation, prompt, imageAssetId, ...parameters } = command;
      if (imageAssetId !== source.id) throw new Error('图片编辑原件已变更，请重新选择候选');
      const edited = await submitTask({ type: 'subject-single', subjectId: subject.id, tab }, {
        action: 'edit', subjectId: subject.id, input: {
          baseRevision, candidateId: candidate.id, mode: 'model', instruction: prompt, parameters,
          ...(routeMode !== 'scene' && { modelRef }),
          ...((operation === 'outpaint' || operation === SMART_UPSCALE_OPERATION) && { operation }),
        },
      }, async ({ candidateIds }) => {
        await load(signal);
        signal.throwIfAborted();
        const updated = detailsRef.current;
        const image = updated?.candidates.items.find(item => candidateIds.includes(item.id));
        if (!image?.image_url) throw new Error('编辑图片结果仍待读取，请查询原任务');
        const { id, kind, revision, primaryCandidateId } = updated;
        subjectChangeRef.current?.({ id, kind, revision, primaryCandidateId });
        return { ...imageView(image), revision };
      });
      signal.throwIfAborted();
      if (!edited?.originalUrl) throw new Error('编辑图片结果仍待读取，请查询原任务');
      return edited;
    }, { reload: false, propagate: true, candidateEdit: options?.mode === 'upscale' ? SMART_UPSCALE_OPERATION : options?.mode ?? true });
  };

  const descriptionAction = canExtractDescription && <div className="self-end">
    <Button variant="secondary" disabled={!canSubmitDescription}
      onClick={() => canSubmitDescription && submit('fields', { field: 'description', modelRef: descriptionModel.modelRef })}>
      {descriptionWorking ? '正在梳理场景描述' : '梳理场景描述'}
    </Button>
    <ModelReadStatus loading={chatCatalog.loading} error={chatCatalog.error || descriptionError} onRetry={chatCatalog.retry} />
  </div>;
  return <>
    <div onClick={close} style={{ position: 'fixed', inset: 0, zIndex: 49, background: 'transparent' }} />
    <div onClick={event => event.stopPropagation()} style={{
      position: 'fixed', top: '60px', right: '24px', bottom: '24px', width: '600px', zIndex: 50,
      display: 'flex', flexDirection: 'column', background: '#161616', border: '1px solid #FFFFFF14',
      borderRadius: '16px', boxShadow: '#00000099 0px 24px 64px', overflow: 'hidden',
    }}>
      <SubjectPanelHeader tabLabel={tabLabel} onClose={close} />
      <ModelReadStatus loading={imageCatalog.loading} error={imageCatalog.error} empty={!imageModels.length} onRetry={imageCatalog.retry} />
      {error && <div role="alert" className="flex items-center px-[24px]"><span className="min-w-0 truncate" title={error}>{error}</span>
        <Button size="small" variant="secondary" onClick={() => setReadAttempt(value => value + 1)}>重新读取</Button>
      </div>}
      <div style={{ flex: 1, display: 'flex', alignItems: 'flex-start', overflow: 'hidden' }}>
        <SubjectEditForm projectId={projectId} kind={subject.kind} tabLabel={tabLabel} attributes={draft.attributes}
          name={draft.name} description={draft.description} descriptionAction={descriptionAction} prompt={draft.displayPrompt}
          fieldsDisabled={archived || !details}
          imageModels={imageModels} modelsLoading={imageCatalog.loading} selectedModel={modelRef}
          selectedResolution={size} availableResolutions={model?.resolutions ?? []} refImageIds={referenceImages}
          allowedInputFormats={model?.allowedInputImageTypes} maxRefImages={model?.maxRefImages ?? 0} genMode={mode} referenceBusy={!ready}
          onNameChange={event => { if (!archived) changeDraft('name', event.target.value); }}
          onDescriptionChange={event => { if (!archived) changeDraft('description', event.target.value); }}
          onPromptChange={event => { if (!archived) changeDraft('displayPrompt', event.target.value); }}
          onAttributeChange={(key, value) => changeDraft('attributes', value, key)}
          onModelChange={setModelChoice} onResolutionChange={setSizeChoice}
          onRefImagesChange={handleReferences} onGenModeChange={value => { if (!archived) changeDraft('generationMode', value); }} />
        <SubjectImageList projectId={projectId} subject={subject} generatedImages={images}
          candidateImagesLoading={!details && !error} generating={isGenerating}
          mediaDetailOpen={Boolean(detailId)} mediaDetailActiveIdx={images.filter(image => image.url).findIndex(image => image.id === detailId)}
          onOpenDetail={index => setDetailId(images[index]?.id)} onCloseDetail={() => setDetailId(null)}
          onUpload={ready ? handleUpload : undefined} onDownload={handleDownload}
          onSettledChange={ready ? handlePrimary : undefined}
          onDelete={ready ? setRemoving : undefined}
          onGeometryEdit={handleGeometry} onModelEdit={handleModelEdit} editingDisabled={!canSubmitTask}
          imageEditScenes={imageCatalog.scenes} />
      </div>
      {formatIssue && <p role="alert" className="text-font-size-12 text-text-danger">{formatIssue}</p>}
      <SubjectGenerationAction disabled={!canGenerate} onGenerate={handleGenerate} />
    </div>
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
