import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { transformWithOxc } from 'vite';
import { flush, hookFixture } from './lib/workbench-hook-harness.mjs';
import { deferred, mockFetch, request, storage } from './lib/mio-contract-harness.mjs';

const api = await import('../src/api/creation.js');
const assets = await import('../src/api/assets.js');
const voices = await import('../src/api/voices.js');
const references = await import('../src/api/WorkbenchReferences.js');
const parameters = await import('../src/utils/WorkbenchParameters.js');
const history = await import('../src/utils/WorkbenchHistory.js');
const pending = await import('../src/utils/CreationPendingStore.js');
const { readWorkbenchPending, writeWorkbenchPending } = pending;
const { assetPickerCertifiedTypes } = await import('../src/components/assets/AssetPickerData.js');
const { videoEditPayload } = await import('../src/api/VideoEdit.js');
const { getClonePresentation } = await import('../src/utils/VoiceClonePolicy.js');

const uuid = n => 'a0000000-0000-4000-8000-' + n.toString(16).padStart(12, '0');
const body = call => JSON.parse(call.options.body);
const imageSpec = {
  supportedOperations: ['generate', 'edit', 'outpaint'],
  allowedSizes: ['1024x1024'], allowedAspectRatios: ['1:1'], maxN: 4, allowExplicitN: false,
  maxReferenceImages: 2, allowGenerateReferences: true, allowCustomDimensions: false,
  allowMaskPng: true, allowOutpaintGeometry: false, requiresAsync: true,
};
const baseVideoSpec = {
  ratios: ['16:9'], resolutions: ['720p'], durations: [4, 8], referenceDurations: [4], audioSettings: [],
  maxImages: 3, maxVideos: 3, maxAudios: 3, maxInputs: 6, maxSubjects: 0, maxSubjectImages: 0,
  generateAudio: true, maxPromptCodepoints: 5000, certifiedImages: false, certifiedVideos: false,
};
const videoMode = (mode, overrides = {}) => ({ mode, supported: true, parameters: { ...baseVideoSpec, ...overrides } });
const audioSpec = {
  speed: { min: 0.5, max: 2, default: 1 }, volume: { min: 0.1, max: 10, default: 1 },
  pitch: { min: -12, max: 12, default: 0 }, formats: ['mp3', 'wav'], defaultFormat: 'mp3',
  textMaxCodePoints: 8, textMaxBytes: 16, emotions: ['happy'],
  textMarkers: { pause: true, interjections: ['laughs'], segmentedEmotion: false },
  voiceModify: { pitch: { min: -100, max: 100 }, formats: ['mp3'], soundEffects: ['lofi_telephone'] },
};
const element = (type, props, ...children) => ({ type, props, children });
function find(node, accepts) {
  if (Array.isArray(node)) {
    for (const child of node) { const match = find(child, accepts); if (match) return match; }
  } else if (node && typeof node === 'object') {
    if (accepts(node)) return node;
    return find(node.children, accepts);
  }
}

async function components(path, names, imports) {
  const source = (await readFile(new URL(path, import.meta.url), 'utf8'))
    .replace(/^import .*\n/gm, '').replace(/export (default )?/g, '');
  const { code } = await transformWithOxc(source, 'Component.jsx', { jsx: { runtime: 'classic', pragma: 'element', pragmaFrag: 'Fragment' } });
  const env = { element, Fragment: 'fragment', ...imports };
  return new Function(...Object.keys(env), code + '\nreturn {' + names.join(',') + '};')(...Object.values(env));
}

test('生图能力只读 image.parameters，开放边界和 async 以声明为准，载荷只含允许字段', async () => {
  const spec = parameters.imageCapabilities({ image: {
    parameters: imageSpec,
    adaptation: { metadata: { image: { async: { operations: ['edit'] } } } },
  } });
  assert.deepEqual(spec.operations, ['generate', 'edit']);
  assert.equal(spec.async, undefined);
  assert.equal(parameters.imagePayloadParameters({ operation: 'generate', prompt: '山', n: 1 }, spec).async, true);
  assert.equal(Object.hasOwn(parameters.imagePayloadParameters({ prompt: '山', n: 1 }, spec), 'n'), false);
  assert.throws(() => parameters.imagePayloadParameters({ prompt: '山', size: '1536x1024' }, spec), /size/);
  assert.throws(() => parameters.imagePayloadParameters({ prompt: '山', n: 2 }, spec), /参数 n/);
  assert.throws(() => parameters.imagePayloadParameters({ prompt: '山', imageAssetIds: [uuid(1), uuid(1)] }, spec), /重复/);
  assert.throws(() => parameters.imagePayloadParameters({ operation: 'edit', prompt: '山', imageAssetId: uuid(1), imageAssetIds: [uuid(2)] }, spec), /单一/);
  const second = parameters.imageCapabilities({ image: { parameters: { ...imageSpec, requiresAsync: false, allowCustomDimensions: true, allowOutpaintGeometry: true, async: { operations: ['edit'] } } } });
  assert.equal(second.operations.at(-1), 'outpaint');
  assert.equal(parameters.imagePayloadParameters({ operation: 'edit', prompt: '补画', size: '1536x1024', async: true, imageAssetId: uuid(1), maskAssetId: uuid(2) }, second).size, '1536x1024');
  const calls = mockFetch([{ jobId: uuid(7), status: 'accepted' }]);
  await api.apiSubmitWorkbenchImage({
    requestId: uuid(9), modelRef: 'model-a', source: 'ignore', session_id: 'ignore',
    parameters: { prompt: '山', imageAssetIds: [uuid(1)], async: true, attachmentUrl: 'blob:ignore', save_to_assets: true },
  });
  assert.equal(calls[0].url, '/api/v1/compute/images');
  assert.deepEqual(body(calls[0]), { requestId: uuid(9), modelRef: 'model-a', parameters: { prompt: '山', imageAssetIds: [uuid(1)], async: true } });
});

test('能力控件、认证图片和认证视频显隐由当前接口返回决定', async () => {
  const { WorkbenchImageControls, WorkbenchVideoControls, WorkbenchAudioControls, ParameterSelect } = await components(
    '../src/components/creation/WorkbenchControls.jsx', ['WorkbenchImageControls', 'WorkbenchVideoControls', 'WorkbenchAudioControls', 'ParameterSelect'],
    { Button: 'button', Select: 'select', CreationDubbingAdvancedToolbar: 'actions', VIDEO_MODE_LABELS: parameters.VIDEO_MODE_LABELS },
  );
  const patch = () => {};
  const image = parameters.imageCapabilities({ image: { parameters: imageSpec } });
  const imageTree = WorkbenchImageControls({ spec: image, values: { operation: 'edit' }, patch });
  assert.ok(find(imageTree, node => node.props?.children === 'PNG 蒙版' || node.children.includes('PNG 蒙版')));
  assert.equal(find(imageTree, node => node.props?.label === '张数'), undefined);
  const v = videoMode('full', { certifiedVideos: true, ratios: [] });
  assert.deepEqual(parameters.videoModes({ available: false, modes: [v] }), []);
  assert.deepEqual(parameters.videoModes({ available: true, modes: [v] }), [v]);
  assert.equal(parameters.videoReferenceControls(v).certifiedVideos, true);
  assert.equal(parameters.videoReferenceControls(v).certifiedImages, false);
  assert.deepEqual(assetPickerCertifiedTypes(['image', 'video', 'audio'], { certifiedImages: false, certifiedVideos: true, model: 'unrelated-model' }), ['video']);
  assert.deepEqual(assetPickerCertifiedTypes(['image', 'video'], { certifiedImages: false, certifiedVideos: false, model: 'doubao-seedance-2.0' }), []);
  assert.deepEqual(assetPickerCertifiedTypes(['image', 'video'], { model: 'doubao-seedance-2.0' }), ['image', 'video']);
  const video = WorkbenchVideoControls({ modes: [v], mode: v, values: {}, patch });
  assert.equal(ParameterSelect(find(video, node => node.props?.label === '比例').props), null);
  const audio = WorkbenchAudioControls({ spec: audioSpec, values: { pitch: 0 }, patch, expanded: true, prompt: {}, promptCount: 0 });
  const actions = find(audio, node => node.type === 'actions');
  assert.equal(actions.props.showEmotion, false);
  assert.equal(actions.props.showPause, true);
  assert.equal(actions.props.showInterjections, true);
  assert.equal(find(audio, node => node.props?.label === '音调').props.value, 0);
  const unavailableEffects = WorkbenchAudioControls({ spec: audioSpec, values: { format: 'wav' }, patch, expanded: true, prompt: {} });
  assert.equal(find(unavailableEffects, node => node.props?.label === '叠加效果器'), undefined);
});

test('首尾帧从输入弹窗透传为单选图片且关闭清理；认证来源对该次选择禁用', async () => {
  const { CreationInputOverlays } = await components('../src/components/creation/CreationInputOverlays.jsx', ['CreationInputOverlays'], {
    CreationAssetPickerModal: 'workbenchPicker', DubbingVoiceModal: 'voiceModal',
  });
  const { CreationAssetPickerModal } = await components('../src/components/creation/CreationAssetPickerModal.jsx', ['CreationAssetPickerModal'], { AssetPickerModal: 'picker' });
  let cleared = 0;
  const tree = CreationInputOverlays({ frameAssetTarget: 'lastFrame', certifiedImages: true, certifiedVideos: true,
    assetPickerOpen: true, onFrameAssetTargetClear: () => cleared++, onAssetConfirm: () => false });
  const pickerProps = CreationAssetPickerModal(find(tree, node => node.type === 'workbenchPicker').props).props;
  assert.equal(pickerProps.selectionMode, 'single');
  assert.equal(pickerProps.accept, 'image');
  assert.equal(pickerProps.certifiedImages, false);
  assert.equal(pickerProps.certifiedVideos, false);
  assert.equal(pickerProps.onConfirm([]), false);
  pickerProps.onClose();
  assert.equal(cleared, 1);
});

test('视频参考按顺序混用单源资产和认证素材；模式及上限由声明约束', async () => {
  const video = videoMode('full', { certifiedVideos: true });
  const media = { [uuid(2)]: { mediaType: 'video' } };
  const raw = { mode: 'full', prompt: '走路', durationSeconds: 4,
    references: [{ assetId: uuid(1), mediaType: 'image', role: 'reference_image', url: 'https://temporary.test/ignored' },
      { materialId: uuid(2), title: '本地显示名称' }, { assetId: uuid(3), mediaType: 'audio' }] };
  const allowed = parameters.videoPayloadParameters(raw, video, media);
  const calls = mockFetch([{ id: uuid(8), state: 'accepted' }]);
  await api.apiSubmitWorkbenchVideo({ requestId: uuid(4), modelRef: 'v-model', expectedCapabilitiesVersion: 'v1', source: 'ignore', parameters: allowed });
  assert.deepEqual(body(calls[0]), {
    requestId: uuid(4), modelRef: 'v-model', expectedCapabilitiesVersion: 'v1',
    parameters: { mode: 'full', prompt: '走路', durationSeconds: 4, references: [
      { assetId: uuid(1), mediaType: 'image', role: 'reference_image' }, { materialId: uuid(2) }, { assetId: uuid(3), mediaType: 'audio' },
    ] },
  });
  assert.throws(() => parameters.packVideoReference({ assetId: uuid(1), materialId: uuid(2) }), /一种素材|一个已就绪/);
  assert.throws(() => parameters.videoPayloadParameters({ ...raw, references: [] }, video, media), /至少/);
  assert.throws(() => parameters.videoPayloadParameters(raw, videoMode('full'), media), /认证/);
  const mixed = { mode: 'video_ref', prompt: '镜头', references: [
    { assetId: uuid(1), mediaType: 'video' }, { assetId: uuid(4), mediaType: 'video' },
    { assetId: uuid(2), mediaType: 'image' }, { assetId: uuid(3), mediaType: 'audio' },
  ] };
  assert.equal(parameters.videoPayloadParameters(mixed, videoMode('video_ref')).references.length, 4);
  assert.throws(() => parameters.videoPayloadParameters(mixed, videoMode('video_ref', { maxVideos: 1 })), /数量/);
  assert.throws(() => parameters.videoPayloadParameters({ ...mixed, references: mixed.references.slice(2) }, videoMode('video_ref')), /至少需要/);
});

test('视频能力过期重读一次，禁止悄悄重发并给四类认证错误明确提示', async () => {
  const modelRef = 'one/link';
  const calls = mockFetch([
    () => Response.json({ error: { code: 'VIDEO_CAPABILITIES_STALE', message: 'stale' } }, { status: 409 }),
    { available: true, capabilitiesVersion: 'new' },
  ]);
  await assert.rejects(api.submitVersionedVideo({ modelRef, requestId: uuid(1), expectedCapabilitiesVersion: 'old',
    parameters: { mode: 'text_to_video', prompt: '文字' } }, { reload: async ref => api.apiGetWorkbenchVideoCapabilities(ref) }),
  { code: 'VIDEO_CAPABILITIES_STALE', message: /重新发送/ });
  assert.deepEqual(calls.map(call => [call.options.method ?? 'GET', call.url]), [
    ['POST', '/api/v1/compute/videos'], ['GET', '/api/v1/compute/video-capabilities/one%2Flink'],
  ]);
  for (const code of ['VIDEO_MATERIAL_MODE_UNSUPPORTED', 'MATERIAL_NOT_FOUND', 'MATERIAL_NOT_ACTIVE', 'MATERIAL_VERIFICATION_UNAVAILABLE']) {
    assert.match(api.workbenchErrorMessage({ code, message: code }), /认证素材/);
  }
});

test('配音统一提交、取消、恢复、作品查询与合法零，分段标记原文保持并明确校验', async () => {
  assert.deepEqual(parameters.audioParameterIssues({ pitch: 0, voiceModify: { pitch: 0 } }, audioSpec), []);
  assert.match(parameters.audioParameterIssues({ pitch: 0.5 }, audioSpec)[0], /pitch/);
  assert.match(parameters.audioParameterIssues({ voiceModify: {} }, audioSpec)[0], /voiceModify/);
  assert.throws(() => parameters.validateAudioText('😀😀😀😀😀', audioSpec), /字节/);
  assert.throws(() => parameters.validateAudioText('甲{开心}乙', audioSpec), /分段情绪/);
  const calls = mockFetch([{ jobId: uuid(4) }, {}, {}, { items: [], nextCursor: null }, { recordId: uuid(5) }]);
  await api.apiSubmitWorkbenchAudio({ requestId: uuid(3), modelRef: 'audio', voiceRef: uuid(2), text: '甲<#1#>乙',
    parameters: { pitch: 0, voiceModify: { pitch: 0, private: 'ignore' }, remoteUrl: 'blob:ignore' }, source: 'ignore' });
  await api.apiCancelWorkbenchAudio(uuid(4));
  await api.apiRecoverWorkbenchJob('audio', uuid(4));
  await api.apiListWorkbenchAudioRecords({ before: uuid(5), limit: 5 });
  await api.apiGetWorkbenchAudioRecord(uuid(5));
  assert.deepEqual(body(calls[0]), { requestId: uuid(3), modelRef: 'audio', voiceRef: uuid(2), text: '甲<#1#>乙',
    mode: 'standard', parameters: { pitch: 0, voiceModify: { pitch: 0 } } });
  assert.deepEqual(calls.slice(1, 3).map(body), [{}, {}]);
  assert.match(calls[3].url, /\/audio\/records\?before=.*&limit=5$/);
  assert.equal(calls[4].url, '/api/v1/audio/records/' + uuid(5));
});

test('录音样本复用 signed PUT 和 complete，克隆只传脚本标识；删除音色无正文也无 Content-Type', async () => {
  const file = new File(['fake WAV sample for transport'], 'voice.wav');
  const assetId = uuid(10);
  const headers = { 'x-cos-acl': 'private', 'x-cos-forbid-overwrite': 'true' };
  const calls = mockFetch([
    { assetId, uploadUrl: 'https://cos.test/put', uploadHeaders: headers },
    () => new Response('', { status: 200 }),
    { assetId, status: 'ready' },
    { jobId: uuid(20), voiceRef: uuid(21), status: 'queued' },
    () => new Response(null, { status: 204 }),
    { favorite: false }, { status: 'connected', count: 0 },
  ]);
  const input = { requestId: uuid(2), modelRef: 'clone', name: '  旁白  ', file, scriptId: 'S10',
    sampleAuthorization: true, tags: ['电台播音', '电台播音', '教学'], notes: '说明',
    recordingText: '不得传输', auditionText: '不得传输' };
  await voices.apiCloneRecordedVoice(input);
  await voices.apiDeleteCustomVoice(uuid(21));
  await voices.apiSetVoiceFavorite(uuid(22), false);
  await voices.apiRefreshVoices();
  assert.deepEqual(body(calls[0]), { filename: 'voice.wav', contentType: 'audio/wav', size: file.size });
  assert.deepEqual(calls[1].options.headers, headers);
  assert.equal(calls[1].options.credentials, 'omit');
  assert.deepEqual(body(calls[2]), {});
  assert.deepEqual(body(calls[3]), { requestId: uuid(2), modelRef: 'clone', sampleAssetId: assetId, name: '旁白',
    sampleAuthorization: true, previewTextVersion: 'voice_preview_zh_v1', scriptId: 'S10', scriptVersion: 'recording_zh_v1',
    tags: ['电台播音', '教学'], notes: '说明' });
  assert.equal(calls[4].options.method, 'DELETE');
  assert.equal(calls[4].options.body, undefined);
  assert.equal(calls[4].options.headers.has('Content-Type'), false);
  assert.deepEqual(body(calls[5]), { favorite: false });
  assert.deepEqual(body(calls[6]), {});
  assert.throws(() => voices.buildVoiceClonePayload({ ...input, scriptId: 'S00' }), /脚本/);
  assert.throws(() => voices.buildVoiceClonePayload({ ...input, sampleAuthorization: false }), /授权/);
});

test('重新编辑用 historyId 一次重签有序资产和认证身份，失效项可见，remote-only 仍可作为参考', async () => {
  const asset = uuid(1), remote = uuid(2), unavailable = uuid(3), historyId = uuid(4);
  const calls = mockFetch([{ assets: [{ assetId: asset, available: true, originalUrl: 'https://cos.test/ref', size: 67 },
    { assetId: unavailable, available: false }], materials: [{ materialId: remote, available: true, previewUnavailable: true }] }]);
  const item = { historyId, mediaType: 'video', sourceSnapshot: { modelRef: 'gone', parameters: { mode: 'full', prompt: '旧', obsoleteOption: true, references: [
    { assetId: asset, mediaType: 'image' }, { materialId: remote }, { assetId: unavailable, mediaType: 'audio' },
  ] } } };
  const restored = await history.restoreWorkbenchSnapshot(item, {
    resolve: assets.resolveAssets, getMaterial: async () => ({ state: 'active', assetType: 'image' }),
  });
  assert.deepEqual(body(calls[0]), { historyId, assetIds: [asset, unavailable], materialIds: [remote] });
  assert.deepEqual(restored.references.map(ref => [ref.assetId ?? ref.materialId, ref.available]), [[asset, true], [remote, true], [unavailable, false]]);
  assert.equal(restored.references[1].previewUnavailable, true);
  assert.equal(restored.references[1].assetId, undefined);
  assert.match(parameters.videoParameterIssues(restored.parameters, videoMode('full'), { [remote]: { mediaType: 'image' } })[0], /obsoleteOption/);
  assert.equal(restored.modelRef, 'gone');
  const audio = await history.restoreWorkbenchSnapshot({ historyId, mediaType: 'audio',
    sourceSnapshot: { modelRef: 'tts', voiceRef: uuid(7), text: '你好{开心}', mode: 'standard', parameters: { pitch: 0 } } }, {
    resolve: () => assert.fail('无引用不能发空 resolve'), getVoice: async () => { throw Object.assign(new Error('not found'), { status: 404 }); },
  });
  assert.equal(audio.voice.generationAvailable, false);
  assert.equal(audio.parameters.pitch, 0);
  assert.equal(audio.prompt, '你好{开心}');
});

test('按 taskId 和原输出索引归组，历史清空的 0 与视频时长 0 均保留', async () => {
  const rows = [{ historyId: uuid(1), taskId: uuid(7), outputIndex: 2 }, { historyId: uuid(2), taskId: uuid(8), outputIndex: 0 },
    { historyId: uuid(3), taskId: uuid(7), outputIndex: 0 }];
  const groups = history.groupWorkbenchHistory([...rows, rows[2]]);
  assert.deepEqual(groups.map(group => group.outputs.map(item => item.outputIndex)), [[0, 2], [0]]);
  assert.equal(history.toWorkbenchCard({ ...rows[1], mediaType: 'video', preview: { durationSeconds: 0 } }).duration, 0);
  const calls = mockFetch([{ clearedCount: 0 }]);
  assert.deepEqual(await assets.apiClearAssetHistory({ requestId: uuid(9), mediaType: 'video' }), { clearedCount: 0 });
  assert.deepEqual(body(calls[0]), { requestId: uuid(9), source: 'workbench', mediaType: 'video' });
});

test('非终态按账号持久化，观察到上游身份的图片同编号可恢复，初见 unknown 只查', async () => {
  const jobId = uuid(1);
  const ownerStorage = storage();
  const submitted = api.readWorkbenchJob('image', { jobId, status: 'submitted', outputs: [] });
  writeWorkbenchPending('user-a', submitted, ownerStorage);
  const [saved] = readWorkbenchPending('user-a', ownerStorage);
  assert.equal(saved.hasAsyncIdentity, true);
  assert.deepEqual(readWorkbenchPending('other', ownerStorage), []);
  const unknown = { jobId, status: 'unknown', outputs: [] };
  assert.equal(api.readWorkbenchJob('image', unknown).recoverable, false);
  assert.equal(api.readWorkbenchJob('image', unknown, saved.hasAsyncIdentity).recoverable, true);
  assert.equal(api.readWorkbenchJob('image', { jobId, status: 'materialization_failed' }).recoverable, true);
  const calls = mockFetch([unknown]);
  assert.equal((await api.apiGetWorkbenchJob('image', jobId)).jobId, jobId);
  assert.deepEqual(calls.map(call => [call.options.method ?? 'GET', call.url]), [['GET', '/api/v1/compute/images/' + jobId]]);
});

test('视频原图预检先于上传，保留 3600 万像素边界；专用媒体请求闭集', async () => {
  const pending = deferred();
  const localFile = new File(['png'], 'frame.png', { type: 'image/png' });
  const calls = mockFetch([{ assetId: uuid(1), uploadUrl: 'https://cos.test/put', uploadHeaders: {} },
    () => new Response('', { status: 200 }), { assetId: uuid(1), status: 'ready' }]);
  const task = references.prepareWorkbenchReferences('video', [{ file: localFile, slot: 'firstFrame', mediaType: 'image' }], {
    preflight: async originals => { assert.equal(originals[0].file, localFile); await pending.promise; },
  });
  await Promise.resolve();
  assert.equal(calls.length, 0);
  pending.resolve();
  assert.deepEqual(references.videoReferenceParameters(await task), { firstFrame: { assetId: uuid(1) } });
  assert.deepEqual(videoEditPayload({ mode: 'frame_extract', timestamp: 0 }), {
    operation: 'frames.extract', parameters: { mode: 'timestamps', timestamps: [0], maxFrames: 1 },
  });
  assert.deepEqual(videoEditPayload({ mode: 'trim', start_time: 0, end_time: 2, duration: 3 }), {
    operation: 'video.trim', parameters: { startSeconds: 0, endSeconds: 2 },
  });
  assert.throws(() => videoEditPayload({ mode: 'upscale' }), /尚未开放/);
});

test.before(() => request.setAuthSession({ userId: 'user-a', sessionId: 'session-a' }));

test('多图真实结果层跨页按任务渲染一张卡，选中稀疏输出后使用对应 historyId', async () => {
  let selection;
  const { CreationResultState, WorkbenchImageGroup } = await components(
    '../src/components/creation/CreationResultState.jsx', ['CreationResultState', 'WorkbenchImageGroup'], {
      useRef: current => ({ current }), useEffect: () => {}, useState: initial => [selection ?? initial, value => { selection = value; }],
      TextButton: 'text-button', Button: 'button', ListLoading: 'list-loading',
      CreationAudioResultCard: 'audio', CreationImageResultCard: 'image-card', CreationVideoResultCard: 'video',
    },
  );
  const firstPage = [{ historyId: uuid(10), taskId: uuid(1), outputIndex: 2, mediaType: 'image', available: true },
    { historyId: uuid(11), taskId: uuid(2), outputIndex: 0, mediaType: 'image', available: true }];
  const later = [{ historyId: uuid(12), taskId: uuid(1), outputIndex: 0, mediaType: 'image', available: true }];
  const groups = history.groupWorkbenchHistory([...firstPage, ...later]).map(item => ({ ...item, outputs: item.outputs.map(history.toWorkbenchCard) }));
  let saving;
  const tree = CreationResultState({ groups, cards: groups.flatMap(item => item.outputs), makeImageEditAction: () => {}, onSave: card => { saving = card.historyId; } });
  const grid = tree.children[0];
  assert.equal(grid.children[0].length, 2);
  const grouped = find(grid, node => node.type === WorkbenchImageGroup);
  assert.deepEqual(grouped.props.group.outputs.map(card => card.outputIndex), [0, 2]);
  assert.equal(find(WorkbenchImageGroup(grouped.props), node => node.type === 'image-card').props.historyId, later[0].historyId);
  find(WorkbenchImageGroup(grouped.props), node => node.props?.['aria-label'] === '查看第 3 张图片').props.onClick();
  find(WorkbenchImageGroup(grouped.props), node => node.type === 'image-card').props.onToggleFavorite();
  assert.equal(saving, firstPage[0].historyId);
});

test('同一主体有多图，首尾帧可使用同一图片，草稿重签故障保留原文本、参数和身份', async () => {
  const image = uuid(1);
  const videoRefs = references.videoReferenceParameters([
    { assetId: uuid(1), subject: '领队', mediaType: 'image' },
    { assetId: uuid(2), subject: '领队', mediaType: 'image' },
  ]);
  assert.deepEqual(videoRefs, { subjects: [{ name: '领队', images: [{ assetId: uuid(1) }, { assetId: uuid(2) }] }] });
  const subjects = videoMode('reference_subjects', { maxSubjects: 1, maxSubjectImages: 2, maxImages: 2 });
  assert.deepEqual(parameters.videoPayloadParameters({ ...videoRefs, mode: 'reference_subjects', prompt: '走路 [@领队]' }, subjects).subjects, videoRefs.subjects);
  assert.throws(() => parameters.videoPayloadParameters({ mode: 'reference_subjects', prompt: '走路', subjects: [{ name: '字'.repeat(60), images: [{ assetId: image }] }] }, subjects), /128 字节/);
  const last = { firstFrame: { assetId: image }, lastFrame: { assetId: image }, mode: 'start_end', prompt: '循环' };
  assert.deepEqual(parameters.videoPayloadParameters(last, videoMode('start_end')), last);
  const { resolveWorkbenchDraft } = await import('../src/components/creation/WorkbenchDraft.js');
  const draft = { modelRef: 'sample', prompt: '不能覆盖的原稿', parameters: { ratio: '16:9' }, references: [{ assetId: image, mediaType: 'image' }] };
  const restored = await resolveWorkbenchDraft(draft, { readReference: async () => {
    throw Object.assign(new Error('暂时无法重签'), { status: 503 });
  } });
  assert.equal(restored.prompt, draft.prompt);
  assert.deepEqual(restored.parameters, draft.parameters);
  assert.equal(restored.references[0].assetId, image);
  assert.equal(restored.references[0].available, false);
  const retried = await resolveWorkbenchDraft(restored, { readReference: async item => ({ ...item, available: true, originalUrl: 'https://cos.test/retry' }) });
  assert.equal(retried.references[0].available, true);
  assert.equal(retried.references[0].readError, '');
});

test('三种音色查询与试听身份兼容，标签和备注使用 Unicode 码点', async () => {
  const base = { requestId: uuid(1), modelRef: 'clone', sampleAssetId: uuid(2), sampleAuthorization: true, scriptId: 'S09', name: '试听', tags: ['😀'.repeat(12)], notes: '😀'.repeat(200) };
  const clone = voices.buildVoiceClonePayload(base);
  assert.equal([...clone.tags[0]].length, 12);
  assert.equal([...clone.notes].length, 200);
  assert.throws(() => voices.buildVoiceClonePayload({ ...base, tags: ['😀'.repeat(13)] }), /12/);
  assert.throws(() => voices.buildVoiceClonePayload({ ...base, notes: '😀'.repeat(201) }), /200/);
  const calls = mockFetch([{ items: [], nextCursor: 'next-a' }, { items: [], nextCursor: null }, { items: [], nextCursor: null },
    { assets: [{ assetId: uuid(3), available: false }], materials: [] }]);
  for (const source of ['system', 'voice_cloning', 'voice_generation']) {
    await voices.apiListAudioVoices({ search: '声线', source, favorite: false, limit: 3, cursor: source === 'system' ? 'opaque' : undefined });
  }
  assert.deepEqual(calls.slice(0, 3).map(call => new URL(call.url, 'https://mio.test').searchParams.get('source')),
    ['system', 'voice_cloning', 'voice_generation']);
  assert.match(calls[0].url, /favorite=false&limit=3&cursor=opaque/);
  await assert.rejects(voices.apiResolveVoicePreview(uuid(3)), /暂不可用/);
  assert.deepEqual(body(calls[3]).assetIds, [uuid(3)]);
});

test('刷新后在对应音色卡恢复原克隆任务，未知配音可以请求停止，控制动作按同一编号去重', async () => {
  const cloneId = uuid(31), voiceRef = uuid(32), audioId = uuid(33), otherVoice = uuid(34);
  const clone = { jobId: cloneId, voiceRef, kind: 'clone', status: 'materializing', recoverable: true, errorCode: 'AUDIO_UPLOAD_FAILED' };
  const ready = { ...clone, status: 'ready', recoverable: false, errorCode: null, outputs: [{ index: 0, assetId: uuid(35) }] };
  const audio = { jobId: audioId, voiceRef: otherVoice, kind: 'tts', status: 'unknown', cancelRequested: false };
  const cancelled = { ...audio, cancelRequested: true };
  const voice = { voiceRef, source: 'voice_cloning', cloneStatus: 'pending', name: '原克隆音色', generationAvailable: false };
  const recoveredVoice = { ...voice, cloneStatus: 'ready', generationAvailable: true };
  const recoverGate = deferred();
  globalThis.localStorage = storage();
  writeWorkbenchPending('user-a', api.readWorkbenchJob('clone', { ...clone, status: 'queued', recoverable: false }));
  writeWorkbenchPending('user-a', api.readWorkbenchJob('audio', audio));
  assert.equal(readWorkbenchPending('user-a')[0].voiceRef, voiceRef);
  const calls = mockFetch([clone, audio, () => recoverGate.promise, ready, recoveredVoice, cancelled, cancelled]);
  const hook = await hookFixture('../../src/components/creation/useCreationGeneration.js', 'useCreationGeneration',
    { ...api, ...pending, ...request });
  const props = { userId: 'user-a', onPublished: () => assert.fail('克隆与未知配音都不发布到瀑布流'),
    onReport: (_kind, message) => assert.fail(message) };
  hook.render(props);
  await flush();
  assert.equal(calls.length, 2);

  const state = [];
  let position = 0;
  const useState = initial => {
    const index = position++;
    if (!(index in state)) state[index] = typeof initial === 'function' ? initial() : initial;
    return [state[index], value => { state[index] = typeof value === 'function' ? value(state[index]) : value; }];
  };
  const { AccountDubbingVoiceModal } = await components('../src/components/creation/CreationDubbingVoiceModal.jsx',
    ['AccountDubbingVoiceModal'], {
      useState, useEffect() {}, useRef: value => ({ current: value }), useCallback: callback => callback,
      useCustomVoiceStore: selector => selector({ jobs: [{ id: cloneId, voiceRef }] }),
      useAssetCursor: () => ({ items: [voice, { ...voice, voiceRef: otherVoice, name: '另一音色' }] }),
      ...voices, getAuthSessionGeneration: request.getAuthSessionGeneration,
      createPortal: node => node, document: { body: {} }, Button: 'Button', Select: 'Select', Checkbox: 'Checkbox',
      DubbingVoiceFilters: 'DubbingVoiceFilters', DubbingVoiceCard: 'DubbingVoiceCard',
      getLanguageFilterOptions: query => query, getLanguageDisplayName: value => value,
    });
  const { DubbingVoiceCard } = await components('../src/components/creation/DubbingVoiceCard.jsx', ['DubbingVoiceCard'], {
    useState: value => [typeof value === 'function' ? value() : value, () => {}], useEffect() {}, useRef: value => ({ current: value }),
    Button: 'Button', FavoriteIcon: 'FavoriteIcon', LoaderCircle: 'LoaderCircle', getClonePresentation,
    getVoicePreviewState: () => ({ status: 'idle' }),
  });
  const renderVoices = () => {
    position = 0;
    const current = hook.render(props);
    return AccountDubbingVoiceModal({ cloneJobs: current.jobs.filter(job => job.type === 'clone'),
      onRecoverClone: job => current.control(job, 'recover'), showToast: (_kind, message) => assert.fail(message) });
  };
  find(renderVoices(), node => node.props?.role === 'tab' && node.children.includes('我的音色')).props.onClick();
  const cards = renderVoices();
  const voiceIds = [];
  find(cards, node => {
    if (node.type === 'DubbingVoiceCard') voiceIds.push(node.props.voice.id);
    return false;
  });
  assert.deepEqual(voiceIds, [voiceRef, otherVoice]);
  assert.equal(find(cards, node => node.props?.voice?.id === otherVoice).props.onRecover, undefined);
  const row = find(cards, node => node.props?.voice?.id === voiceRef);
  const button = find(DubbingVoiceCard(row.props), node => node.children?.includes('恢复原克隆任务'));
  const event = { stopPropagation() {} };
  const first = button.props.onClick(event);
  await flush();
  const duplicate = button.props.onClick(event);
  await flush();
  assert.equal(calls.length, 3);
  recoverGate.resolve(Response.json(ready));
  await Promise.all([first, duplicate]);
  await flush();
  const updated = find(renderVoices(), node => node.props?.voice?.id === voiceRef);
  assert.equal(updated.props.voice.cloneStatus, 'ready');
  assert.equal(updated.props.onRecover, undefined);
  assert.deepEqual(readWorkbenchPending('user-a').map(job => job.type), ['audio']);

  const { WorkbenchJobNotices } = await components('../src/components/creation/WorkbenchJobNotices.jsx', ['WorkbenchJobNotices'], {
    Button: 'Button', TextButton: 'TextButton', canCancelWorkbenchAudio: api.canCancelWorkbenchAudio,
  });
  const current = hook.render(props);
  const audioJobs = current.jobs.filter(job => job.type === 'audio');
  const stop = find(WorkbenchJobNotices({ jobs: audioJobs, onAction: current.control }), node => node.children?.includes('停止配音'));
  await stop.props.onClick();
  await flush();
  await current.control(audioJobs[0], 'cancel');
  const next = hook.render(props);
  const notices = WorkbenchJobNotices({ jobs: next.jobs.filter(job => job.type === 'audio'), onAction: next.control });
  assert.ok(find(notices, node => node.children?.includes('已请求停止')));
  assert.equal(find(notices, node => node.children?.includes('停止配音')), undefined);
  assert.deepEqual(calls.map(call => [call.options.method ?? 'GET', call.url]), [
    ['GET', '/api/v1/audio/jobs/' + cloneId], ['GET', '/api/v1/audio/jobs/' + audioId],
    ['POST', '/api/v1/audio/jobs/' + cloneId + '/recover'], ['GET', '/api/v1/audio/jobs/' + cloneId],
    ['GET', '/api/v1/audio/voices/' + voiceRef],
    ['POST', '/api/v1/audio/jobs/' + audioId + '/cancel'], ['GET', '/api/v1/audio/jobs/' + audioId],
  ]);
  for (const call of calls.filter(item => item.options.method === 'POST')) assert.deepEqual(body(call), {});
  hook.unmount();
});

test('本地引用替换、移除和卸载释放预览，卸载后迟到结果不重新创建 ObjectURL', async () => {
  const opened = [], released = [];
  const hook = await hookFixture('../../src/components/creation/useWorkbenchReferences.js', 'useWorkbenchReferences', {
    mediaFile: file => file, checkImageReferenceSizes: parameters.checkImageReferenceSizes,
    URL: { createObjectURL: () => { const url = 'blob:' + opened.length; opened.push(url); return url; },
      revokeObjectURL: url => released.push(url) },
  });
  const file = new File(['image'], 'first.png', { type: 'image/png' });
  const report = () => assert.fail('不应出现上传提示');
  const view = hook.render('image', report);
  assert.equal(view.addFiles([file], () => {}), true);
  const [entry] = hook.render('image', report).items;
  const { referenceForDraft } = await import('../src/components/creation/useWorkbenchReferences.js');
  assert.doesNotMatch(JSON.stringify(referenceForDraft(entry)), /blob:/);
  view.remove(entry._uid);
  assert.deepEqual(released, ['blob:0']);
  view.replace([{ ...entry, _uid: 'replacement' }]);
  hook.unmount();
  view.replace([{ ...entry, _uid: 'late' }]);
  assert.deepEqual(opened, ['blob:0', 'blob:1']);
  assert.deepEqual(released, opened);
});
