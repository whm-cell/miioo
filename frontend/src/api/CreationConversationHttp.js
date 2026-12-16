import { requestJson, getAuthSessionGeneration, assertAuthSessionGeneration } from './request.js';
import { apiUploadMediaAsset, apiResolveMediaDownload } from './MediaAssets.js';
import { assetManagementApi } from './assetManagement.js';
import { downloadResolvedAsset } from './assetDownload.js';
import { createConversationAdapter } from './CreationConversationAdapter.js';

const root = '/api/v1/creation';
const sessionPath = id => root + '/sessions/' + encodeURIComponent(id);
const turnPath = id => root + '/turns/' + encodeURIComponent(id);
const kinds = { image: 'image.generate', video: 'video.generate', dubbing: 'audio.generate' };
const jobs = { image: '/api/v1/compute/images/', video: '/api/v1/compute/videos/', audio: '/api/v1/audio/jobs/' };

function list(path, { cursor, limit, watchTurnIds, signal }) {
  const query = new URLSearchParams();
  if (cursor) query.set('cursor', cursor);
  if (limit) query.set('limit', limit);
  if (watchTurnIds?.length) query.set('watchTurnIds', watchTurnIds.join(','));
  return requestJson(path + (query.size ? '?' + query : ''), { signal });
}

async function asset(file) {
  if (file instanceof Blob) {
    const upload = file.name ? file : new File([file], 'reference.' + file.type.split('/')[1], { type: file.type });
    return (await apiUploadMediaAsset(upload)).assetId;
  }
  if (!file.assetId) throw new Error('参考素材缺少资产编号，请重新选择');
  return file.assetId;
}

async function videoInput(input) {
  const { modelRef, files = [], firstFrameFile, lastFrameFile, liveMaterialFiles = [] } = input;
  const generation = getAuthSessionGeneration();
  const capabilities = await requestJson('/api/v1/generations/videos/capabilities?modelRef=' + encodeURIComponent(modelRef));
  assertAuthSessionGeneration(generation);
  const hasReferences = files.length || liveMaterialFiles.length || firstFrameFile || lastFrameFile;
  // 认证素材只属于 full 引用，不能被转换为普通主体图片。
  const mode = liveMaterialFiles.length ? 'full' : hasReferences ? input.generationMode : 'text_to_video';
  const selected = capabilities.modes?.find(item => item.mode === mode && item.supported);
  if (!capabilities.available || capabilities.modelRef !== modelRef || !capabilities.capabilitiesVersion || !selected) {
    throw new Error('当前视频模型或模式不可用，请重新选择');
  }
  const parameters = { mode, prompt: input.prompt };
  if (input.videoRatio) parameters.ratio = input.videoRatio;
  if (input.videoResolution) parameters.resolution = input.videoResolution;
  if (input.videoDuration) parameters.durationSeconds = Number.parseFloat(input.videoDuration);
  if (selected.parameters?.generateAudio && input.soundEnabled != null) parameters.generateAudio = input.soundEnabled;
  const refs = [...files, ...liveMaterialFiles];
  const [first, last, references] = await Promise.all([
    firstFrameFile && asset(firstFrameFile), lastFrameFile && asset(lastFrameFile),
    Promise.all(refs.map(async file => {
      if (file.isLiveMaterial) return { materialId: file.assetId };
      return { assetId: await asset(file), mediaType: file.type.split('/')[0] };
    })),
  ]);
  if (first) parameters.firstFrame = { assetId: first };
  if (last) parameters.lastFrame = { assetId: last };
  if (mode === 'reference_subjects') {
    parameters.subjects = references.map(({ assetId }, index) => ({ name: refs[index].name, images: [{ assetId }] }));
  } else if (references.length) parameters.references = references;
  return { modelRef, expectedCapabilitiesVersion: capabilities.capabilitiesVersion, parameters };
}

async function prepareSubmission({ mediaType, input }) {
  const { modelRef, sceneKey, prompt, files = [] } = input;
  if (!modelRef && !sceneKey) throw new Error('请选择可用的模型');
  if (mediaType === 'video') return videoInput(input);
  if (mediaType === 'dubbing') {
    const { speed, pitch, volume, voiceModify, voiceId } = input;
    return { modelRef, voiceRef: voiceId, text: prompt, mode: 'standard', parameters: { speed, pitch, volume, voiceModify } };
  }
  const parameters = { prompt };
  if (input.ratio) parameters.aspectRatio = input.ratio;
  if (input.resolution) parameters.size = input.resolution;
  if (input.count) parameters.n = Number.parseInt(input.count, 10);
  if (files.length) parameters.imageAssetIds = await Promise.all(files.map(asset));
  if (input.geometry) parameters.geometry = input.geometry;
  return sceneKey ? { sceneKey, parameters } : { modelRef, parameters };
}

function resolveReferences({ references, turnId }) {
  const assetIds = new Set();
  const materialIds = new Set();
  for (const ref of references) {
    if (ref.materialId) materialIds.add(ref.materialId);
    else assetIds.add(ref.assetId);
  }
  return requestJson('/api/v1/assets/resolve', {
    method: 'POST', body: { assetIds: [...assetIds], materialIds: [...materialIds], turnId },
  });
}

const getTurn = ({ turnId, signal }) => requestJson(turnPath(turnId), { signal });
async function updateTurn(args, operation) {
  const generation = getAuthSessionGeneration();
  await operation;
  assertAuthSessionGeneration(generation);
  return getTurn(args);
}
function taskAction(args, action) {
  return updateTurn(args, requestJson(jobs[args.mediaType] + encodeURIComponent(args.taskId) + '/' + action,
    { method: 'POST', body: {} }));
}

export const creationConversationTransport = createConversationAdapter({
  listSessions: args => list(root + '/sessions', args),
  listTurns: args => list(sessionPath(args.sessionId) + '/turns', args),
  listActiveTurns: args => list(root + '/turns/active', args),
  getTurn,
  rename: ({ sessionId, title }) => requestJson(sessionPath(sessionId), { method: 'PATCH', body: { title } }),
  delete: ({ sessionId }) => requestJson(sessionPath(sessionId), { method: 'DELETE', body: {} }),
  prepareSubmission,
  submit: ({ requestId, sessionId, mediaType, input }) => requestJson(root + '/turns', {
    method: 'POST', body: { requestId, ...(sessionId && { sessionId }), kind: kinds[mediaType], input },
  }),
  findSubmission: ({ requestId }) => requestJson(root + '/turns/by-request/' + encodeURIComponent(requestId)),
  resolveReferences,
  saveToAsset: ({ historyId }) => assetManagementApi.library.save([{ resource_type: 'generation_history', resource_id: historyId }]),
  deleteOutput: args => updateTurn(args, assetManagementApi.history.remove([args.historyId])),
  download: async ({ historyId }) => {
    let file;
    await downloadResolvedAsset(() => apiResolveMediaDownload({ kind: 'generation_history', historyId }),
      { save: blob => { file = blob; } });
    return file;
  },
  recover: args => taskAction(args, 'recover'),
  stopDubbing: args => taskAction(args, 'cancel'),
});
