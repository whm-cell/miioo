import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { deferred, mockFetch, request, storage } from './lib/mio-contract-harness.mjs';
import { hookFixture } from './lib/workbench-hook-harness.mjs';
import { OUTPAINT_SCENE, SMART_UPSCALE_OPERATION } from '../src/utils/MediaEditPolicy.js';
import { IMAGE_EDIT_SCENES } from '../src/utils/ProviderModelMessages.js';

const { apiCreateDramaShot, apiCopyDramaShot, apiDeleteDramaShot, apiEditDramaShotVideo, apiGenerateDramaShotImageEdit, apiGetDramaShotVideoEditRoutes, apiOrderDramaShots, apiCreateDramaShotCandidate, apiDeleteDramaShotCandidate, apiListDramaShotCandidates, apiListDramaShotCandidatesBatch, apiListDramaStoryboardVersions, apiPatchDramaShot, apiReadDramaStoryboard, apiRestoreDramaStoryboardVersion, apiSaveDramaShotImageEdit, apiSetDramaShotFinal } = await import('../src/api/dramaStoryboard.js');
const { applyStoryboardFinalization, dramaFinalizedCandidates } = await import('../src/utils/StoryboardFinalization.js');
const { assetRefId, buildDramaSubjectMap, dramaCreationChanges, dramaShotFieldChanges, findActiveMentionQuery, parseDramaSubjectMentions, parsePanelPromptMentions, serializeSubjectMentionEditor, showDramaPrompt, syncShotSubjectMainRefs, writeDramaPrompt } = await import('../src/utils/DramaShotFields.js');
const { default: buildStoryboardPrompt } = await import('../src/utils/buildStoryboardPrompt.js');
const { finishApplicableEpisodeStoryboards, finishDramaStoryboardTask, pendingDramaStoryboardTask, requireDirectorVersion, storyboardTaskErrorMessage } = await import('../src/utils/DramaStoryboardTasks.js');
const { chooseBatchStoryboardVideoMode, describeDramaShotImageEdit, dramaShotImageInput, dramaShotVideoInput, finishDramaShotMediaTask,
  getDramaShotMediaTasks, isDramaShotCandidateEdit } = await import('../src/utils/DramaShotMediaTasks.js');
const { finishDramaJianyingExport } = await import('../src/utils/DramaJianyingExport.js');
const { normalizeStoryboardModelList, storyboardPromptReferenceItems } = await import('../src/utils/storyboardModelAdapter.js');
const { apiGetModels, resolveEffectiveDefaultModel } = await import('../src/api/config.js');
const { insertStoryboardShot, moveStoryboardShot } = await import('../src/utils/storyboardShotUtils.js');
const { prepareImageEditDestination, bindImageEditResult } = await import('../src/api/ImageEditSave.js');
const { prepareImageEditCommand, resolveImageEditSelection } = await import('../src/api/ImageEdit.js');
const { isBackendStoryboardId } = await import('../src/utils/storyboardDataAdapter.js');

const uuid = value => `80000000-0000-4000-8000-${String(value).padStart(12, '0')}`;
const projectId = uuid(1), episodeId = uuid(2), ownerId = uuid(3), taskId = uuid(4), setId = uuid(5);
const shotId = uuid(6), subjectId = uuid(7), assetId = uuid(8), candidateId = uuid(9), secondCandidateId = uuid(10);
const videoId = uuid(11), voiceAsset = uuid(12), clipId = uuid(13);
const storyboard = `/api/v1/drama-episodes/${episodeId}/storyboard`;
const tasks = `/api/v1/drama-projects/${projectId}/tasks/${taskId}`;
const models = '/api/v1/providers/models?category=chat';
const media = '/api/v1/assets/resolve';
const idOf = call => JSON.parse(call.options.body).requestId;
const content = call => JSON.parse(call.options.body);
const set = { id: setId, episodeId, projectId, version: 2, revision: 3, isCurrent: true, sourceId: null };

test('手动分镜新增、复制、删除和整版本排序使用各自修订，保留原镜号与未显示行', async () => {
  const [nextShot, unseen, added, copied] = [20, 21, 22, 23].map(uuid);
  const original = [{ id: shotId, number: 7 }, { id: nextShot, number: 14 }, { id: unseen, number: 30 }];
  const nextSet = { ...set, revision: 5 };
  const created = { id: added, episodeId, shotNumber: 31, setRevision: 4 };
  const clone = { id: copied, episodeId, shotNumber: 32, setRevision: 6, finalImageAssetId: assetId, finalVideoAssetId: videoId };
  const calls = mockFetch([created, { set: nextSet, shots: [] }, clone, { id: copied, deleted: true, setRevision: 7 }]);
  const fields = { shotNumber: 31, framing: '全景', cameraMotion: '固定机位', angle: '平视拍摄', composition: '三分法构图', durationSeconds: 4 };
  assert.deepEqual(await apiCreateDramaShot(episodeId, { requestId: uuid(24), baseRevision: 3, fields }), created);
  const inserted = insertStoryboardShot(original, 1, { id: added, number: 31 });
  const reordered = moveStoryboardShot(inserted, shotId, unseen);
  assert.deepEqual(reordered.map(shot => shot.number), [31, 14, 7, 30]);
  assert.deepEqual(await apiOrderDramaShots(episodeId, { requestId: uuid(25), baseRevision: created.setRevision, shotIds: reordered.map(shot => shot.id) }), { set: nextSet, shots: [] });
  assert.deepEqual(await apiCopyDramaShot(nextShot, { requestId: uuid(26), baseRevision: 2 }), clone);
  await apiDeleteDramaShot(copied, { baseRevision: 1 });
  const base = '/api/v1/drama-shots/';
  assert.deepEqual(calls.map(call => [call.options.method, call.url]), [
    ['POST', `/api/v1/drama-episodes/${episodeId}/shots`], ['PUT', storyboard + '/order'],
    ['POST', base + nextShot + '/copies'], ['DELETE', base + copied],
  ]);
  assert.deepEqual(content(calls[0]), { requestId: uuid(24), baseRevision: 3, ...fields });
  assert.deepEqual(content(calls[1]), { requestId: uuid(25), baseRevision: 4, shotIds: [added, nextShot, shotId, unseen] });
  assert.deepEqual(content(calls[2]), { requestId: uuid(26), baseRevision: 2 });
  assert.deepEqual(content(calls[3]), { baseRevision: 1 });
});
const receipt = (requestId, extra = {}) => ({
  id: taskId, requestId, projectId, itemId: episodeId, action: 'storyboard_generate', state: 'succeeded',
  output: { storyboardSet: set }, ...extra,
});
const snapshotCommand = { action: 'storyboard_generate', baseSetRevision: 2, instruction: '保持原对白' };
const directorModelRef = 'chat:available';
const catalog = {
  provider: { enabled: true },
  items: [
    { modelRef: 'chat:skipped', isDefault: true, runnable: true, adaptation: { metadata: { contextWindow: 160000 } } },
    { modelRef: directorModelRef, runnable: true, adaptation: { metadata: { contextWindow: 160000 } } },
  ],
  defaults: [{ usage: 'chat', modelRef: directorModelRef, effective: true }],
};
const shotView = {
  id: shotId, projectId, episodeId, setId, shotNumber: 7, sortOrder: 0, revision: 3,
  description: '月下见面', framing: '特写', cameraMotion: '缓推镜头', angle: '平视拍摄', composition: '框架构图',
  durationSeconds: 7, lighting: '冷蓝轮廓光', ambientSound: '脚步', imagePrompt: '初始图片词', videoPrompt: '运镜词',
  dialogues: [{ speaker: '阿莲', text: '停一下', subjectId, speed: 1.25, voiceRef: 'voice:one' }], subjectIds: [subjectId],
  finalImageCandidateId: candidateId, finalVideoCandidateId: secondCandidateId,
  finalImageAssetId: assetId, finalVideoAssetId: videoId, audioClips: [{ id: clipId, assetId: voiceAsset, durationMs: 1200,
    dialogueIndex: 0, transcript: '停一下', voiceRef: 'voice:one', speed: 1.25, dialogueSpeed: 1.25 }],
  creationForm: { videoFramePrompt: '', firstFrameAssetId: assetId, lastFrameAssetId: null, references: [{ assetId, mediaType: 'image' }] },
  shotGoal: '形成悬念', emotionalTone: '注意', soundEffects: ['急促脚步'], bgmMood: '悬疑',
};

const fixtureAsset = (assetId, contentType) => ({ assetId, available: true, contentType, originalUrl: `https://mio.test/${assetId}` });

test('读取正式分集版本，保持镜号、原文、导演卡及独立定稿，按项目重签资产', async () => {
  const calls = mockFetch([{ set, shots: [shotView] }, { materials: [], assets: [fixtureAsset(assetId, 'image/png'),
    fixtureAsset(videoId, 'video/mp4'), fixtureAsset(voiceAsset, 'audio/mpeg')] }]);
  const result = await apiReadDramaStoryboard(projectId, episodeId);
  assert.deepEqual(calls.map(call => call.url), [storyboard, media]);
  assert.deepEqual(content(calls[1]), { assetIds: [assetId, videoId, voiceAsset], materialIds: [], dramaProjectId: projectId });
  assert.equal(result.set.revision, 3);
  const shot = result.shots[0];
  assert.equal(shot.episodeId, episodeId);
  assert.equal(shot.backendId, shotId);
  assert.equal(shot.number, 7);
  assert.equal(shot.params.duration, '7s');
  assert.equal(shot.narration.segments[0].lines, '停一下');
  assert.equal(shot.narration.segments[0].speed, 1.25);
  assert.equal(shot.narration.segments[0].audioUrl, `https://mio.test/${voiceAsset}`);
  assert.equal(shot.shotGoal, '形成悬念');
  assert.deepEqual(shot.mainRefs.map(ref => ref.subjectId), [subjectId]);
  assert.equal(shot.creationForm.video.frame_prompt, '');
  assert.equal(shot.storyboardImage.id, candidateId);
  assert.equal(shot.storyboardVideo.id, secondCandidateId);
});

const candidateBatch = '/api/v1/drama-shots/candidates/batch';

test('10 镜候选只请求一次并合签，单镜省略不影响其余镜头和空候选', async () => {
  const shotIds = Array.from({ length: 10 }, (_, i) => uuid(200 + i));
  const shots = {};
  const assets = [];
  for (const [i, id] of shotIds.entries()) {
    if (i === 4) continue;
    const item = { id: uuid(300 + i), shotId: id, mediaType: 'image', assetId: uuid(400 + i), displayPrompt: '分镜' + i };
    shots[id] = { revision: 3, finalImageCandidateId: i ? item.id : null, finalVideoCandidateId: null, items: i ? [item] : [] };
    if (i) assets.push(fixtureAsset(item.assetId, 'image/png'));
  }
  const calls = mockFetch([{ shots }, { materials: [], assets }]);
  const result = await apiListDramaShotCandidatesBatch(projectId, [...shotIds, shotIds[0]]);
  assert.deepEqual(calls.map(call => [call.options.method, call.url]), [['POST', candidateBatch], ['POST', media]]);
  assert.deepEqual(content(calls[0]), { shotIds });
  assert.deepEqual(content(calls[1]), { dramaProjectId: projectId, assetIds: assets.map(item => item.assetId), materialIds: [] });
  assert.deepEqual(Object.keys(result), Object.keys(shots));
  assert.deepEqual(result[shotIds[0]], []);
  assert.equal(Object.hasOwn(result, shotIds[4]), false);
  assert.deepEqual(result[shotIds[9]].map(item => [item.id, item.is_finalized, item.prompt, item.url]),
    [[uuid(309), true, '分镜9', assets.at(-1).originalUrl]]);
});

test('分镜候选先校验所有 UUID 并去重，按 100 镜分片，跨片同一资产只签一次', async () => {
  const ids = Array.from({ length: 119 }, (_, i) => uuid(500 + i));
  const invalid = mockFetch([]);
  await assert.rejects(apiListDramaShotCandidatesBatch(projectId, []), /非空/);
  for (const bad of ['abcdefAB-1234-4567-89ab-000000000000', uuid(1).replace('-4000-', '-1000-'), null]) {
    await assert.rejects(apiListDramaShotCandidatesBatch(projectId, [...ids, bad]), /编号无效/);
  }
  assert.equal(invalid.length, 0);
  const shared = uuid(660);
  const list = i => ({ revision: 1, finalImageCandidateId: null, finalVideoCandidateId: uuid(700 + i),
    items: [{ id: uuid(700 + i), shotId: ids[i], mediaType: 'video', assetId: shared }] });
  const calls = mockFetch([
    { shots: { [ids[0]]: list(0) } }, { shots: { [ids[118]]: list(118) } },
    { materials: [], assets: [fixtureAsset(shared, 'video/mp4')] },
  ]);
  const result = await apiListDramaShotCandidatesBatch(projectId, [ids[0], ...ids, ids[118]]);
  assert.deepEqual(calls.map(call => [call.options.method, call.url, content(call)]), [
    ['POST', candidateBatch, { shotIds: ids.slice(0, 100) }],
    ['POST', candidateBatch, { shotIds: ids.slice(100) }],
    ['POST', media, { dramaProjectId: projectId, assetIds: [shared], materialIds: [] }],
  ]);
  assert.deepEqual(Object.values(result).map(([item]) => [item.id, item.is_finalized]), [[uuid(700), true], [uuid(818), true]]);
});

test('批量入口即使仅一镜也走 POST，全部省略时不签名、不回退逐镜读取', async () => {
  const calls = mockFetch([{ shots: {} }]);
  assert.deepEqual(await apiListDramaShotCandidatesBatch(projectId, [shotId]), {});
  assert.deepEqual(calls.map(call => [call.options.method, call.url, content(call)]), [['POST', candidateBatch, { shotIds: [shotId] }]]);
});

test('候选读取使用镜头真实编号并记录两种定稿位，未定稿候选仍可回读', async () => {
  const items = [
    { id: candidateId, assetId, mediaType: 'image', displayPrompt: '实际图片词' },
    { id: secondCandidateId, assetId: videoId, mediaType: 'video' },
    { id: uuid(27), assetId: uuid(28), mediaType: 'video' },
  ];
  const calls = mockFetch([{ finalImageCandidateId: candidateId, finalVideoCandidateId: secondCandidateId, items }, {
    materials: [], assets: items.map(item => fixtureAsset(item.assetId, `${item.mediaType}/test`)),
  }]);
  const candidates = await apiListDramaShotCandidates(projectId, shotId);
  assert.deepEqual(calls.map(call => call.url), [`/api/v1/drama-shots/${shotId}/candidates`, media]);
  assert.deepEqual(candidates.map(item => [item.id, item.is_finalized]), [[candidateId, true], [secondCandidateId, true], [uuid(27), false]]);
  assert.equal(candidates[0].prompt, '实际图片词');
});

test('候选登记及图视频定稿分别使用已登记资产和实际修订，取消图片保持视频定稿', async () => {
  const imageCandidate = { id: candidateId, assetId, mediaType: 'image' };
  const videoCandidate = { id: secondCandidateId, assetId: videoId, mediaType: 'video' };
  const signed = { materials: [], assets: [fixtureAsset(assetId, 'image/png'), fixtureAsset(videoId, 'video/mp4')] };
  const calls = mockFetch([
    { ...imageCandidate, revision: 4 }, { candidateId, mediaType: 'image', revision: 5 },
    { finalImageCandidateId: candidateId, finalVideoCandidateId: secondCandidateId, items: [imageCandidate, videoCandidate] }, signed,
    { candidateId: null, mediaType: 'image', revision: 6 },
    { finalImageCandidateId: null, finalVideoCandidateId: secondCandidateId, items: [imageCandidate, videoCandidate] }, signed,
    { id: candidateId, revision: 7, deleted: true },
  ]);
  const candidate = await apiCreateDramaShotCandidate(shotId, { requestId: uuid(95), baseRevision: 3, assetId, mediaType: 'image', source: 'library_selected' });
  const finalized = await apiSetDramaShotFinal(shotId, { requestId: uuid(96), baseRevision: candidate.revision, mediaType: 'image', candidateId });
  const both = await apiListDramaShotCandidates(projectId, shotId);
  assert.deepEqual(applyStoryboardFinalization(both, dramaFinalizedCandidates(both)).map(item => item.is_finalized), [true, true]);
  const cancelled = await apiSetDramaShotFinal(shotId, { requestId: uuid(97), baseRevision: finalized.revision, mediaType: 'image', candidateId: null });
  const stillVideo = await apiListDramaShotCandidates(projectId, shotId);
  assert.deepEqual(stillVideo.map(item => item.is_finalized), [false, true]);
  await apiDeleteDramaShotCandidate(shotId, candidateId, { baseRevision: cancelled.revision });
  const path = `/api/v1/drama-shots/${shotId}`;
  assert.deepEqual(calls.map(call => [call.options.method ?? 'GET', call.url]), [
    ['POST', `${path}/candidates`], ['PUT', `${path}/final`], ['GET', `${path}/candidates`], ['POST', media],
    ['DELETE', `${path}/final`], ['GET', `${path}/candidates`], ['POST', media], ['DELETE', `${path}/candidates/${candidateId}`],
  ]);
  assert.deepEqual(content(calls[4]), { requestId: uuid(97), baseRevision: 5, mediaType: 'image' });
});

test('行内镜头编辑只提交变更，创作面板分开保存两类手工总词和空首尾帧词', async () => {
  const studioVideo = { prompt: '@阿莲 回头', promptOverride: '@阿莲 回头', framePromptOverride: '',
    refFirstFrame: { assetId }, refLastFrame: null, refImages: [{ assetId, url: 'https://old.test/signed' }],
    refVideos: [{ asset_id: videoId }], refAudios: [] };
  const originalDraft = { ...shotView.creationForm, videoFramePrompt: null, videoPromptOverride: '原视频覆盖词' };
  const original = { ...shotView, creationForm: originalDraft, audioClips: [] };
  const signed = { materials: [], assets: [fixtureAsset(assetId, 'image/png'), fixtureAsset(videoId, 'video/mp4')] };
  const calls = mockFetch([{ set, shots: [original] }, signed, { ...original, revision: 4, setRevision: 4 },
    { ...original, revision: 5, setRevision: 5 }]);
  const loaded = (await apiReadDramaStoryboard(projectId, episodeId)).shots[0];
  const changed = dramaShotFieldChanges(loaded, { ...loaded, lightShadow: '', params: { ...loaded.params, duration: '6s' } });
  assert.deepEqual(changed, { lighting: '', durationSeconds: 6 });
  const edit = await apiPatchDramaShot(shotId, { requestId: uuid(35), baseRevision: loaded.revision, fields: changed });
  const fields = dramaCreationChanges(originalDraft, { panel: 'video', video: studioVideo, subjects: [{ id: subjectId, name: '阿莲', type: 'char' }] });
  assert.equal(showDramaPrompt(fields.creationForm.videoPromptOverride, new Map([[subjectId, {name: '阿莲'}]])), studioVideo.prompt);
  const imageChange = dramaCreationChanges(fields.creationForm, { panel: 'image', image: { promptOverride: '红伞剪影', refImages: [{ assetId }] } });
  await apiPatchDramaShot(shotId, { requestId: uuid(36), baseRevision: edit.revision, fields: imageChange });
  const path = `/api/v1/drama-shots/${shotId}`;
  assert.deepEqual(calls.map(item => item.url), [storyboard, media, path, path]);
  assert.deepEqual(content(calls[2]), { requestId: uuid(35), baseRevision: 3, lighting: '', durationSeconds: 6 });
  assert.deepEqual(content(calls[3]), { requestId: uuid(36), baseRevision: 4, creationForm: {
    videoFramePrompt: '', imagePromptOverride: '红伞剪影', videoPromptOverride: `@[${subjectId}] 回头`,
    firstFrameAssetId: assetId, lastFrameAssetId: null, references: [{ assetId, mediaType: 'image' }, { assetId: videoId, mediaType: 'video' }],
  } });
  assert.deepEqual(dramaCreationChanges(originalDraft, { image: { prompt: '未修改的默认词' } }), {});
});

test('旧配音不能覆盖改过的语速、音色或原文，当前同条件首个片段允许显式整镜语速', async () => {
  const [realClip] = shotView.audioClips;
  const lines = [{ ...shotView.dialogues[0], voiceRef: undefined }, { speaker: '旁白', text: '旁白内容', voiceRef: 'voice:new', speed: 0.85 }];
  const clips = [
    { ...realClip, assetId: uuid(71), transcript: '旧内容' },
    { ...realClip, assetId: uuid(72), dialogueSpeed: 1 },
    { ...realClip, assetId: uuid(73), dialogueIndex: 1, transcript: '旁白内容', voiceRef: 'voice:old', dialogueSpeed: 0.85 },
    { ...realClip, speed: 1.5 },
    { ...realClip, assetId: uuid(74), speed: 1.25 },
  ];
  mockFetch([{ set, shots: [{ ...shotView, dialogues: lines, audioClips: clips }] }, {
    materials: [], assets: clips.map(clip => fixtureAsset(clip.assetId, 'audio/mpeg')),
  }]);
  const { shots } = await apiReadDramaStoryboard(projectId, episodeId);
  const [inherited, changed] = shots[0].narration.segments;
  assert.equal(inherited.audioUrl, undefined);
  assert.equal(inherited.audioByVoice['voice:one'].assetId, voiceAsset);
  assert.equal(inherited.audioByVoice['voice:one'].speed, 1.5);
  assert.equal(inherited.audioByVoice['voice:one'].dialogueSpeed, 1.25);
  assert.deepEqual(changed.audioByVoice, {});
});

test('分镜配音默认保留各句语速，受理丢回包后同号恢复并补读结果', async () => {
  const context = { projectId, episodeId, ownerId, shotId, type: 'audio', signal: new AbortController().signal };
  const command = { baseRevision: 3, modelRef: 'minimax:tts' };
  const failed = mockFetch([() => Response.json({ code: 'TEMP', message: '回包丢失' }, { status: 503 })]);
  await assert.rejects(() => finishDramaShotMediaTask({ ...context, command, apply: () => assert.fail() }));
  const requestId = idOf(failed[0]);
  assert.deepEqual(content(failed[0]), { ...command, requestId });
  const audioTask = receipt(requestId, { action: 'shot_audio', itemId: shotId, state: 'succeeded', output: [{ shotId,
    status: 'succeeded', lines: [{ dialogueIndex: 0, speed: 1.25 }, { dialogueIndex: 1, speed: 0.85 }] }] });
  const replay = mockFetch([() => Response.json(audioTask, { status: 202 })]);
  await assert.rejects(() => finishDramaShotMediaTask({ ...context, command,
    apply: () => { throw new Error('读取当前分镜中断'); } }), /读取当前分镜中断/);
  assert.deepEqual(content(replay[0]), { ...command, requestId });
  assert.equal(getDramaShotMediaTasks(projectId, episodeId, ownerId)[0].mediaTaskId, taskId);
  const final = mockFetch([audioTask]);
  await finishDramaShotMediaTask({ ...context, apply: task => assert.deepEqual(task.output[0].lines.map(line => line.speed), [1.25, 0.85]) });
  assert.deepEqual(final.map(call => call.url), [tasks]);
  assert.equal(final[0].options.method ?? 'GET', 'GET');
  assert.deepEqual(getDramaShotMediaTasks(projectId, episodeId, ownerId), []);
});

test('剪映分镜直出与草稿导出使用原生格式，下载失败后持续查询原导出', async () => {
  const exportId = uuid(82), zip = uuid(83), compositionId = uuid(84);
  const path = `/api/v1/drama-episodes/${episodeId}/jianying-exports`;
  const signed = 'https://mio.test/export.zip';
  const asset = { ...fixtureAsset(zip, 'application/zip'), downloadUrl: signed };
  const downloads = [];
  for (const composition of [undefined, compositionId]) {
    const context = { projectId, episodeId, ownerId, compositionId: composition, baseRevision: 8,
      download: async (blob, name) => downloads.push([await blob.text(), name]) };
    const result = requestId => ({ id: exportId, requestId, projectId, episodeId, compositionId: composition ?? null,
      source: composition ? 'composition' : 'storyboard', format: 'jypack', state: 'succeeded', assetId: zip, filename: '实片_剪映工程包.zip' });
    const first = mockFetch([call => Response.json(result(idOf(call)), { status: 202 }), { assets: [asset], materials: [] },
      () => new Response('temporary', { status: 503 })]);
    await assert.rejects(() => finishDramaJianyingExport(context), /503/);
    const requestId = idOf(first[0]);
    assert.deepEqual(first.map(item => item.url), [path, media, signed]);
    assert.deepEqual(content(first[0]), { ...(composition ? { compositionId: composition } : {}), requestId, format: 'jypack', baseRevision: 8 });
    assert.deepEqual(content(first[1]), { dramaProjectId: projectId, assetIds: [zip], materialIds: [] });
    const recovered = mockFetch([result(requestId), { assets: [asset], materials: [] }, () => new Response('实际工程包字节')]);
    await finishDramaJianyingExport({ ...context, baseRevision: 9 });
    assert.deepEqual(recovered.map(item => item.url), [`${path}/${exportId}`, media, signed]);
    assert.equal(recovered[2].options.credentials, 'omit');
  }
  assert.deepEqual(downloads, [['实际工程包字节', '实片_剪映工程包.zip'], ['实际工程包字节', '实片_剪映工程包.zip']]);
});

test('真实图像目录选项与视频能力版本进入对应分镜生成入口，结果保留真实候选编号', async () => {
  const modelRef = `onelink:model:${uuid(85)}`;
  const imageModel = { modelRef, name: '图片路由', image: {
    runnable: true,
    parameters: { allowedSizes: ['1536x1024'], allowedAspectRatios: ['16:9'], defaultSize: '1536x1024', maxN: 1, maxReferenceImages: 2 },
    adaptation: { metadata: { image: {
      modes: ['generate'], references: { maxImages: 2 }, async: { operations: ['generate'], maxQueries: 12, maxAgeSeconds: 120 },
    } } },
  } };
  const mode = { mode: 'start_end', supported: true, parameters: { resolutions: ['1080p'], durations: [6], generateAudio: true,
    ratios: ['16:9'], maxImages: 2, maxVideos: 0, maxAudios: 0, maxInputs: 2 } };
  const cap = { available: true, modelRef, capabilitiesVersion: 'v-frozen', modes: [mode] };
  const videoModel = { modelRef, name: '视频路由', modelId: 'seedance-demo', video: { runnable: true, modes: [mode] } };
  const directoryCalls = mockFetch([
    { provider: { enabled: true }, items: [imageModel], defaults: [{ usage: 'image', modelRef, effective: true }] },
    { provider: { enabled: true }, items: [videoModel], defaults: [{ usage: 'video', modelRef, effective: true }] },
  ]);
  const [imageOption, videoOption] = await Promise.all(['image', 'video'].map(async category => {
    const { items, defaults } = await apiGetModels({ category });
    const { model } = resolveEffectiveDefaultModel(items, defaults, category);
    return normalizeStoryboardModelList(items, category, model?.modelRef).find(option => option.is_default);
  }));
  assert.deepEqual(directoryCalls.map(item => item.url), [
    '/api/v1/providers/models?category=image', '/api/v1/providers/models?category=video',
  ]);
  assert.equal(imageOption.value, modelRef);
  assert.equal(imageOption.capabilities.max_reference_images, 2);
  assert.equal(videoOption.value, modelRef);
  assert.equal(chooseBatchStoryboardVideoMode({ creationDraft: { firstFrameAssetId: assetId, lastFrameAssetId: assetId } }, videoOption).mode, 'start_end');
  const usedMode = { model: videoOption.value, mode: 'start_end', resolution: '1080p', duration: '6s', sound: false };
  const queries = mockFetch([cap]);
  const videoInput = await dramaShotVideoInput(usedMode, '16:9');
  assert.deepEqual(queries.map(item => item.url), [`/api/v1/compute/video-capabilities/${encodeURIComponent(modelRef)}`]);
  const imageInput = dramaShotImageInput({ model: imageOption.value, imageParameters: imageOption.imageParameters,
    resolution: '1536x1024', promptOverride: '手写图像总词' }, '16:9');
  for (const [type, input, expected] of [
    ['image', imageInput, { modelRef, parameters: { size: '1536x1024', async: true, aspect_ratio: '16:9' }, promptOverride: '手写图像总词' }],
    ['video', videoInput, { modelRef, expectedCapabilitiesVersion: 'v-frozen', parameters: {
      mode: 'start_end', resolution: '1080p', durationSeconds: 6, generateAudio: false, ratio: '16:9' } }],
  ]) {
    const calls = mockFetch([call => Response.json(receipt(idOf(call), { action: `shot_${type}`, itemId: shotId,
      output: [{ shotId, candidateIds: [candidateId], status: 'succeeded' }] }), { status: 202 })]);
    const completed = await finishDramaShotMediaTask({ projectId, ownerId, episodeId, shotId, type,
      command: { ...input, baseRevision: 3 }, apply: task => ({ id: task.output[0].candidateIds[0] }) });
    assert.deepEqual(completed.view, { id: candidateId });
    assert.deepEqual(calls.map(item => item.url), [`/api/v1/drama-shots/${shotId}/${type}-generations`]);
    assert.deepEqual(content(calls[0]), { ...expected, requestId: idOf(calls[0]), baseRevision: 3 });
  }
});

test('分镜生图省略仅用于编辑的异步标志和未支持的画幅', () => {
  const modelRef = `onelink:model:${uuid(86)}`;
  const parameters = { allowedAspectRatios: ['16:9'], allowedSizes: null, defaultSize: null, maxN: 1, maxReferenceImages: 0 };
  const [option] = normalizeStoryboardModelList([{ modelRef, name: '图片路由', image: {
    runnable: true, parameters,
    adaptation: { metadata: { image: {
      modes: ['generate', 'edit'], async: { operations: ['edit'], maxQueries: 12, maxAgeSeconds: 120 },
    } } },
  } }], 'image', modelRef);
  assert.equal(option.capabilities.max_reference_images, 0);
  for (const imageParameters of [option.imageParameters, parameters]) {
    const input = dramaShotImageInput({ model: modelRef, imageParameters }, '9:16');
    assert.deepEqual(JSON.parse(JSON.stringify(input)), { modelRef, parameters: {} });
  }
});

for (const [type, fields] of [
  ['video', {}],
  ['video-edit', { candidateId, mode: 'subtitle_remove' }],
  ['image', {}],
  ['audio', {}],
  ['frame', { candidateId, target: { timestampSeconds: 0 } }],
  ['video-trim', { candidateId, startSeconds: 0, endSeconds: 3 }],
  ['image-edit', { candidateId, operation: 'outpaint', instruction: '延展背景',
    parameters: { geometry: { left: 24, top: 0, right: 0, bottom: 0 } } }],
]) {
  test(`${type}沿分镜媒体入口使用相应轮询时限和间隔`, async t => {
    const originalStorage = globalThis.localStorage;
    globalThis.localStorage = storage();
    t.after(() => { globalThis.localStorage = originalStorage; });
    t.mock.timers.enable({ apis: ['setTimeout'] });
    let now = 0;
    t.mock.method(Date, 'now', () => now);
    const flush = () => new Promise(resolve => setImmediate(resolve));
    const controller = new AbortController();
    const extended = type === 'video' || type === 'video-edit';
    const interval = extended ? 2500 : 1200;
    const deadline = (extended ? 30 : 10) * 60 * 1000;
    const polls = [deferred(), deferred()];
    const command = { baseRevision: 3, ...(type !== 'image-edit' && { modelRef: 'onelink:model:test' }), ...fields };
    let running;
    const calls = mockFetch([
      call => {
        running = type === 'frame' ? { jobId: taskId, target: fields.target, state: 'running' } : receipt(idOf(call), {
          itemId: shotId, action: type === 'video-edit' ? 'shot_video' : `shot_${type.replace('-', '_')}`, state: 'running', output: [],
        });
        return Response.json(running, { status: 202 });
      },
      ...polls.map(poll => async () => { await poll.promise; return Response.json(running); }),
    ]);
    let failure;
    const task = finishDramaShotMediaTask({ projectId, episodeId, ownerId, shotId, type, command,
      signal: controller.signal, apply: () => assert.fail('未完成任务不能读回候选'),
    }).catch(error => { failure = error; });
    try {
      await flush();
      t.mock.timers.tick(interval - 1);
      await flush();
      assert.equal(calls.length, 1);
      t.mock.timers.tick(1);
      await flush();
      assert.equal(calls.length, 2);

      now = deadline - 1;
      polls[0].resolve();
      await flush();
      assert.equal(failure, undefined);
      t.mock.timers.tick(interval - 1);
      await flush();
      assert.equal(calls.length, 2);
      t.mock.timers.tick(1);
      await flush();
      assert.equal(calls.length, 3);
      assert.deepEqual(calls.slice(1).map(({ url }) => url), Array.from({ length: 2 }, () =>
        type === 'frame' ? `/api/v1/drama-shots/${shotId}/frames/${taskId}` : tasks));

      now = deadline;
      polls[1].resolve();
      await flush();
      assert.match(failure?.message ?? '', /仍在处理，请稍后查询原任务/);
      assert.equal(getDramaShotMediaTasks(projectId, episodeId, ownerId)[0].mediaTaskId, taskId);
    } finally {
      controller.abort();
      polls.forEach(poll => poll.resolve());
      await task;
    }
  });
}

test('分镜选帧和裁剪的计算失败显示中文，仍保留程序错误码', async () => {
  const target = { timestampSeconds: 0 };
  for (const [type, code, message] of [
    ['frame', 'INPUT_TOO_LARGE', '原视频过大，请压缩后重试'],
    ['video-trim', 'EXECUTION_TIMEOUT', '视频处理超时，请缩短视频后重试'],
  ]) {
    const failure = { state: 'failed', errorCode: code };
    mockFetch([call => Response.json(type === 'frame' ? { jobId: taskId, target, ...failure }
      : receipt(idOf(call), { itemId: shotId, action: 'shot_video_trim', ...failure }), { status: 202 })]);
    const command = { candidateId, baseRevision: 2, target, startSeconds: 0, endSeconds: 3 };
    await assert.rejects(finishDramaShotMediaTask({ projectId, episodeId, ownerId, shotId, type, command, apply() {} }), { code, message });
  }
});

test('镜头图像、视频和逐句配音按子项、任务、中文提示的顺序显示原因并保留有效结果', async () => {
  for (const [type, itemMessage, taskMessage, expected, firstFailure = false] of [
    ['image', '该镜头图片被拒绝', '任务被拒绝', '该镜头图片被拒绝'],
    ['video', null, '视频时长不支持', '视频时长不支持', true],
    ['video', null, null, '视频请求被服务商拒绝，请检查模型和参数'],
    ['audio', '配音失败', '任务被拒绝', '第2句：录音过短；第3句：配音并发任务已达上限，请等待已有任务完成'],
    ['audio', '录音过短', '录音过短', '第2句：录音过短；第3句：配音并发任务已达上限，请等待已有任务完成'],
    ['video', null, '其他镜头', '视频请求被服务商拒绝，请检查模型和参数'],
  ]) {
    const code = type === 'audio' ? 'AUDIO_UPSTREAM_REJECTED' : type === 'image' ? 'IMAGE_REJECTED' : 'VIDEO_REJECTED';
    const output = [{ shotId: uuid(33), status: firstFailure ? 'succeeded' : 'failed', errorMessage: '其他镜头' },
      { shotId, status: 'failed', errorCode: code, errorMessage: itemMessage, candidateIds: [candidateId],
        ...(type === 'audio' && { lines: [
          { dialogueIndex: 0, status: 'succeeded', clipId, errorMessage: '旧说明' },
          { dialogueIndex: 1, status: 'failed', errorMessage: '录音过短' },
          { dialogueIndex: 2, status: 'failed', errorCode: 'AUDIO_CONCURRENCY_LIMIT', errorMessage: null },
        ] }) }];
    mockFetch([call => Response.json(receipt(idOf(call), {
      action: 'shot_' + type, itemId: shotId, state: 'failed', output, errorMessage: taskMessage, errorCode: code,
    }), { status: 202 })]);
    let applied;
    await assert.rejects(finishDramaShotMediaTask({ projectId, episodeId, ownerId, shotId, type,
      command: { baseRevision: 2, modelRef: 'onelink:model:test' }, apply(result) { applied = result.output; },
    }), { code, message: expected });
    assert.deepEqual(applied, output);
    assert.deepEqual(getDramaShotMediaTasks(projectId, episodeId, ownerId), []);
  }
});

test('非首个失败镜头和非首个失败配音行都不使用聚合码或说明', async () => {
  for (const [type, errorMessage, expected] of [
    ['video', null, '操作失败，请稍后重试'],
    ['video', '仅首镜时长不支持', '操作失败，请稍后重试'],
    ['audio', null, '第2句：配音文案无效，请检查内容和长度；第3句：操作失败，请稍后重试'],
  ]) {
    const target = { shotId, status: 'failed', errorCode: null, errorMessage: null };
    if (type === 'audio') {
      target.errorCode = 'AUDIO_TEXT_INVALID';
      target.lines = [{ dialogueIndex: 0, status: 'succeeded' },
        { dialogueIndex: 1, status: 'failed' }, { dialogueIndex: 2, status: 'failed' }];
    }
    const output = [{ shotId: uuid(33), status: 'failed' }, target];
    mockFetch([call => Response.json(receipt(idOf(call), {
      action: 'shot_' + type, itemId: shotId, state: 'failed', output, errorMessage, errorCode: 'VIDEO_REJECTED',
    }), { status: 202 })]);
    await assert.rejects(finishDramaShotMediaTask({ projectId, episodeId, ownerId, shotId, type,
      command: { baseRevision: 2, modelRef: 'onelink:model:test' }, apply() {},
    }), error => {
      assert.equal(error.message, expected);
      assert.equal(error.code ?? null, target.errorCode);
      return true;
    });
    assert.deepEqual(getDramaShotMediaTasks(projectId, episodeId, ownerId), []);
  }
});

test('镜头视频认证素材预检优先显示可公开原因，未找到的素材仍提示更换', async t => {
  const previousStorage = globalThis.localStorage;
  globalThis.localStorage = storage();
  t.after(() => { globalThis.localStorage = previousStorage; });
  for (const [status, code, message, expected] of [
    [409, 'MATERIAL_NOT_ACTIVE', 'MATERIAL_NOT_ACTIVE', '认证素材已失效，请重新认证或更换素材'],
    [503, 'MATERIAL_VERIFICATION_UNAVAILABLE', '素材所属账号无法访问', '素材所属账号无法访问'],
  ]) {
    const calls = mockFetch([() => Response.json({ error: { code, message } }, { status })]);
    await assert.rejects(finishDramaShotMediaTask({ projectId, episodeId, ownerId, shotId, type: 'video',
      command: { baseRevision: 2, modelRef: 'onelink:model:test' }, apply() { assert.fail('预检拒绝不应采用候选'); },
    }), { status, code, message: expected });
    const records = getDramaShotMediaTasks(projectId, episodeId, ownerId);
    if (status === 409) assert.deepEqual(records, []);
    else {
      assert.equal(records.length, 1);
      assert.equal(records[0].taskId, idOf(calls[0]));
      assert.equal(records[0].mediaTaskId, undefined);
    }
  }
});

test('选中第零秒或上一镜尾帧由原片任务处理，查询同一回执后读回真实图片候选', async () => {
  const sourceVideo = uuid(26);
  const endpoint = `/api/v1/drama-shots/${shotId}/frames`;
  for (const target of [{ timestampSeconds: 0 }, { position: 'last' }]) {
    const command = { candidateId: sourceVideo, baseRevision: 6, target };
    const scope = { projectId, episodeId, ownerId, shotId, type: 'frame', command };
    const result = { jobId: taskId, target, state: 'unknown', assetId: null, candidateId: null, revision: null, errorCode: null };
    const calls = mockFetch([() => Response.json(result, { status: 202 })]);
    await assert.rejects(finishDramaShotMediaTask({ ...scope, apply: async () => null }), /结果待确认/);
    const pending = getDramaShotMediaTasks(projectId, episodeId, ownerId).find(item => item.type === 'frame');
    assert.equal(pending.mediaTaskId, taskId);
    assert.equal(calls[0].url, endpoint);
    assert.deepEqual(content(calls[0]), { ...command, requestId: pending.taskId });
    const reads = mockFetch([{ ...result, state: 'succeeded', assetId, candidateId, revision: 7 }]);
    const recovered = await finishDramaShotMediaTask({ ...scope,
      command: { ...command, baseRevision: 16 }, apply: async result => result.output });
    assert.equal(reads[0].url, endpoint + '/' + taskId);
    assert.deepEqual(recovered.mediaInput.target, target);
    assert.deepEqual(recovered.view, { assetId, candidateId });
    assert.equal(getDramaShotMediaTasks(projectId, episodeId, ownerId).some(item => item.type === 'frame'), false);
  }
});

test('视频裁剪冻结镜头、候选和明确范围，成功后读取新候选', async () => {
  const command = { candidateId, baseRevision: 9, startSeconds: 0, endSeconds: 3.4 };
  const task = requestId => ({ id: taskId, projectId, itemId: shotId, requestId, action: 'shot_video_trim', state: 'succeeded',
    output: { candidateId: secondCandidateId, assetId: videoId } });
  const calls = mockFetch([call => Response.json(task(idOf(call)), { status: 202 })]);
  const edited = await finishDramaShotMediaTask({ projectId, episodeId, ownerId, shotId, type: 'video-trim', command,
    apply: async result => result.output });
  assert.equal(calls[0].url, `/api/v1/drama-shots/${shotId}/candidate-edits`);
  assert.deepEqual(content(calls[0]), { ...command, mode: 'trim', requestId: edited.mediaInput.requestId });
  assert.deepEqual(edited.view, { candidateId: secondCandidateId, assetId: videoId });
});

test('图片裁剪、翻转上传结果按原镜头和原候选创建新编辑候选', async () => {
  const editedAsset = uuid(92);
  const receipt = { id: secondCandidateId, mediaType: 'image', assetId: editedAsset, source: 'edited', revision: 5 };
  const calls = mockFetch([() => Response.json(receipt, { status: 201 })]);
  const input = { requestId: uuid(93), baseRevision: 4, candidateId, assetId: editedAsset };
  assert.deepEqual(await apiSaveDramaShotImageEdit(shotId, input), receipt);
  assert.equal(calls[0].url, `/api/v1/drama-shots/${shotId}/candidate-edits`);
  assert.deepEqual(content(calls[0]), { ...input, mode: 'uploaded' });
});

test('本地编辑用原生镜头修订冻结候选写入，恢复沿用同一请求', async () => {
  const path = `/api/v1/drama-shots/${shotId}/candidates`;
  const revised = { id: secondCandidateId, shotId, mediaType: 'image', assetId, source: 'project_upload', revision: 5 };
  const calls = mockFetch([{ revision: 4, items: [] }, revised, revised]);
  const destination = await prepareImageEditDestination(`storyboard:${projectId}:${shotId}`);
  const image = { asset_id: assetId, original_url: 'https://cos.test/edit?signature=temporary' };
  await bindImageEditResult(image, destination);
  await bindImageEditResult(image, destination);
  assert.deepEqual(calls.map(call => [call.options.method ?? 'GET', call.url]), [
    ['GET', path], ['POST', path], ['POST', path],
  ]);
  for (const call of calls.slice(1)) assert.deepEqual(content(call), {
    requestId: destination.requestId, baseRevision: 4, assetId, mediaType: 'image', source: 'project_upload',
  });
  await assert.rejects(bindImageEditResult(image, { kind: 'storyboard', project_id: projectId, targetId: shotId }), /当前修订/);
  assert.equal(calls.length, 3);
  const conflicts = mockFetch([() => Response.json({ error: { code: 'REVISION_CONFLICT', message: '镜头修订已变化' } }, { status: 409 })]);
  await assert.rejects(bindImageEditResult(image, destination), { status: 409, code: 'REVISION_CONFLICT', message: '镜头修订已变化' });
  assert.equal(conflicts.length, 1);
});

test('分镜页的智能超清、蒙版与扩图分别提交同镜候选请求，回执丢失后重放原请求', async () => {
  const candidate = { id: uuid(94), assetId, width: 1600, height: 900 };
  const editEpisodeId = uuid(95);
  const maskAssetId = uuid(96);
  const mask = new Blob(['png fixture'], { type: 'image/png' });
  const geometry = { left: 10, top: 0, right: 100, bottom: 0 };
  const scenes = { 'image.inpaint': { available: true }, 'image.smart_upscale': { available: true, supportedSizes: ['4K'] }, [OUTPAINT_SCENE]: { available: true } };
  const modelRef = 'supported-model';
  const route = metadata => ({ modelRef, image: { runnable: true, parameters: { maxReferenceImages: 1, allowedSizes: ['1K', '2K'] },
    adaptation: { metadata: { image: metadata } },
  } });
  const defaults = [{ usage: 'image', modelRef, effective: true }];
  const asyncOperations = operations => ({ operations, maxQueries: 6, maxAgeSeconds: 60 });
  const cases = [
    [{ mode: 'inpaint', prompt: '将袖口改为深蓝', mask, modelRef: 'stale-model' }, '将袖口改为深蓝', { maskAssetId }, {
      items: [route({ modes: ['generate'], async: asyncOperations(['generate']) })], defaults, scenes,
    }],
    [{ mode: 'erase', mask }, '移除蒙版区域内的内容，并自然补全背景', { maskAssetId }, { items: [], defaults: [], scenes }],
    [{ mode: 'upscale', target_resolution: '4K' }, '提高清晰度并保留原图细节', { size: '4K', aspect_ratio: '16:9' }, {
      items: [route({ modes: ['generate'], async: asyncOperations(['generate']) })], defaults, scenes,
    }],
    [{ mode: 'outpaint', geometry, prompt: '自然延展' }, '自然延展', { geometry }, {
      items: [], defaults: [], scenes,
    }],
  ];
  const applied = [];
  const showGlobalToast = () => {};
  const mediaTasks = await hookFixture('../../src/hooks/useDramaShotMedia.js', 'useDramaShotMedia', {
    getAuthRequestSignal: request.getAuthRequestSignal, finishDramaShotMediaTask, getDramaShotMediaTasks, isDramaShotCandidateEdit, showGlobalToast,
  });
  const shotMediaTasks = mediaTasks.render({ projectId, episodeId: editEpisodeId, ownerId, apply: task => {
    applied.push(task.output[0].candidateIds[0]);
    return { id: secondCandidateId, url: '/edited.png' };
  } });
  const source = readFileSync(new URL('../src/pages/StoryboardPage.jsx', import.meta.url), 'utf8');
  const handler = source.slice(source.indexOf('  async function generateShotImageEdit('), source.indexOf('  function generateShotAudio('));
  const context = { getLatestShot: () => ({ revision: 7 }), assetRefId, isBackendStoryboardId, archived: false, isGenerating: false,
    shotMediaTasks, prepareImageEditCommand, resolveImageEditSelection, describeDramaShotImageEdit,
    flushCreationFormSave: async () => ({ revision: 8 }), showGlobalToast, SMART_UPSCALE_OPERATION,
  };
  const generate = new Function(...Object.keys(context), handler + '\nreturn generateShotImageEdit;')(...Object.values(context));
  const editPath = `/api/v1/drama-shots/${shotId}/candidate-edits`;
  const upload = [
    { assetId: maskAssetId, uploadUrl: 'https://fixture.invalid/mask', uploadHeaders: {} },
    () => new Response(null), { assetId: maskAssetId, status: 'ready' },
  ];
  try {
    for (const [options, instruction, parameters, directory] of cases) {
      const needsMask = Boolean(options.mask);
      const isOutpaint = options.mode === 'outpaint';
      const reason = 'SCENE_CUSTOM_PROVIDER_UNSUPPORTED';
      const sceneKey = IMAGE_EDIT_SCENES[options.mode];
      const blocked = mockFetch([{ ...directory, scenes: { ...scenes, [sceneKey]: { available: false, reason } } }]);
      await assert.rejects(generate(shotId, candidate, options), {
        code: reason, message: '当前服务商模型不支持此功能，请切换 OneLinkAI 试试',
      });
      assert.deepEqual(blocked.map(call => [call.options.method ?? 'GET', call.url]), [['GET', '/api/v1/providers/models?category=image']]);
      assert.deepEqual(getDramaShotMediaTasks(projectId, editEpisodeId, ownerId), []);
      const calls = mockFetch([directory, { assetId, status: 'ready', size: 1024 }, ...(needsMask ? upload : []),
        () => { throw new TypeError('response lost'); }]);
      await assert.rejects(generate(shotId, candidate, options), { message: 'response lost', recoverOriginalMediaTask: true });
      const post = calls.at(-1);
      assert.deepEqual(calls.map(call => call.options.method ?? 'GET'), needsMask ? ['GET', 'GET', 'POST', 'PUT', 'POST', 'POST'] : ['GET', 'GET', 'POST']);
      assert.equal(post.url, editPath);
      assert.deepEqual(content(post), { requestId: idOf(post), baseRevision: 8, candidateId: candidate.id, mode: 'model', instruction,
        ...(isOutpaint && { operation: 'outpaint' }), ...(options.mode === 'upscale' && { operation: 'smart_upscale' }), parameters });
      const [{ mediaInput }] = getDramaShotMediaTasks(projectId, editEpisodeId, ownerId);
      assert.equal(mediaInput.editMode, options.mode);
      assert.equal(Object.hasOwn(mediaInput, 'modelRef'), false);
      assert.equal(Object.hasOwn(mediaInput.selection, 'modelRef'), false);
      assert.equal(mediaInput.selection.target, needsMask ? 'scene:image.inpaint' : isOutpaint ? `scene:${OUTPAINT_SCENE}` : 'scene:image.smart_upscale');
      const replay = mockFetch([call => Response.json({ id: taskId, projectId, itemId: shotId, requestId: idOf(call),
        action: 'shot_image_edit', state: 'succeeded', output: [{ shotId, candidateIds: [secondCandidateId] }],
      }, { status: 202 })]);
      assert.equal(await generate(shotId, candidate), null);
      assert.equal(replay.length, 1);
      assert.equal(replay[0].url, editPath);
      assert.deepEqual(content(replay[0]), content(post));
      assert.equal(applied.at(-1), secondCandidateId);
      assert.deepEqual(getDramaShotMediaTasks(projectId, editEpisodeId, ownerId), []);

      const previousApplied = applied.length;
      const raced = mockFetch([directory, { assetId, status: 'ready', size: 1024 }, ...(needsMask ? upload : []),
        () => Response.json({ error: { code: reason, message: 'server admission rejected' } }, { status: 409 }),
      ]);
      await assert.rejects(generate(shotId, candidate, options), { status: 409, code: reason });
      assert.equal(raced.filter(call => call.url === editPath).length, 1);
      assert.equal(applied.length, previousApplied);
      assert.deepEqual(getDramaShotMediaTasks(projectId, editEpisodeId, ownerId), []);
    }
  } finally { mediaTasks.unmount(); }
});

test('分镜蒙版编辑拒绝显式模型和扩图，无蒙版仍要求选模', () => {
  const calls = mockFetch([]);
  const edit = { requestId: uuid(97), baseRevision: 3, candidateId, instruction: '改成深蓝' };
  for (const modelRef of ['manual-model', null]) {
    assert.throws(() => apiGenerateDramaShotImageEdit(shotId, { ...edit, modelRef, parameters: { maskAssetId: assetId } }), /请省略 modelRef/);
  }
  assert.throws(() => apiGenerateDramaShotImageEdit(shotId, { ...edit, operation: 'outpaint', parameters: { maskAssetId: assetId } }), /仅接受几何参数/);
  assert.throws(() => apiGenerateDramaShotImageEdit(shotId, edit), /请选择可用模型/);
  assert.equal(calls.length, 0);
});

test('分镜智能超清提交前拒绝显式模型及非场景参数', () => {
  const calls = mockFetch([]);
  const edit = { requestId: uuid(97), baseRevision: 3, candidateId, operation: 'smart_upscale',
    instruction: '提高细节', parameters: { size: '4K', aspect_ratio: '16:9' } };
  for (const modelRef of ['manual-model', null]) {
    assert.throws(() => apiGenerateDramaShotImageEdit(shotId, { ...edit, modelRef }), /请省略 modelRef/);
  }
  assert.throws(() => apiGenerateDramaShotImageEdit(shotId, { ...edit, parameters: { ...edit.parameters, async: true } }), /仅接受画质和图片比例/);
  assert.equal(calls.length, 0);
});

test('分镜扩图拒绝模型及非场景字段，并将上游拒绝归到扩图场景', async () => {
  const edit = { requestId: uuid(97), baseRevision: 3, candidateId, operation: 'outpaint',
    instruction: '延展背景', parameters: { geometry: { left: 24, top: 0, right: 0, bottom: 0 } } };
  const local = mockFetch([]);
  for (const modelRef of ['manual-model', null]) {
    assert.throws(() => apiGenerateDramaShotImageEdit(shotId, { ...edit, modelRef }), /请省略 modelRef/);
  }
  for (const extra of [{ async: true }, { maskAssetId: assetId }, { size: '4K' }]) {
    assert.throws(() => apiGenerateDramaShotImageEdit(shotId, { ...edit, parameters: { ...edit.parameters, ...extra } }), /仅接受几何参数/);
  }
  assert.equal(local.length, 0);
  for (const [code, message, raw = code, status = 409] of [
    ['SCENE_NOT_ENABLED', '扩图场景尚未启用'],
    ['SCENE_MODEL_UNAVAILABLE', '扩图场景暂无可用模型'],
    ['IMAGE_INPUT_INVALID', '图片或扩图范围无效，请检查原图和画布范围', 'IMAGE_INPUT_INVALID', 400],
    ['IMAGE_INPUT_INVALID', '扩图边距超出限制', '扩图边距超出限制', 400],
    ['IMAGE_INPUT_INVALID', 'SAFETY_BLOCKED', 'SAFETY_BLOCKED', 400],
  ]) {
    const calls = mockFetch([() => Response.json({ error: { code, message: raw } }, { status })]);
    await assert.rejects(finishDramaShotMediaTask({
      projectId, episodeId, ownerId, shotId, type: 'image-edit', command: edit,
      apply: async () => assert.fail('受理拒绝不能应用候选'),
    }), { code, message });
    assert.equal(calls.length, 1);
    assert.equal(Object.hasOwn(content(calls[0]), 'modelRef'), false);
    assert.deepEqual(getDramaShotMediaTasks(projectId, episodeId, ownerId), []);
  }
});

test('仅去字幕沿用账号编辑路由，校对模式、原声与精确能力版本，超清不查询模型能力', async () => {
  const editing = { mode: 'video_edit', supported: true, parameters: {
    resolutions: ['1080P'], maxInputs: 1, maxVideos: 1, audioSettings: ['origin'],
  } };
  const fourK = { mode: 'video_ref', supported: true, parameters: {
    resolutions: ['4K'], maxInputs: 4, maxVideos: 1, durations: [4, 8, 12], referenceDurations: [4, 8],
    ratios: ['16:9'], generateAudio: true,
  } };
  const horse = { modelRef: 'horse', modelId: 'ordinary-id', video: {
    runnable: true, adaptation: { profile: 'happyhorse-videos' }, modes: [editing],
  } };
  const seedance = { providerKind: 'onelink', modelRef: 'seedance', modelId: 'doubao-seedance-2-0-260128', video: {
    runnable: true, adaptation: { profile: 'volcengine-ark-videos' }, modes: [fourK],
  } };
  const horseDefault = { ...horse, modelRef: 'horse-default' };
  const custom = { ...horse, providerKind: 'custom', modelRef: `custom:model:${uuid(99)}` };
  const invalid = [
    custom,
    { ...horse, modelRef: 'disabled', video: { ...horse.video, runnable: false } },
    { ...horse, modelRef: 'wrong-driver', video: { ...horse.video, adaptation: { profile: 'other' } } },
    { ...horse, modelRef: 'no-origin', video: { ...horse.video, modes: [{ ...editing, parameters: { ...editing.parameters, audioSettings: ['mute'] } }] } },
    { ...horse, modelRef: 'no-video-slot', video: { ...horse.video, modes: [{ ...editing, parameters: { ...editing.parameters, maxVideos: 0 } }] } },
  ];
  const cap = (modelRef, capabilitiesVersion, modes) => ({ available: true, modelRef, capabilitiesVersion, modes });
  const expectedRoutes = { '1080p': { modelRef: 'horse-stable', expectedCapabilitiesVersion: 'v-horse' } };
  for (const [defaultRef, effective, horseRef] of [
    ['horse-default', true, 'horse-default'],
    ['seedance', true, 'horse'],
    ['horse-default', false, 'horse'],
    ['no-origin', true, 'horse'],
    ['no-video-slot', true, 'horse'],
    [custom.modelRef, true, 'horse'],
  ]) {
    const items = [...invalid, horse, horseDefault, seedance];
    const calls = mockFetch([
      { items, defaults: [{ usage: 'video', modelRef: defaultRef, effective }] },
      cap('horse-stable', 'v-horse', [editing]),
    ]);
    assert.deepEqual(await apiGetDramaShotVideoEditRoutes(), { routes: expectedRoutes, errors: {} });
    assert.deepEqual(calls.map(item => item.url), [
      '/api/v1/providers/models?category=video',
      `/api/v1/compute/video-capabilities/${horseRef}`,
    ]);
  }
  const customOnly = mockFetch([{ items: [custom], defaults: [] }]);
  assert.deepEqual(await apiGetDramaShotVideoEditRoutes(), { routes: { '1080p': null }, errors: {} });
  assert.deepEqual(customOnly.map(item => item.url), ['/api/v1/providers/models?category=video']);
  mockFetch([{ items: [horse], defaults: [] }, cap('horse-stable', 'v-horse', [fourK])]);
  assert.deepEqual(await apiGetDramaShotVideoEditRoutes(), { routes: { '1080p': null }, errors: {} });
  mockFetch([{ items: [horse], defaults: [] }, () => Response.json({ error: { message: '模型接口暂不可用' } }, { status: 503 })]);
  assert.deepEqual(await apiGetDramaShotVideoEditRoutes(), { routes: {}, errors: { '1080p': '模型接口暂不可用' } });
});

test('分镜超清只提交小写目标档位和本镜候选，不向服务端转发旧选模字段', async () => {
  const input = { requestId: uuid(89), baseRevision: 3, candidateId: secondCandidateId, mode: 'upscale' };
  for (const resolution of ['1080P', '4K']) {
    const calls = mockFetch([receipt(input.requestId, { itemId: shotId, action: 'shot_video', state: 'running' })]);
    await apiEditDramaShotVideo(shotId, {
      ...input, resolution, modelRef: 'stale-model', expectedCapabilitiesVersion: 'stale-version', region: null,
    });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].options.method, 'POST');
    assert.equal(calls[0].url, `/api/v1/drama-shots/${shotId}/candidate-edits`);
    assert.deepEqual(content(calls[0]), { ...input, resolution: resolution.toLowerCase() });
  }
});

test('分镜超清受理拒绝与原任务续查均按提交档位显示场景，去字幕不误用图片场景', async () => {
  const scope = { projectId, episodeId, ownerId, shotId, type: 'video-edit', apply: async () => null };
  for (const [params, label] of [
    [{ mode: 'upscale', resolution: '1080p' }, '视频智能超清 1080P 场景'],
    [{ mode: 'upscale', resolution: '4k' }, '视频智能超清 4K 场景'],
    [{ mode: 'subtitle_remove', modelRef: 'horse', expectedCapabilitiesVersion: 'v-horse' }, '当前场景'],
  ]) {
    const selection = { candidateId, ...params };
    const command = { baseRevision: 9, ...selection };
    const rejected = mockFetch([() => Response.json({ error: { code: 'SCENE_NOT_ENABLED' } }, { status: 409 })]);
    await assert.rejects(finishDramaShotMediaTask({ ...scope, selection, command }), {
      code: 'SCENE_NOT_ENABLED', message: label + '尚未启用',
    });
    assert.equal(rejected.length, 1);
    const submitted = mockFetch([call => Response.json(receipt(idOf(call), {
      action: 'shot_video', itemId: shotId, state: 'unknown',
    }), { status: 202 })]);
    await assert.rejects(finishDramaShotMediaTask({ ...scope, selection, command }), /待确认/);
    const recovered = mockFetch([receipt(idOf(submitted[0]), {
      action: 'shot_video', itemId: shotId, state: 'failed', errorCode: 'SCENE_MODEL_UNAVAILABLE', output: null,
    })]);
    await assert.rejects(finishDramaShotMediaTask({ ...scope, readAcceptedOnly: true }), {
      message: label + '暂无可用模型',
    });
    assert.deepEqual(recovered.map(call => [call.options.method ?? 'GET', call.url]), [['GET', tasks]]);
    assert.deepEqual(getDramaShotMediaTasks(projectId, episodeId, ownerId), []);
  }
});

test('视频去字幕与超清创建同镜编辑候选，超时保留原任务、时长不符解锁且保留定稿', async () => {
  const keptImage = { id: candidateId, assetId, mediaType: 'image' };
  const keptVideo = { id: secondCandidateId, assetId: videoId, mediaType: 'video' };
  const edited = { id: uuid(97), assetId: uuid(98), mediaType: 'video', source: 'edited' };
  const candidateReads = [
    { finalImageCandidateId: candidateId, finalVideoCandidateId: secondCandidateId, items: [keptImage, keptVideo, edited] },
    { materials: [], assets: [keptImage, keptVideo, edited].map(item => fixtureAsset(item.assetId, `${item.mediaType}/test`)) },
  ];
  const scope = { projectId, episodeId, ownerId, shotId, type: 'video-edit' };
  const apply = async task => {
    if (!task.output?.length) return null;
    const items = await apiListDramaShotCandidates(projectId, shotId);
    assert.deepEqual(items.filter(item => item.is_finalized).map(item => item.id), [keptImage.id, keptVideo.id]);
    return items.find(item => task.output[0].candidateIds.includes(item.id));
  };
  for (const params of [
    { mode: 'subtitle_remove', modelRef: 'horse', expectedCapabilitiesVersion: 'v-horse' },
    { mode: 'subtitle_remove', modelRef: 'horse', expectedCapabilitiesVersion: 'v-horse', region: { x: 0.2, y: 0.8, width: 0.7, height: 0.15 } },
    { mode: 'upscale', resolution: '1080p' },
    { mode: 'upscale', resolution: '4k' },
  ]) {
    const selection = { candidateId: keptVideo.id, ...params };
    const command = { baseRevision: 9, ...selection };
    const outcome = (requestId, state, extra = {}) => receipt(requestId, {
      action: 'shot_video', itemId: shotId, state,
      ...(params.mode === 'upscale' && { modelRef: null, sceneKey: `video.smart_upscale_${params.resolution}` }),
      output: state === 'succeeded' ? [{ shotId, candidateIds: [edited.id] }] : null, ...extra,
    });
    const submitted = mockFetch([call => Response.json(outcome(idOf(call), 'unknown', { errorCode: 'SHOT_VIDEO_EDIT_MEDIA_UNKNOWN' }), { status: 202 })]);
    await assert.rejects(finishDramaShotMediaTask({ ...scope, selection, command, apply }), /待确认/);
    assert.equal(submitted.length, 1);
    assert.equal(submitted[0].url, `/api/v1/drama-shots/${shotId}/candidate-edits`);
    assert.deepEqual(content(submitted[0]), { ...command, requestId: idOf(submitted[0]) });
    const recovered = mockFetch([outcome(idOf(submitted[0]), 'succeeded'), ...candidateReads]);
    const result = await finishDramaShotMediaTask({ ...scope, readAcceptedOnly: true, apply });
    assert.equal(recovered[0].url, tasks);
    assert.equal(recovered[0].options.method ?? 'GET', 'GET');
    assert.equal(result.view.id, edited.id);
    assert.equal(result.view.is_finalized, false);
    assert.deepEqual(getDramaShotMediaTasks(projectId, episodeId, ownerId), []);
  }
  for (const { params, code, message } of [
    {
      params: { mode: 'subtitle_remove', modelRef: 'horse', expectedCapabilitiesVersion: 'v-horse' },
      code: 'SHOT_VIDEO_EDIT_DURATION_UNSUPPORTED', message: '当前视频时长不支持此编辑操作，请更换视频或调整时长',
    },
    {
      params: { mode: 'upscale', resolution: '4k' },
      code: 'VIDEO_UPSCALE_DURATION_UNSUPPORTED', message: '原视频时长不符合所选超清档位的要求',
    },
  ]) {
    const selection = { candidateId: keptVideo.id, ...params };
    const failed = mockFetch([call => Response.json(receipt(idOf(call), {
      action: 'shot_video', itemId: shotId, state: 'failed', errorCode: code, output: null,
    }), { status: 202 })]);
    await assert.rejects(finishDramaShotMediaTask({ ...scope, selection, command: { ...selection, baseRevision: 9 }, apply }),
      { code, message });
    assert.equal(failed.length, 1);
    assert.deepEqual(getDramaShotMediaTasks(projectId, episodeId, ownerId), []);
  }
});

test('分镜生成区分任务失败的合成说明和真实拒绝原因，保留配置指引', async () => {
  const scope = { projectId, episodeId, ownerId, shotId, type: 'image' };
  const modelRef = `custom:model:${uuid(90)}`;
  const code = 'IMAGE_MODEL_NOT_FOUND';
  const calls = mockFetch([() => Response.json({ error: { code, message: '该图片模型已下线' } }, { status: 404 })]);
  await assert.rejects(finishDramaShotMediaTask({ ...scope, command: { baseRevision: 2, modelRef }, apply: async () => null }),
    { code, message: '该图片模型已下线。请在「配置 API Key」中检查对应自定义服务商的模型 ID。' });
  assert.equal(calls.length, 1);
  assert.deepEqual(getDramaShotMediaTasks(projectId, episodeId, ownerId), []);
});

test('图片模型已下线时按原服务商给出指引，失败结算后不自动切换模型或提交', async () => {
  const scope = { projectId, episodeId, ownerId, shotId, type: 'image' };
  for (const [modelRef, guidance] of [
    ['retired-image-route', '可在「配置 API Key → OneLinkAI」使用「测试连接 / 发现模型」。'],
    [`custom:model:${uuid(90)}`, '请在「配置 API Key」中检查对应自定义服务商的模型 ID。'],
  ]) {
    const calls = mockFetch([call => Response.json(receipt(idOf(call), {
      action: 'shot_image', itemId: shotId, state: 'failed', errorCode: 'IMAGE_MODEL_NOT_FOUND', output: null,
    }), { status: 202 })]);
    await assert.rejects(finishDramaShotMediaTask({ ...scope, command: { baseRevision: 2, modelRef }, apply: async () => null }),
      { code: 'IMAGE_MODEL_NOT_FOUND', message: `当前图片模型不存在或上游已下线，请切换其他模型。${guidance}` });
    assert.equal(calls.length, 1);
    assert.equal(content(calls[0]).modelRef, modelRef);
    assert.deepEqual(getDramaShotMediaTasks(projectId, episodeId, ownerId), []);
  }
});

test('丢回执后改扩图提示和方向须先明确查询原任务，再以新编号提交修改', async () => {
  const scope = { projectId, episodeId, ownerId, shotId, type: 'image-edit', apply: async task => task.output[0].candidateIds[0] };
  const prepare = async (prompt, geometry) => {
    const choice = { routeMode: 'scene', sceneKey: OUTPAINT_SCENE, parameters: { prompt, geometry } };
    return { ...scope, selection: await describeDramaShotImageEdit(candidateId, 'outpaint', choice), command: {
      baseRevision: 8, candidateId, editMode: 'outpaint', operation: 'outpaint', instruction: prompt, parameters: { geometry },
    } };
  };
  const original = await prepare('向左延展车窗', { left: 80, top: 0, right: 0, bottom: 0 });
  const changed = await prepare('向下添一条河', { left: 0, top: 0, right: 0, bottom: 120 });
  const postLost = mockFetch([() => { throw new TypeError('response lost'); }]);
  await assert.rejects(finishDramaShotMediaTask(original), /response lost/);
  const untouched = mockFetch([]);
  assert.equal(await finishDramaShotMediaTask({ ...scope, readAcceptedOnly: true }), null);
  await assert.rejects(finishDramaShotMediaTask(changed), /原扩图.*向左延展车窗.*左80/);
  assert.equal(untouched.length, 0);
  const originalId = idOf(postLost[0]);
  assert.equal(getDramaShotMediaTasks(projectId, episodeId, ownerId)[0].taskId, originalId);
  const result = (call, outputId) => Response.json({
    id: taskId, projectId, itemId: shotId, requestId: idOf(call), action: 'shot_image_edit', state: 'succeeded',
    output: [{ shotId, candidateIds: [outputId] }],
  }, { status: 202 });
  const explicit = mockFetch([call => result(call, secondCandidateId), call => result(call, candidateId)]);
  assert.equal((await finishDramaShotMediaTask({ ...scope, recoverOriginal: true })).view, secondCandidateId);
  assert.deepEqual(content(explicit[0]), content(postLost[0]));
  assert.equal((await finishDramaShotMediaTask(changed)).view, candidateId);
  assert.notEqual(idOf(explicit[1]), originalId);
  assert.equal(content(explicit[1]).instruction, changed.command.instruction);
  assert.deepEqual(content(explicit[1]).parameters.geometry, changed.command.parameters.geometry);
});

test('编辑指纹辨别场景、原蒙版、模式、提示词和普通模型参数', async () => {
  const mask = contents => new Blob([contents], { type: 'image/png' });
  const scene = { routeMode: 'scene', sceneKey: 'image.inpaint', parameters: { prompt: '换色' }, localMask: mask('png-a') };
  const describe = input => describeDramaShotImageEdit(candidateId, 'inpaint', input);
  const identity = await describe(scene);
  assert.equal(identity.target, 'scene:image.inpaint');
  assert.equal(Object.hasOwn(identity, 'modelRef'), false);
  assert.deepEqual(identity, await describe({ ...scene, localMask: mask('png-a') }));
  assert.notDeepEqual(identity, await describe({ ...scene, localMask: mask('png-b') }));
  assert.notDeepEqual(identity, await describe({ ...scene, parameters: { prompt: '换图' } }));
  assert.notDeepEqual(identity, await describeDramaShotImageEdit(candidateId, 'erase', scene));

  const model = { modelRef: 'model-1', parameters: { prompt: '提高清晰度', size: '2K' } };
  const describeModel = input => describeDramaShotImageEdit(candidateId, 'upscale', input);
  const original = await describeModel(model);
  assert.deepEqual(original, { candidateId, mode: 'upscale', modelRef: 'model-1', prompt: '提高清晰度', size: '2K', async: false, mask: null, geometry: null });
  assert.notDeepEqual(original, await describeModel({ ...model, modelRef: 'model-2' }));
  assert.notDeepEqual(original, await describeModel({ ...model, parameters: { ...model.parameters, size: '4K' } }));

  const upscale = { routeMode: 'scene', sceneKey: 'image.smart_upscale', parameters: { ...model.parameters, aspect_ratio: '16:9' } };
  const identity4K = await describeModel(upscale);
  assert.equal(identity4K.target, 'scene:image.smart_upscale');
  assert.equal(Object.hasOwn(identity4K, 'async'), false);
  assert.notDeepEqual(identity4K, original);
  assert.notDeepEqual(identity4K, await describeModel({ ...upscale, parameters: { ...upscale.parameters, aspect_ratio: '9:16' } }));
  assert.notDeepEqual(identity4K, await describeModel({ ...upscale, parameters: { ...upscale.parameters, size: '4K' } }));
});

test('历史版本只读预览保存的镜号和词，恢复以当前修订提交并读回历史定稿', async () => {
  const historicalId = uuid(65);
  const historical = { ...set, id: historicalId, version: 1, revision: 1, isCurrent: false };
  const restored = { ...historical, revision: 4, isCurrent: true };
  const older = { ...shotView, setId: historicalId, shotNumber: 9, description: '原来的夜景', videoPrompt: '历史运镜词' };
  const signed = { materials: [], assets: [fixtureAsset(assetId, 'image/png'), fixtureAsset(videoId, 'video/mp4')] };
  const calls = mockFetch([{ items: [set, historical] }, { set: historical, shots: [older] }, signed,
    () => Response.json(restored, { status: 201 }), { set: restored, shots: [older] }, signed]);
  assert.deepEqual((await apiListDramaStoryboardVersions(episodeId)).map(item => item.version), [2, 1]);
  const preview = await apiReadDramaStoryboard(projectId, episodeId, { setId: historicalId });
  assert.equal(preview.shots[0].number, 9);
  assert.equal(preview.shots[0].creationForm.video.prompt, '历史运镜词');
  const received = await apiRestoreDramaStoryboardVersion(episodeId, historicalId, { requestId: uuid(67), baseSetRevision: set.revision });
  const current = await apiReadDramaStoryboard(projectId, episodeId);
  assert.deepEqual(current.set, received);
  assert.equal(current.shots[0].storyboardImage.id, candidateId);
  assert.equal(current.shots[0].storyboardVideo.id, secondCandidateId);
  assert.equal(current.shots[0].storyboardVideo.url, `https://mio.test/${videoId}`);
  assert.deepEqual(calls.map(call => call.url), [`${storyboard}/versions`, `${storyboard}/versions/${historicalId}`, media,
    `${storyboard}/versions/${historicalId}/restore`, storyboard, media]);
  assert.deepEqual(content(calls[3]), { requestId: uuid(67), baseSetRevision: set.revision });
});

test('首次分镜省略版本，整集重做带当前版本和原指令，成功后才交接读回', async () => {
  for (const command of [{ action: 'storyboard_generate' }, snapshotCommand]) {
    const calls = mockFetch([catalog, call => Response.json(receipt(idOf(call)), { status: 202 }), { set, shots: [] }]);
    const signal = new AbortController().signal;
    const result = await finishDramaStoryboardTask({ projectId, ownerId, episodeId, command, signal, apply: async task => {
      assert.equal(task.output.storyboardSet.id, setId);
      assert.equal(pendingDramaStoryboardTask(projectId, episodeId, ownerId)?.directorTaskId, taskId);
      assert.equal(pendingDramaStoryboardTask(projectId, episodeId, uuid(29)), undefined);
      await apiReadDramaStoryboard(projectId, episodeId, { signal });
    } });
    assert.deepEqual(calls.map(call => call.url), [models, `${storyboard}/generations`, storyboard]);
    const { action, ...fields } = command;
    assert.equal(action, result.action);
    assert.deepEqual(content(calls[1]), { ...fields, requestId: result.requestId, modelRef: 'chat:available' });
    assert.equal(pendingDramaStoryboardTask(projectId, episodeId, ownerId), undefined);
  }
});

test('空白正式集写作只提交分集修订及本集要求，回执独立于分镜', async () => {
  const command = { action: 'episode_script_generate', baseRevision: 4, instruction: '完成这一集', episodeDurationSeconds: 60 };
  const calls = mockFetch([catalog,
    call => Response.json(receipt(idOf(call), { action: command.action, settledRevision: 5 }), { status: 202 })]);
  const completed = await finishDramaStoryboardTask({ projectId, episodeId, ownerId, command, signal: new AbortController().signal,
    apply: task => assert.equal(task.settledRevision, 5) });
  assert.deepEqual(calls.map(call => call.url), [models, `/api/v1/drama-episodes/${episodeId}/script/generations`]);
  assert.deepEqual(content(calls[1]), { baseRevision: 4, instruction: '完成这一集', episodeDurationSeconds: 60,
    requestId: completed.requestId, modelRef: 'chat:available' });
  assert.equal(pendingDramaStoryboardTask(projectId, episodeId, ownerId), undefined);
});

test('明确工作簿配词才传 source，保存原镜头和原行身份', async () => {
  const originalRow = { sheetNumber: 2, sheetName: '第七集', headerRow: 2, rowNumber: 4 };
  const workbookSet = { ...set, sourceId: uuid(34) };
  const calls = mockFetch([catalog, call => Response.json(receipt(idOf(call), { output: {
    mode: 'workbook', storyboardSet: workbookSet,
  } }), { status: 202 }), { set: workbookSet, shots: [{ ...shotView, sourceRow: originalRow }] },
    { materials: [], assets: [] }]);
  const signal = new AbortController().signal;
  await finishDramaStoryboardTask({ projectId, episodeId, ownerId, signal,
    command: { action: 'storyboard_generate', source: 'workbook', baseSetRevision: 2 }, apply: async task => {
      assert.equal(task.output.storyboardSet.sourceId, workbookSet.sourceId);
      const next = await apiReadDramaStoryboard(projectId, episodeId, { signal });
      assert.deepEqual(next.shots[0].sourceRow, originalRow);
      assert.equal(next.shots[0].id, shotId);
    } });
  assert.deepEqual(content(calls[1]), { source: 'workbook', baseSetRevision: 2, modelRef: 'chat:available', requestId: idOf(calls[1]) });
});

test('工作簿配词失败时显示公开原因或中文提示，保留原有分镜和程序错误码', async () => {
  const code = 'STORYBOARD_WORKBOOK_ROW_CONFLICT';
  assert.equal(storyboardTaskErrorMessage({ code, message: '当前分镜与表格第 5 行冲突' }), '当前分镜与表格第 5 行冲突');
  assert.equal(storyboardTaskErrorMessage({ code, message: code }), '当前分镜与原表行不一致，请核对镜号和镜头内容');
  for (const [errorCode, expected, errorMessage = null] of [
    ['MODEL_OUTPUT_INVALID', '模型返回的内容不符合要求，请调整输入或切换模型后重试'],
    ['MODEL_OUTPUT_TRUNCATED', '模型输出被截断，请精简输入或更换模型'],
    ['MODEL_OUTPUT_INVALID', '请检查第 3 行', '请检查第 3 行'],
  ]) {
    const calls = mockFetch([catalog, call => Response.json(receipt(idOf(call), {
      state: 'failed', errorCode, errorMessage, output: null,
    }), { status: 202 })]);
    await assert.rejects(finishDramaStoryboardTask({
      projectId, episodeId, ownerId, signal: new AbortController().signal,
      command: { action: 'storyboard_generate', source: 'workbook', baseSetRevision: 2 },
      apply: () => assert.fail('失败任务不能采用分镜'),
    }), { code: errorCode, message: expected });
    assert.equal(calls.length, 2);
    assert.equal(pendingDramaStoryboardTask(projectId, episodeId, ownerId), undefined);
  }
});

test('选镜先分析，再在同一版本内显式执行该镜头，保留相同模型', async () => {
  const plan = { mode: 'analyze', needsClarification: false, clarification: null,
    targets: [{ shotId, shotNumber: 7, fields: ['lighting'] }] };
  const calls = mockFetch([catalog,
    call => Response.json(receipt(idOf(call), { action: 'storyboard_rework', output: plan }), { status: 202 }),
    call => Response.json(receipt(idOf(call), { action: 'storyboard_rework', output: { mode: 'execute', storyboardSet: set } }), { status: 202 })]);
  const command = { action: 'storyboard_rework', baseSetRevision: 2, instruction: '增强轮廓光', targetShotIds: [shotId] };
  const options = { projectId, episodeId, ownerId, signal: new AbortController().signal };
  let modelRef;
  await finishDramaStoryboardTask({ ...options, command: { ...command, mode: 'analyze' }, apply: (task, input) => {
    assert.deepEqual(task.output, plan);
    assert.equal(calls.length, 2);
    modelRef = input.modelRef;
  } });
  await finishDramaStoryboardTask({ ...options, command: { ...command, modelRef, mode: 'execute' }, apply: () => {} });
  assert.deepEqual(calls.map(call => call.url), [models, `${storyboard}/rework`, `${storyboard}/rework`]);
  for (const [index, mode] of [[1, 'analyze'], [2, 'execute']]) {
    const fields = { baseSetRevision: command.baseSetRevision, instruction: command.instruction, targetShotIds: command.targetShotIds };
    assert.deepEqual(content(calls[index]), { ...fields, requestId: idOf(calls[index]), modelRef, mode });
  }
  assert.notEqual(idOf(calls[1]), idOf(calls[2]));
});

test('全部适用集逐集提交，已有版本和缺正文跳过，失败仍继续其他集', async () => {
  const [existing, failed, empty, next] = [uuid(40), uuid(41), uuid(42), uuid(43)];
  const episodes = [{ id: existing, text: '已有定稿' }, { id: failed, text: '正文' },
    { id: empty, text: '' }, { id: next, text: '正文' }];
  const blank = { set: null, shots: [] };
  const outcome = { set: { ...set, episodeId: next }, shots: [] };
  const calls = mockFetch([{ set, shots: [shotView] }, blank, catalog,
    call => Response.json(receipt(idOf(call), { itemId: failed, state: 'failed', errorCode: 'MODEL_ERROR' }), { status: 202 }),
    blank, catalog, call => Response.json(receipt(idOf(call), { itemId: next }), { status: 202 }), outcome]);
  const progress = new Map();
  await finishApplicableEpisodeStoryboards({ projectId, episodes, ownerId, signal: new AbortController().signal,
    report: (id, label) => progress.set(id, label) });
  const submissions = calls.filter(call => call.options.method === 'POST');
  assert.deepEqual(submissions.map(call => call.url), [failed, next].map(id => `/api/v1/drama-episodes/${id}/storyboard/generations`));
  assert.notEqual(idOf(submissions[0]), idOf(submissions[1]));
  assert.equal(progress.get(existing), '已有分镜，已跳过');
  assert.equal(progress.get(empty), '缺少正文，已跳过');
  assert.equal(progress.get(failed), '处理失败');
  assert.equal(progress.get(next), '已生成');
});

test('多集工作簿按当前修订补齐任一镜头缺少的图像词或视频词，跳过齐全和普通版本', async () => {
  const [first, complete, ordinary, last] = [episodeId, uuid(44), uuid(45), uuid(46)];
  const episodes = [first, complete, ordinary, last].map(id => ({ id, text: '正文' }));
  const workbook = { ...set, sourceId: uuid(47) };
  const second = { ...workbook, episodeId: last, id: uuid(48), revision: 8 };
  const submit = current => call => Response.json(receipt(idOf(call), { itemId: current.episodeId,
    output: { mode: 'workbook', storyboardSet: current } }), { status: 202 });
  const calls = mockFetch([
    { set: workbook, shots: [shotView, { ...shotView, id: uuid(49), imagePrompt: '  ' }] },
    catalog, submit(workbook), { set: workbook, shots: [shotView] },
    { set: { ...workbook, episodeId: complete }, shots: [shotView] },
    { set: { ...set, episodeId: ordinary }, shots: [{ ...shotView, imagePrompt: '' }] },
    { set: second, shots: [{ ...shotView, videoPrompt: '' }] },
    catalog, submit(second), { set: second, shots: [shotView] },
  ]);
  const progress = new Map(), applied = [];
  await finishApplicableEpisodeStoryboards({ projectId, episodes, ownerId, signal: new AbortController().signal,
    report: (id, status) => progress.set(id, status), apply: id => applied.push(id) });
  const submissions = calls.filter(call => call.options.method === 'POST');
  assert.deepEqual(submissions.map(call => call.url), [first, last].map(id => '/api/v1/drama-episodes/' + id + '/storyboard/generations'));
  assert.notEqual(idOf(submissions[0]), idOf(submissions[1]));
  assert.deepEqual(submissions.map(content), [workbook, second].map((current, index) => ({
    requestId: idOf(submissions[index]), source: 'workbook', baseSetRevision: current.revision, modelRef: directorModelRef,
  })));
  assert.deepEqual(applied, [first, last]);
  assert.deepEqual([...progress.values()], ['已生成', '已有分镜，已跳过', '已有分镜，已跳过', '已生成']);
});

test('工作簿批量补词中断后沿用原请求和表格修订，取得任务编号后仅查询原任务', async () => {
  const workbook = { ...set, sourceId: uuid(50) };
  const progress = [];
  const run = text => finishApplicableEpisodeStoryboards({ projectId, ownerId, episodes: [{ id: episodeId, text }],
    signal: new AbortController().signal, report: (_, status) => progress.push(status) });
  const first = mockFetch([{ set: workbook, shots: [{ ...shotView, videoPrompt: '' }] }, catalog,
    () => { throw new TypeError('掉线'); }]);
  await run('原正文');
  const original = content(first[2]);
  assert.equal(original.source, 'workbook');
  assert.equal(original.baseSetRevision, workbook.revision);
  const result = receipt(original.requestId, { output: { mode: 'workbook', storyboardSet: workbook } });
  const retry = mockFetch([() => Response.json(result, { status: 202 }),
    () => Response.json({ error: { code: 'DRAMA_UNAVAILABLE', message: '读回失败' } }, { status: 503 })]);
  await run('');
  assert.deepEqual(retry.map(call => call.url), [storyboard + '/generations', storyboard]);
  assert.deepEqual(content(retry[0]), original);
  const read = mockFetch([result, { set: workbook, shots: [shotView] }]);
  await run('');
  assert.deepEqual(read.map(call => [call.url, call.options.method ?? 'GET']), [[tasks, 'GET'], [storyboard, 'GET']]);
  assert.equal(pendingDramaStoryboardTask(projectId, episodeId, ownerId), undefined);
  assert.deepEqual(progress, ['正在生成', '结果待确认', '正在查询原任务', '结果待确认', '正在查询原任务', '已生成']);
});

test('提交掉线后只重放冻结的请求，已取得任务编号的结果读回失败只查原任务', async () => {
  const signal = new AbortController().signal;
  const execute = apply => finishDramaStoryboardTask({ projectId, ownerId, episodeId, command: snapshotCommand, signal, apply });
  const first = mockFetch([catalog, () => { throw new TypeError('掉线'); }]);
  await assert.rejects(execute(() => assert.fail('回执未确认')));
  const original = content(first[1]);
  const replay = mockFetch([() => Response.json(receipt(original.requestId), { status: 202 })]);
  await assert.rejects(execute(() => { throw new Error('读回失败'); }), /读回失败/);
  assert.deepEqual(content(replay[0]), original);
  const restored = mockFetch([receipt(original.requestId)]);
  await execute(() => {});
  assert.deepEqual(restored.map(call => [call.url, call.options.method ?? 'GET']), [[tasks, 'GET']]);
  assert.equal(pendingDramaStoryboardTask(projectId, episodeId, ownerId), undefined);
});

test('明确修订冲突释放请求，结果未知保留原任务', async () => {
  const signal = new AbortController().signal;
  const execute = () => finishDramaStoryboardTask({ projectId, ownerId, episodeId, command: snapshotCommand, signal, apply: assert.fail });
  mockFetch([catalog, () => Response.json({ error: { code: 'REVISION_CONFLICT', message: '已变更' } }, { status: 409 })]);
  await assert.rejects(execute(), { code: 'REVISION_CONFLICT' });
  assert.equal(pendingDramaStoryboardTask(projectId, episodeId, ownerId), undefined);
  const unknown = mockFetch([catalog, call => Response.json(receipt(idOf(call), { state: 'unknown' }), { status: 202 })]);
  await assert.rejects(execute(), { state: 'unknown' });
  const original = idOf(unknown[1]);
  assert.equal(pendingDramaStoryboardTask(projectId, episodeId, ownerId)?.directorTaskId, taskId);
  const reread = mockFetch([receipt(original, { state: 'failed' })]);
  await assert.rejects(execute(), { state: 'failed' });
  assert.equal(reread[0].url, tasks);
  assert.equal(pendingDramaStoryboardTask(projectId, episodeId, ownerId), undefined);
});

test('另一页恢复旧分镜版本后，完成任务展示当前修订并允许后续重做', async () => {
  const signal = new AbortController().signal;
  const options = { projectId, episodeId, ownerId, command: snapshotCommand, signal };
  const started = mockFetch([catalog, call => Response.json(receipt(idOf(call)), { status: 202 })]);
  await assert.rejects(finishDramaStoryboardTask({ ...options, apply: () => { throw new Error('生成完成后掉线'); } }));
  const originalId = idOf(started[1]);
  const restoredSet = { ...set, id: uuid(66), version: 1, revision: 4 };
  const refreshed = mockFetch([receipt(originalId), { set: restoredSet, shots: [] }, catalog,
    call => Response.json(receipt(idOf(call), { output: { storyboardSet: { ...set, version: 3, revision: 5 } } }), { status: 202 })]);
  const finished = await finishDramaStoryboardTask({ ...options, command: undefined, apply: async task => {
    const snapshot = await apiReadDramaStoryboard(projectId, episodeId, { signal });
    assert.throws(() => requireDirectorVersion({ set: { ...restoredSet, revision: 2 } }, task), /已完成/);
    requireDirectorVersion(snapshot, task);
    assert.equal(snapshot.set.version, 1);
    assert.equal(snapshot.set.revision, 4);
  } });
  assert.equal(finished.state, 'succeeded');
  assert.equal(pendingDramaStoryboardTask(projectId, episodeId, ownerId), undefined);
  const next = await finishDramaStoryboardTask({ ...options, command: { ...snapshotCommand, baseSetRevision: 4 }, apply: () => {} });
  assert.deepEqual(refreshed.map(call => call.url), [tasks, storyboard, models, `${storyboard}/generations`]);
  assert.equal(content(refreshed[3]).baseSetRevision, 4);
  assert.notEqual(next.requestId, originalId);
});

test('读原返工任务的主体引用丢失是明确终态，503 查询仍保留原编号', async () => {
  const signal = new AbortController().signal;
  const command = { action: 'storyboard_rework', mode: 'execute', baseSetRevision: 2, instruction: '强化光影',
    targetShotIds: [shotId], modelRef: directorModelRef, analysisTaskId: uuid(91) };
  const options = { projectId, episodeId, ownerId, command, signal, apply: () => { throw new Error('页面已离开'); } };
  const accepted = mockFetch([call => Response.json(receipt(idOf(call), { action: command.action }), { status: 202 })]);
  await assert.rejects(finishDramaStoryboardTask(options), /页面已离开/);
  assert.deepEqual(accepted.map(call => call.url), [`${storyboard}/rework`]);
  assert.equal(content(accepted[0]).modelRef, command.modelRef);
  const originalId = idOf(accepted[0]);
  const reread = mockFetch([
    () => Response.json({ error: { code: 'DRAMA_UNAVAILABLE', message: '暂不可用' } }, { status: 503 }),
    () => Response.json({ error: { code: 'STORYBOARD_REWORK_SUBJECT_REFERENCE_LOST', message: '主体已变更' } }, { status: 409 }),
  ]);
  await assert.rejects(finishDramaStoryboardTask(options), { code: 'DRAMA_UNAVAILABLE' });
  assert.equal(pendingDramaStoryboardTask(projectId, episodeId, ownerId)?.directorInput.requestId, originalId);
  await assert.rejects(finishDramaStoryboardTask(options), { code: 'STORYBOARD_REWORK_SUBJECT_REFERENCE_LOST' });
  assert.deepEqual(reread.map(call => call.url), [tasks, tasks]);
  assert.equal(pendingDramaStoryboardTask(projectId, episodeId, ownerId), undefined);
});

test('局改确认提交原分析编号、指定镜头和修订，读回时对白仍是原文', async () => {
  const analysisTaskId = uuid(92);
  const command = { action: 'storyboard_rework', baseSetRevision: set.revision, targetShotIds: [shotId],
    instruction: '只改光影' };
  const calls = mockFetch([
    catalog,
    call => Response.json(receipt(idOf(call), { id: analysisTaskId, action: command.action,
      output: { mode: 'analyze', targets: [{ shotId, fields: ['lighting'] }] } })),
    call => Response.json(receipt(idOf(call), { action: command.action,
      output: { mode: 'execute', storyboardSet: { ...set, revision: 4 } } })),
    { set: { ...set, revision: 4 }, shots: [{ ...shotView, audioClips: [], lighting: '月光' }] },
    { materials: [], assets: [] },
  ]);
  const ctx = { projectId, episodeId, ownerId, signal: new AbortController().signal };
  let modelRef;
  const analysis = await finishDramaStoryboardTask({ ...ctx, command: { ...command, mode: 'analyze' }, apply: (result, input) => {
    modelRef = input.modelRef;
    assert.deepEqual(result.output.targets.map(item => item.fields), [['lighting']]);
  } });
  await finishDramaStoryboardTask({ ...ctx, command: { ...command, modelRef, mode: 'execute', analysisTaskId: analysis.id }, apply: async task => {
    const snapshot = await apiReadDramaStoryboard(projectId, episodeId);
    requireDirectorVersion(snapshot, task);
    assert.equal(snapshot.shots[0].lightShadow, '月光');
    assert.deepEqual(snapshot.shots[0].dialogues, shotView.dialogues);
  } });
  assert.deepEqual(calls.map(item => item.url), [models, `${storyboard}/rework`, `${storyboard}/rework`, storyboard, media]);
  const { action: _action, ...params } = command;
  assert.equal(modelRef, directorModelRef);
  assert.deepEqual(content(calls[1]), { ...params, modelRef, mode: 'analyze', requestId: idOf(calls[1]) });
  assert.deepEqual(content(calls[2]), { ...params, modelRef, mode: 'execute', requestId: idOf(calls[2]), analysisTaskId });
});

test('缺少账号或旧版分镜任务记录损坏时，停止提交并保留原记录', async () => {
  const signal = new AbortController().signal;
  const options = { projectId, episodeId, command: snapshotCommand, signal, apply: assert.fail };
  const calls = mockFetch([]);
  await assert.rejects(finishDramaStoryboardTask(options), { code: 'TASK_STORAGE' });
  const oldKey = `miioo:pending_storyboard_generation:${ownerId}:${projectId}`;
  localStorage.setItem(oldKey, '{');
  try {
    await assert.rejects(finishDramaStoryboardTask({ ...options, ownerId }), /任务记录无法读取/);
    assert.equal(localStorage.getItem(oldKey), '{');
    assert.equal(calls.length, 0);
  } finally { localStorage.removeItem(oldKey); }
});

test('落盘失败阻止派发，受理编号落盘失败后仍只读取原任务', async () => {
  const signal = new AbortController().signal;
  const options = { projectId, episodeId, ownerId, command: snapshotCommand, signal, apply: () => {} };
  const originalSet = localStorage.setItem;
  const before = mockFetch([]);
  localStorage.setItem = () => { throw new Error('空间不足'); };
  try {
    await assert.rejects(finishDramaStoryboardTask(options), { code: 'TASK_STORAGE' });
    assert.equal(before.length, 0);
  } finally { localStorage.setItem = originalSet; }

  const accepted = mockFetch([catalog, call => {
    localStorage.setItem = () => { throw new Error('空间不足'); };
    return Response.json(receipt(idOf(call)), { status: 202 });
  }]);
  try {
    await assert.rejects(finishDramaStoryboardTask(options), { code: 'TASK_STORAGE' });
    assert.equal(pendingDramaStoryboardTask(projectId, episodeId, ownerId)?.directorTaskId, taskId);
  } finally { localStorage.setItem = originalSet; }
  const resumed = mockFetch([receipt(idOf(accepted[1]))]);
  await finishDramaStoryboardTask(options);
  assert.deepEqual(resumed.map(call => call.url), [tasks]);
});

test('切集时未收到回包仍保留提交编号，其他集独立读取，返回原集重放原请求', async () => {
  const controller = new AbortController();
  const calls = mockFetch([catalog, call => {
    controller.abort();
    return Response.json(receipt(idOf(call)), { status: 202 });
  }]);
  const scope = { projectId, episodeId, ownerId };
  await assert.rejects(finishDramaStoryboardTask({ ...scope, command: snapshotCommand, signal: controller.signal, apply: assert.fail }));
  assert.equal(pendingDramaStoryboardTask(projectId, episodeId, ownerId)?.directorInput.requestId, idOf(calls[1]));
  assert.equal(pendingDramaStoryboardTask(projectId, episodeId, ownerId)?.directorTaskId, undefined);

  const otherEpisodeId = uuid(30);
  const checkOther = mockFetch([{ set: null, shots: [] }]);
  assert.equal(pendingDramaStoryboardTask(projectId, otherEpisodeId, ownerId), undefined);
  await apiReadDramaStoryboard(projectId, otherEpisodeId);
  assert.deepEqual(checkOther.map(call => call.url), [`/api/v1/drama-episodes/${otherEpisodeId}/storyboard`]);

  const returned = mockFetch([receipt(idOf(calls[1]))]);
  await finishDramaStoryboardTask({ ...scope, signal: new AbortController().signal, apply: () => {} });
  assert.deepEqual(returned.map(call => call.url), [`${storyboard}/generations`]);
  assert.deepEqual(content(returned[0]), content(calls[1]));
});

test('已失败任务的清理受阻时，下一次继续读同一任务，清理后才允许新提交', async () => {
  const originalSet = localStorage.setItem;
  const options = { projectId, episodeId, ownerId, command: snapshotCommand,
    signal: new AbortController().signal, apply: () => {} };
  const first = mockFetch([catalog, call => {
    localStorage.setItem = (key, value) => {
      if (value === '[]') throw new Error('存储暂不可写');
      originalSet(key, value);
    };
    return Response.json(receipt(idOf(call), { state: 'failed' }), { status: 202 });
  }]);
  try { await assert.rejects(finishDramaStoryboardTask(options), { code: 'TASK_STORAGE' }); }
  finally { localStorage.setItem = originalSet; }
  const oldId = idOf(first[1]);
  const checks = mockFetch([receipt(oldId, { state: 'failed' }), catalog, call => Response.json(receipt(idOf(call)), { status: 202 })]);
  await assert.rejects(finishDramaStoryboardTask(options), { state: 'failed' });
  const next = await finishDramaStoryboardTask(options);
  assert.deepEqual(checks.map(call => call.url), [tasks, models, `${storyboard}/generations`]);
  assert.notEqual(next.requestId, oldId);
});

test('分镜画面描述的主体提及解析、原子编辑序列化、兜底拼接与回执同步保持 UUID 单一事实源', async () => {
  const heroId = uuid(81), bladeId = uuid(82), dragonCharId = uuid(83), dragonPropId = uuid(84), deletedId = uuid(85);
  const subjects = [
    { id: heroId, name: '小狂', type: 'char', imageUrl: 'https://img.test/hero.png' },
    { id: bladeId, name: '小狂刀', type: 'prop', imageUrl: 'https://img.test/blade.png' },
    { id: dragonCharId, name: '青龙', type: 'char', imageUrl: 'https://img.test/dragon-char.png' },
    { id: dragonPropId, name: '青龙', type: 'prop', imageUrl: 'https://img.test/dragon-prop.png' },
    { id: uuid(86), name: 'Jack', type: 'char' },
  ];
  const byId = buildDramaSubjectMap(subjects);

  const raw = `黄昏城门前，@[${heroId.toUpperCase()}]肩扛@[${bladeId}]，腰挂@[${dragonPropId}]望向@[${dragonCharId}]与@[${deletedId}]`;
  assert.deepEqual(parseDramaSubjectMentions(raw, byId), [
    { kind: 'text', text: '黄昏城门前，' },
    { kind: 'mention', id: heroId, name: '小狂', type: 'char' },
    { kind: 'text', text: '肩扛' },
    { kind: 'mention', id: bladeId, name: '小狂刀', type: 'prop' },
    { kind: 'text', text: '，腰挂' },
    { kind: 'mention', id: dragonPropId, name: '青龙', type: 'prop' },
    { kind: 'text', text: '望向' },
    { kind: 'mention', id: dragonCharId, name: '青龙', type: 'char' },
    { kind: 'text', text: `与@[${deletedId}]` },
  ]);
  assert.equal(showDramaPrompt(raw, byId), `黄昏城门前，@小狂肩扛@小狂刀，腰挂@青龙望向@青龙与@[${deletedId}]`);

  const editorRoot = {
    childNodes: [
      { nodeType: 3, textContent: '黄昏城门前，' },
      { nodeType: 1, tagName: 'SPAN', dataset: { subjectId: dragonCharId }, textContent: '@青龙' },
      { nodeType: 3, textContent: '手握' },
      { nodeType: 1, tagName: 'SPAN', dataset: { subjectId: dragonPropId }, textContent: '@青龙' },
      { nodeType: 1, tagName: 'DIV', childNodes: [{ nodeType: 1, tagName: 'BR', childNodes: [] }] },
      { nodeType: 1, tagName: 'DIV', childNodes: [{ nodeType: 3, textContent: `保留@[${deletedId}]` }] },
    ],
  };
  assert.equal(
    serializeSubjectMentionEditor(editorRoot),
    `黄昏城门前，@[${dragonCharId}]手握@[${dragonPropId}]\n\n保留@[${deletedId}]`,
  );
  assert.deepEqual(findActiveMentionQuery('走向@小狂'), { start: 2, query: '小狂' });
  assert.equal(findActiveMentionQuery(`保留@[${deletedId}`), null);
  assert.equal(findActiveMentionQuery('@小狂 空格后'), null);

  assert.equal(writeDramaPrompt('@小狂肩扛@小狂刀，@Jack回头，@Jackson不停，@青龙待定', subjects),
    `@[${heroId}]肩扛@[${bladeId}]，@[${uuid(86)}]回头，@Jackson不停，@青龙待定`);

  const fallbackPrompt = buildStoryboardPrompt({
    params: { framing: '中景', cameraMotion: '固定机位', angle: '平视拍摄', composition: '中心构图', duration: '5s' },
    lightShadow: `斜阳勾亮@[${heroId}]披风`,
    ambientSound: `@[${bladeId}]轻鸣`,
    description: `@[${heroId}]肩扛@[${bladeId}]`,
    narration: { segments: [{ role: '旁白', lines: `注视@[${deletedId}]` }] },
  }, byId);
  assert.equal(
    fallbackPrompt,
    `中景，固定机位，平视拍摄，中心构图，5s\n斜阳勾亮@小狂披风，@小狂刀轻鸣\n@小狂肩扛@小狂刀\n旁白：注视@[${deletedId}]`,
  );

  const shot = {
    id: shotId,
    number: 1,
    description: `@[${heroId}]站立`,
    lightShadow: '',
    ambientSound: '',
    params: { framing: '中景', cameraMotion: '固定机位', angle: '平视拍摄', composition: '中心构图', duration: '5s' },
    narration: { segments: [] },
    mainRefs: [
      { id: heroId, subjectId: heroId, type: 'char', name: '小狂', url: 'https://img.test/hero.png' },
      { id: assetId, assetId, type: 'image/png', role: '镜头参考', url: 'https://img.test/manual.png' },
    ],
  };
  const edited = { ...shot, description: `@[${heroId}]肩扛@[${bladeId}]` };
  assert.deepEqual(dramaShotFieldChanges(shot, edited), { description: `@[${heroId}]肩扛@[${bladeId}]` });
  const unchanged = syncShotSubjectMainRefs(edited, [heroId], subjects);
  assert.equal(unchanged, edited);
  const synced = syncShotSubjectMainRefs(edited, [heroId, bladeId], subjects);
  assert.deepEqual(synced.mainRefs.map(ref => [ref.subjectId ?? ref.assetId, ref.url]), [
    [heroId, 'https://img.test/hero.png'],
    [bladeId, 'https://img.test/blade.png'],
    [assetId, 'https://img.test/manual.png'],
  ]);
});

test('创作视频与创作图片提示词无定稿图主体照常着色，长名优先不截断且区分主体与参考图类型', () => {
  const swordsmanId = uuid(91), forestId = uuid(92), roadId = uuid(93), swordId = uuid(94), clothId = uuid(95), jackId = uuid(96);
  const items = storyboardPromptReferenceItems({
    chars: [
      { id: swordsmanId, name: '剑士', type: 'character' },
      { id: jackId, name: 'Jack', type: 'character' },
    ],
    scenes: [
      { id: forestId, name: '洛兰林地', type: 'scene' },
      { id: roadId, name: '洛兰林地古道', type: 'scene' },
    ],
    props: [
      { id: swordId, name: '剑', type: 'prop' },
      { id: clothId, name: '符布', type: 'prop' },
    ],
    refSubjects: [],
    refImages: [
      { id: swordsmanId, subjectId: swordsmanId, name: '剑士', url: 'https://img.test/swordsman.png' },
      { id: assetId, assetId, name: '背景参考', url: 'https://img.test/manual.png' },
    ],
    refVideos: [{ id: videoId, name: '运镜参考' }],
    refAudios: [{ id: voiceAsset, name: '配音参考' }],
  });
  assert.deepEqual(items.map(({ name, _type }) => [name, _type]), [
    ['剑士', 'char'],
    ['Jack', 'char'],
    ['洛兰林地', 'scene'],
    ['洛兰林地古道', 'scene'],
    ['剑', 'prop'],
    ['符布', 'prop'],
    ['背景参考', 'image'],
    ['运镜参考', 'video'],
    ['配音参考', 'audio'],
  ]);

  const segments = parsePanelPromptMentions(
    '@剑士在@洛兰林地古道挥舞@剑，左臂@符布，路过@洛兰林地，@Jack回头而@Jackson不动，保持@主体与@大明湖畔御舟一致',
    items,
  );
  assert.deepEqual(segments, [
    { kind: 'mention', name: '剑士', type: 'char' },
    { kind: 'text', text: '在' },
    { kind: 'mention', name: '洛兰林地古道', type: 'scene' },
    { kind: 'text', text: '挥舞' },
    { kind: 'mention', name: '剑', type: 'prop' },
    { kind: 'text', text: '，左臂' },
    { kind: 'mention', name: '符布', type: 'prop' },
    { kind: 'text', text: '，路过' },
    { kind: 'mention', name: '洛兰林地', type: 'scene' },
    { kind: 'text', text: '，' },
    { kind: 'mention', name: 'Jack', type: 'char' },
    { kind: 'text', text: '回头而@Jackson不动，保持@主体与@大明湖畔御舟一致' },
  ]);
});
