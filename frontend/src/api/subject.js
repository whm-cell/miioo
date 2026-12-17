import { uploadAssetToCos } from './assets.js';
import { apiDownloadDramaAsset, apiGetProjectOverview, getDramaMedia } from './project.js';
import {
  dramaEpisodePath, dramaId, dramaItems, dramaModelRef, dramaProjectPath,
  dramaRevision, dramaSmartUpscaleParameters, dramaSubjectPath, dramaWriteVersion, readDrama, writeDrama,
} from './dramaRequest.js';
import { invalidate, setCache } from '../utils/cache.js';
import { K, MEDIUM } from '../utils/cacheKeys.js';
import { resolvePublicErrorMessage } from '../utils/ProviderModelMessages.js';
import { OUTPAINT_SCENE, SMART_UPSCALE_OPERATION, SMART_UPSCALE_SCENE } from '../utils/MediaEditPolicy.js';

const scriptPath = projectId => `${dramaProjectPath(projectId)}/script`;

function refreshSubjectReads(projectId, subjectId) {
  invalidate(K.projectOverview(projectId));
  invalidate(K.subjectDetail(projectId, subjectId));
  for (const kind of ['character', 'scene', 'prop']) {
    // Home listens to this key as a refresh signal. Revision and previews come from the next read.
    setCache(K.subjects(projectId, kind), null, { medium: MEDIUM.CONTENT });
  }
}

async function subjectWrite(projectId, subjectId, path, method, body, signal) {
  const result = await writeDrama(path, method, body, signal);
  refreshSubjectReads(projectId, subjectId);
  return result;
}

export async function apiGetSubjects(projectId, { kind, episodeId, signal } = {}) {
  return dramaItems(await readDrama(`${dramaProjectPath(projectId)}/subjects`, {
    kind, episodeId: episodeId == null ? episodeId : dramaId(episodeId),
  }, signal));
}

export async function apiGetSubjectsPage(projectId, { type, overview, signal } = {}) {
  const [list, summary] = await Promise.all([
    apiGetSubjects(projectId, { kind: type, signal }),
    overview ?? apiGetProjectOverview(projectId, { signal }),
  ]);
  return { list: await withSubjectPreviews(projectId, list, summary, { signal }), nextOffset: null, hasMore: false };
}

export async function withSubjectPreviews(projectId, subjects, overview, { signal } = {}) {
  const primaryBySubject = new Map(overview.media.subjects.map(item => [item.subjectId, item]));
  const media = await getDramaMedia(projectId, subjects.map(subject => primaryBySubject.get(subject.id)?.assetId), { signal, reuse: true });
  return subjects.map(subject => {
    const primary = primaryBySubject.get(subject.id);
    const primaryAssetId = primary?.candidateId === subject.primaryCandidateId ? primary?.assetId ?? null : null;
    const asset = media.get(primaryAssetId);
    const { originalUrl = null, thumbnailUrl = null } = asset ?? {};
    return { ...subject, imageUrl: thumbnailUrl || originalUrl, contentType: asset?.contentType, primaryAssetId, thumbnailUrl, originalUrl };
  });
}

export function apiCreateSubject(projectId, {
  requestId = crypto.randomUUID(), kind, name, description, attributes, displayPrompt,
  generationMode, voiceRef, materialId, signal,
}) {
  return subjectWrite(projectId, null, `${dramaProjectPath(projectId)}/subjects`, 'POST', {
    requestId: dramaId(requestId), kind, name, description, attributes, displayPrompt, generationMode, voiceRef, materialId,
  }, signal);
}

export function apiReadSubject(subjectId, { signal } = {}) {
  return readDrama(dramaSubjectPath(subjectId), {}, signal);
}

export async function apiGetSubjectDetail(projectId, subjectId, { signal } = {}) {
  const [subject, candidates] = await Promise.all([
    apiReadSubject(subjectId, { signal }),
    apiGetSubjectImages(projectId, subjectId, { signal }),
  ]);
  const resolved = await getDramaMedia(projectId, subject.references.map(reference => reference.assetId), { signal, reuse: true });
  return {
    ...subject,
    candidates,
    reference_images: subject.references.map(reference => {
      const asset = resolved.get(reference.assetId);
      return {
        ...reference,
        asset_id: reference.assetId, contentType: asset?.contentType,
        is_primary: reference.primary,
        image_url: asset?.originalUrl ?? null,
        thumbnail_url: asset?.thumbnailUrl ?? null,
      };
    }),
  };
}

export async function apiUpdateSubject(projectId, subjectId, data) {
  // W6b's existing voice settings submit this view field.
  const input = Object.hasOwn(data, 'voice_id') ? {
    voiceRef: data.voice_id, baseRevision: (await apiReadSubject(subjectId)).revision,
  } : data;
  const { baseRevision, name, description, attributes, displayPrompt, generationMode, voiceRef, materialId, signal } = input;
  return subjectWrite(projectId, subjectId, dramaSubjectPath(subjectId), 'PATCH', {
    baseRevision: dramaRevision(baseRevision), name, description, attributes, displayPrompt, generationMode,
    voiceRef: voiceRef == null ? voiceRef : dramaId(voiceRef), materialId: materialId == null ? materialId : dramaId(materialId),
  }, signal);
}

export function apiDeleteSubject(projectId, subjectId, { baseRevision, signal }) {
  return subjectWrite(projectId, subjectId, dramaSubjectPath(subjectId), 'DELETE', {
    baseRevision: dramaRevision(baseRevision),
  }, signal);
}

export function apiDuplicateSubject(projectId, subjectId, { baseRevision, requestId, name, signal }) {
  return subjectWrite(projectId, subjectId, `${dramaSubjectPath(subjectId)}/copies`, 'POST', {
    ...dramaWriteVersion(baseRevision, requestId), name,
  }, signal);
}

export async function apiSetEpisodeSubjects(projectId, episodeId, { baseRevision, subjectIds, signal }) {
  const result = await writeDrama(`${dramaEpisodePath(episodeId)}/subjects`, 'PUT', {
    baseRevision: dramaRevision(baseRevision), subjectIds: subjectIds.map(dramaId),
  }, signal);
  refreshSubjectReads(projectId, null);
  return result;
}

export function apiExtractSubjectsByEpisodes(projectId, { requestId = crypto.randomUUID(), sourceRevision, episodeIds, modelRef, signal }) {
  if (!episodeIds.length) throw new Error('请选择需要提取主体的正式分集');
  return writeDrama(`${scriptPath(projectId)}/extract-subjects`, 'POST', {
    requestId: dramaId(requestId), sourceRevision: dramaRevision(sourceRevision),
    episodeIds: episodeIds.map(dramaId), modelRef: dramaModelRef(modelRef),
  }, signal);
}

export function apiExtractSubjectFields(subjectId, { baseRevision, requestId, modelRef, field, episodeId, signal }) {
  return writeDrama(`${dramaSubjectPath(subjectId)}/extract-fields`, 'POST', {
    ...dramaWriteVersion(baseRevision, requestId), modelRef: dramaModelRef(modelRef),
    field, episodeId: episodeId === undefined ? undefined : dramaId(episodeId),
  }, signal);
}

export async function apiGetSubjectImages(projectId, subjectId, { signal } = {}) {
  const payload = await readDrama(`${dramaSubjectPath(subjectId)}/candidates`, {}, signal);
  const items = dramaItems(payload);
  const assets = await getDramaMedia(projectId, items.map(item => item.assetId), { signal, reuse: true });
  return { ...payload, items: items.map(item => candidateView(item, assets.get(item.assetId), payload.primaryCandidateId)) };
}

function candidateView(candidate, asset, primaryCandidateId) {
  const { originalUrl, thumbnailUrl } = asset ?? {};
  return {
    ...candidate,
    image_url: originalUrl ?? null,
    thumbnail_url: thumbnailUrl ?? null,
    download_url: asset?.downloadUrl ?? null,
    asset_id: candidate.assetId,
    is_primary: candidate.id === primaryCandidateId,
  };
}

async function uploadDramaAsset(file, { signal } = {}) {
  const asset = await uploadAssetToCos(file, { signal });
  if (asset.status !== 'ready') throw new Error('文件尚未完成登记');
  return dramaId(asset.assetId);
}

export async function apiAddSubjectImageFromAsset(projectId, subjectId, assetId, {
  baseRevision, requestId, source = 'library_selected', signal,
} = {}) {
  const input = {
    ...dramaWriteVersion(baseRevision, requestId), assetId: dramaId(assetId), source,
  };
  return subjectWrite(projectId, subjectId, `${dramaSubjectPath(subjectId)}/candidates`, 'POST', input, signal);
}

export async function apiUploadSubjectCandidateImage(projectId, subjectId, file, options) {
  dramaRevision(options.baseRevision);
  const assetId = await uploadDramaAsset(file, options);
  return apiAddSubjectImageFromAsset(projectId, subjectId, assetId, { ...options, source: 'project_upload' });
}

export function apiDeleteSubjectImage(projectId, subjectId, candidateId, { baseRevision, signal }) {
  return subjectWrite(projectId, subjectId, `${dramaSubjectPath(subjectId)}/candidates/${dramaId(candidateId)}`, 'DELETE', {
    baseRevision: dramaRevision(baseRevision),
  }, signal);
}

export function apiSetPrimarySubjectImage(projectId, subjectId, candidateId, { baseRevision, signal }) {
  return subjectWrite(projectId, subjectId, `${dramaSubjectPath(subjectId)}/primary`, 'PUT', {
    baseRevision: dramaRevision(baseRevision), candidateId: dramaId(candidateId),
  }, signal);
}

export function apiUnsetPrimarySubjectImage(projectId, subjectId, { baseRevision, signal }) {
  return subjectWrite(projectId, subjectId, `${dramaSubjectPath(subjectId)}/primary`, 'DELETE', {
    baseRevision: dramaRevision(baseRevision),
  }, signal);
}

export function apiUploadSubjectReferenceImage(file, options) {
  return uploadDramaAsset(file, options);
}

export function apiBindSubjectReferenceImages(projectId, subjectId, { baseRevision, assetIds, primaryAssetId, signal }) {
  return subjectWrite(projectId, subjectId, `${dramaSubjectPath(subjectId)}/references`, 'PUT', {
    baseRevision: dramaRevision(baseRevision), assetIds: assetIds.map(dramaId),
    primaryAssetId: primaryAssetId == null ? primaryAssetId : dramaId(primaryAssetId),
  }, signal);
}

export function apiDownloadSubjectImage(projectId, assetId, options) {
  return apiDownloadDramaAsset(projectId, assetId, options);
}

const subjectImageParameters = new Set([
  'async', 'n', 'background', 'moderation', 'quality', 'size', 'user',
]);

function checkImageParameters(parameters, editFields = []) {
  if (parameters === undefined) return parameters;
  if (!parameters || typeof parameters !== 'object' || Array.isArray(parameters)
    || Object.keys(parameters).some(key => !(subjectImageParameters.has(key) || editFields.includes(key)))) {
    throw new Error('主体图片参数不受支持');
  }
  if (parameters.maskAssetId !== undefined) dramaId(parameters.maskAssetId);
  return parameters;
}

function imageTaskBody({ baseRevision, requestId, modelRef, generationMode, parameters }) {
  return { ...dramaWriteVersion(baseRevision, requestId), modelRef: dramaModelRef(modelRef), generationMode, parameters: checkImageParameters(parameters) };
}

export function apiGenerateSubjectImage(_projectId, subjectId, input) {
  return writeDrama(`${dramaSubjectPath(subjectId)}/generations`, 'POST', imageTaskBody(input), input.signal);
}

export const SUBJECT_BATCH_LIMIT = 54;

export function apiBatchGenerate(projectId, input) {
  const { subjectIds, onlyWithoutPrimary, signal } = input;
  if (!Array.isArray(subjectIds) || !subjectIds.length || subjectIds.length > SUBJECT_BATCH_LIMIT
    || new Set(subjectIds).size !== subjectIds.length) throw new Error(`请选择 1 至 ${SUBJECT_BATCH_LIMIT} 个不同主体`);
  return writeDrama(`${dramaProjectPath(projectId)}/subject-generations`, 'POST', {
    ...imageTaskBody(input), subjectIds: subjectIds.map(dramaId), onlyWithoutPrimary,
  }, signal);
}

export function subjectCandidateEditMessage({ state, code, message, result, isFallbackMessage }, operation) {
  state ??= result?.state;
  if (state === 'unknown') return '图片编辑结果待确认，请查询原任务';
  if (state === 'conflicted') return '主体已变更，请重新读取后再编辑';
  const item = Array.isArray(result?.output) ? result.output.find(row => row.status === 'failed') : null;
  const sceneKey = operation === 'outpaint' ? OUTPAINT_SCENE
    : operation === SMART_UPSCALE_OPERATION ? SMART_UPSCALE_SCENE : undefined;
  return resolvePublicErrorMessage({
    code: item?.errorCode ?? result?.errorCode ?? code,
    message: result ? item?.errorMessage ?? result.errorMessage : isFallbackMessage ? undefined : message,
    sceneKey, fallback: '图片编辑失败，请检查图片和模型配置',
    overrides: {
      REVISION_CONFLICT: '主体已变更，请重新读取后再编辑',
      CANDIDATE_NOT_FOUND: '原候选图已移除，请重新选择图片',
      IMAGE_UNAVAILABLE: '图片编辑服务暂不可用',
      IMAGE_OPERATION_UNSUPPORTED: sceneKey ? undefined : '当前图片模型不支持此编辑操作',
    },
  });
}

export async function apiEditSubjectCandidate(projectId, subjectId, {
  baseRevision, requestId, candidateId, mode, file, assetId, modelRef, operation, instruction, parameters, signal,
}) {
  const body = { ...dramaWriteVersion(baseRevision, requestId), candidateId: dramaId(candidateId), mode };
  if (operation === SMART_UPSCALE_OPERATION && mode !== 'model') throw new Error('智能超清须使用候选图模型编辑');
  if (operation === 'outpaint' && mode !== 'model') throw new Error('扩图须使用候选图模型编辑');
  if (mode === 'uploaded') {
    body.assetId = file ? await uploadDramaAsset(file, { signal }) : dramaId(assetId);
    return subjectWrite(projectId, subjectId, `${dramaSubjectPath(subjectId)}/candidate-edits`, 'POST', body, signal);
  }
  if (mode !== 'model' || !instruction?.trim()) throw new Error('请输入图片编辑要求');
  if (operation === SMART_UPSCALE_OPERATION) {
    return writeDrama(`${dramaSubjectPath(subjectId)}/candidate-edits`, 'POST', {
      ...body, operation, instruction, parameters: dramaSmartUpscaleParameters(parameters, modelRef),
    }, signal);
  }
  if (operation === 'outpaint') {
    if (modelRef !== undefined) throw new Error('扩图由平台选模，请省略 modelRef');
    if (!parameters?.geometry || Object.keys(parameters).some(key => key !== 'geometry')) {
      throw new Error('扩图仅接受几何参数');
    }
    return writeDrama(`${dramaSubjectPath(subjectId)}/candidate-edits`, 'POST', {
      ...body, operation, instruction, parameters: { geometry: parameters.geometry },
    }, signal);
  }
  const masked = parameters?.maskAssetId !== undefined;
  if (masked && (modelRef !== undefined || operation !== undefined)) throw new Error('蒙版编辑由平台选模，请省略 modelRef 和 operation');
  if (operation !== undefined) throw new Error('主体图片编辑操作不受支持');
  return writeDrama(`${dramaSubjectPath(subjectId)}/candidate-edits`, 'POST', {
    ...body, instruction, ...(!masked && { modelRef: dramaModelRef(modelRef) }),
    parameters: checkImageParameters(parameters, ['maskAssetId']),
  }, signal);
}

export function apiGetSubjectGenerationHistory(subjectId, { cursor, limit, signal } = {}) {
  return readDrama(`${dramaSubjectPath(subjectId)}/generation-history`, { cursor, limit }, signal);
}

function episodeView(episode) {
  // 保留锁定分镜页对旧展示字段的读取；正式 ID 和结构 itemId 分开。
  return { ...episode, episode_number: episode.episodeNumber, content: episode.text, name: episode.title };
}

export function normalizeEpisodeListResponse(payload) {
  return (Array.isArray(payload) ? payload : dramaItems(payload)).map(episodeView);
}

export async function apiGetEpisodes(projectId, { signal } = {}) {
  const data = await readDrama(`${dramaProjectPath(projectId)}/episodes`, {}, signal);
  return normalizeEpisodeListResponse(data);
}

export async function apiCreateEpisode(projectId, { requestId = crypto.randomUUID(), episodeNumber, title, summary, signal }) {
  const result = await writeDrama(`${dramaProjectPath(projectId)}/episodes`, 'POST', {
    requestId: dramaId(requestId), episodeNumber, title, summary,
  }, signal);
  return episodeView(result);
}

export async function apiUpdateEpisode(episodeId, { baseRevision, episodeNumber, title, summary, status, signal }) {
  const result = await writeDrama(dramaEpisodePath(episodeId), 'PATCH', {
    baseRevision: dramaRevision(baseRevision), episodeNumber, title, summary, status,
  }, signal);
  return episodeView(result);
}

export function apiDeleteEpisode(episodeId, { baseRevision, signal }) {
  return writeDrama(dramaEpisodePath(episodeId), 'DELETE', { baseRevision: dramaRevision(baseRevision) }, signal);
}

export async function apiSaveEpisodeScript(episodeId, { baseRevision, requestId, text, signal }) {
  const result = await writeDrama(`${dramaEpisodePath(episodeId)}/script`, 'PUT', {
    ...dramaWriteVersion(baseRevision, requestId), text,
  }, signal);
  return episodeView(result);
}

export function apiGenerateDramaEpisodeScript(episodeId, { baseRevision, requestId, modelRef, instruction, episodeDurationSeconds, signal }) {
  return writeDrama(`${dramaEpisodePath(episodeId)}/script/generations`, 'POST', {
    ...dramaWriteVersion(baseRevision, requestId), modelRef: dramaModelRef(modelRef), instruction, episodeDurationSeconds,
  }, signal);
}

export function apiGetScriptWorkspace(projectId, { signal } = {}) {
  return readDrama(scriptPath(projectId), {}, signal);
}

export function apiSaveScriptWorkspace(projectId, { baseRevision, requestId, text, signal }) {
  return writeDrama(`${scriptPath(projectId)}/text`, 'PUT', {
    ...dramaWriteVersion(baseRevision, requestId), text,
  }, signal);
}

const SCRIPT_FILE_TYPES = {
  txt: 'text/plain', md: 'text/markdown', markdown: 'text/markdown',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  pdf: 'application/pdf', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};

async function importScriptFile(path, file, { baseRevision, requestId, signal, reopen, onValidated }, allowed) {
  const extension = /\.([^.]+)$/.exec(file.name)?.[1].toLowerCase();
  if (!allowed.includes(extension)) {
    if (allowed.includes('xlsx')) throw new Error('分镜脚本仅支持 .xlsx 格式');
    if (extension === 'doc') throw new Error('不支持 .doc 格式，请先转换为 .docx 再上传');
    throw new Error('不支持此剧本文件格式，请上传 .txt、.md、.markdown、.docx 或 .pdf 文件');
  }
  if (file.size < 1 || file.size > 16 * 1024 ** 2) throw new Error('文件大小须在 1 字节至 16 MiB 之间');
  if (['txt', 'md', 'markdown'].includes(extension) && new Blob([await file.text()]).size > 256 * 1024) {
    throw new Error('剧本正文按 UTF-8 编码不能超过 256 KiB');
  }
  onValidated?.();
  const type = SCRIPT_FILE_TYPES[extension];
  const source = file.type === type ? file : new File([file], file.name, { type });
  const revision = reopen ? (await reopen()).revision : baseRevision;
  const input = dramaWriteVersion(revision, requestId);
  const assetId = await uploadDramaAsset(source, { signal });
  return writeDrama(path, 'POST', { ...input, assetId }, signal);
}

export function apiUploadScriptWorkspace(projectId, file, options) {
  return importScriptFile(`${scriptPath(projectId)}/sources`, file, options, ['txt', 'md', 'markdown', 'docx', 'pdf']);
}

export function apiImportStoryboardXlsx(projectId, file, options) {
  return importScriptFile(`${dramaProjectPath(projectId)}/storyboard-imports`, file, options, ['xlsx']);
}

function scriptTaskInput({ baseRevision, requestId, modelRef, episodeCount, episodeDurationSeconds, instruction }) {
  return {
    ...dramaWriteVersion(baseRevision, requestId), modelRef: dramaModelRef(modelRef),
    episodeCount, episodeDurationSeconds, instruction,
  };
}

export function apiConfirmScriptWorkspace(projectId, input) {
  return writeDrama(`${scriptPath(projectId)}/confirm`, 'POST', scriptTaskInput(input), input.signal);
}

export function apiGetScriptStructure(projectId, { signal } = {}) {
  return readDrama(`${scriptPath(projectId)}/structure`, {}, signal);
}

export function apiPatchScriptStructure(projectId, { baseRevision, requestId, operations, signal }) {
  return writeDrama(`${scriptPath(projectId)}/structure`, 'PATCH', {
    ...dramaWriteVersion(baseRevision, requestId), operations,
  }, signal);
}

export function apiRefreshScriptBlueprint(projectId, { baseRevision, requestId, modelRef, instruction, signal }) {
  return writeDrama(`${scriptPath(projectId)}/structure/blueprint/extractions`, 'POST', {
    ...dramaWriteVersion(baseRevision, requestId), modelRef: dramaModelRef(modelRef), instruction,
  }, signal);
}

export function apiResplitScriptStructure(projectId, input) {
  return writeDrama(`${scriptPath(projectId)}/structure/resplit`, 'POST', scriptTaskInput(input), input.signal);
}

export function apiRegenerateScriptEpisode(projectId, itemId, input) {
  return writeDrama(`${scriptPath(projectId)}/structure/items/${dramaId(itemId)}/regenerate`, 'POST', scriptTaskInput(input), input.signal);
}

export function apiPublishScriptStructure(projectId, { baseRevision, requestId, impactPolicy, signal }) {
  return writeDrama(`${scriptPath(projectId)}/structure/publish`, 'POST', {
    ...dramaWriteVersion(baseRevision, requestId), impactPolicy,
  }, signal);
}

export function apiReopenScriptDialogue(projectId, { baseRevision, requestId, signal }) {
  return writeDrama(`${scriptPath(projectId)}/reopen`, 'POST', dramaWriteVersion(baseRevision, requestId), signal);
}

export async function apiGetScriptRevisions(projectId, { signal } = {}) {
  return dramaItems(await readDrama(`${scriptPath(projectId)}/revisions`, {}, signal));
}

export function apiGetScriptRevision(projectId, revisionId, { signal } = {}) {
  return readDrama(`${scriptPath(projectId)}/revisions/${dramaId(revisionId)}`, {}, signal);
}

export function apiRestoreScriptRevision(projectId, { baseRevision, requestId, revisionId, signal }) {
  return writeDrama(`${scriptPath(projectId)}/restore`, 'POST', {
    ...dramaWriteVersion(baseRevision, requestId), revisionId: dramaId(revisionId),
  }, signal);
}

export function apiGetScriptTask(projectId, taskId, { signal } = {}) {
  return readDrama(`${dramaProjectPath(projectId)}/tasks/${dramaId(taskId)}`, {}, signal);
}

export function apiRecoverScriptEpisodeTasks(projectId, taskId, { requestId, baseRevision, signal }) {
  return writeDrama(`${dramaProjectPath(projectId)}/tasks/${dramaId(taskId)}/episode-recovery`, 'POST',
    dramaWriteVersion(baseRevision, requestId), signal);
}

export function apiGetOrCreateScriptDialogue(projectId, { modelRef, signal } = {}) {
  return writeDrama(`${scriptPath(projectId)}/dialogue`, 'POST', {
    modelRef: modelRef === undefined ? undefined : dramaModelRef(modelRef),
  }, signal);
}

export function apiAdoptScriptTurn(projectId, { baseRevision, requestId, conversationId, turnRequestId, signal }) {
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(turnRequestId ?? '')) throw new Error('未选择已完成的对话轮次');
  return writeDrama(`${scriptPath(projectId)}/adoptions`, 'POST', {
    ...dramaWriteVersion(baseRevision, requestId), conversationId: dramaId(conversationId), turnRequestId,
  }, signal);
}
