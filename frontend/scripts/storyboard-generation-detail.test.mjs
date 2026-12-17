import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { findCandidateHistory, applyCandidateHistory } from '../src/utils/StoryboardGenerationDetail.js';

const candidate = {
  id: 'c', assetId: 'a', source: 'generated', mediaType: 'video', outputIndex: 0, taskId: 'domain',
  created_at: '2026-12-16T00:00:00Z',
};
const history = {
  historyId: 'h', assetId: 'a', mediaType: 'video', outputIndex: 0, taskId: 'native', completedAt: '2026-12-15T00:00:00Z',
  sourceSnapshot: { modelId: 'internal', parameters: { durationSeconds: 6, generateAudio: false, imageAssetIds: ['ref'] } },
};

test('按资产、类型及原输出序号匹配，领域与原生任务编号不混用', () => {
  assert.equal(findCandidateHistory(candidate, [history]), history);
  for (const other of [{ outputIndex: 1 }, { assetId: 'other' }, { mediaType: 'image' }]) {
    assert.equal(findCandidateHistory(candidate, [{ ...history, ...other }]), null);
  }
  assert.equal(findCandidateHistory(candidate, [history, { ...history, historyId: 'other' }]), null);
});

test('历史保留真实参数、关闭声音、完成时间和原始参考身份，创建时间独立', () => {
  const result = applyCandidateHistory(candidate, history);
  assert.equal(result.generation.generateAudio, false);
  assert.equal(result.generation.durationSeconds, 6);
  assert.equal(result.generation.references[0].assetId, 'ref');
  assert.equal(result.generation.completedAt, history.completedAt);
  assert.equal(result.created_at, candidate.created_at);
  assert.equal(result.generation.modelName, undefined);
});

test('空快照无参数，未匹配不改原候选', () => {
  assert.equal(applyCandidateHistory(candidate, null), candidate);
  const result = applyCandidateHistory(candidate, { ...history, sourceSnapshot: { episodeId: 'e' } });
  assert.equal(result.generation.ratio, undefined);
  assert.equal(result.generation.resolution, undefined);
  assert.deepEqual(result.generation.references, []);
});

const hook = readFileSync(new URL('../src/hooks/useCandidateGenerationDetail.js', import.meta.url), 'utf8');
const snapshotDetail = new Function('useEffect', 'useState', 'getAuthSessionGeneration', 'useDramaSnapshotReferences', 'readCandidateGenerationDetail',
  hook.slice(hook.indexOf('export default function')).replace('export default ', '') + ';return useCandidateGenerationDetail;'
)(effect => effect(), () => [null], () => 1, (id, refs) => {
  assert.equal(id, 'project');
  return refs.map(item => ({ ...item, url: '/signed' }));
}, () => assert.fail('已有快照不得补查历史或原生任务'));

test('正式图片候选保留快照和重复用途，不再按地址合并，不回查历史或借用当前表单', async () => {
  const references = [
    { assetId: 'a', role: 'character', name: '角色甲' }, { assetId: 'b', role: 'scene' },
    { assetId: 'c', role: 'prop' }, { assetId: 'a', role: 'reference_image' },
  ];
  const generation = {
    modelRef: 'internal', modelName: '生成模型', ratio: '4:3', resolution: '2K',
    completedAt: '2026-12-10T00:00:00Z', references,
  };
  const image = { ...candidate, mediaType: 'image', generation, displayPrompt: '原始提示词', createdAt: '2026-12-11T00:00:00Z' };
  const adapter = readFileSync(new URL('../src/api/StoryboardV1Adapter.js', import.meta.url), 'utf8');
  const read = new Function('readShotCandidates', 'records', 'key', 'resolve',
    adapter.slice(adapter.indexOf('export async function candidatesStoryboardV1'), adapter.indexOf('export async function registerStoryboardV1'))
      .replace('export ', '') + ';return candidatesStoryboardV1;'
  )(async () => ({ items: [image] }), new Map(), x => x, async () => new Map());
  const [media] = await read('project', 'shot');
  assert.equal(media.prompt, image.displayPrompt);
  assert.equal(media.created_at, image.createdAt);
  const result = snapshotDetail('project', 'shot', media);
  assert.deepEqual(result.generation, generation);
  assert.equal(result.displayPrompt, image.displayPrompt);
  assert.deepEqual(result.references.map(item => item.role), ['character', 'scene', 'prop', 'reference_image']);
  assert.ok(result.references.every(item => item.url === '/signed'));
  assert.equal(applyCandidateHistory(image, history), image);
});

test('视频候选已有快照时只重签项目公开引用，跳过历史与原生任务', () => {
  const generation = {
    mediaType: 'video', modelName: '历史模型', modelRef: 'custom:model:hidden', ratio: '1:1', resolution: '720p',
    mode: 'full', durationSeconds: 8, generateAudio: false, completedAt: '2026-12-01T01:00:00Z',
    references: [
      { assetId: 'first', mediaType: 'image', role: 'first_frame' },
      { materialId: 'm', mediaType: 'image', role: 'character', name: '阿青' },
      { assetId: 'v', mediaType: 'video', role: 'reference_video' },
      { assetId: 'manual', mediaType: 'audio', role: 'reference_audio' },
    ],
  };
  const value = snapshotDetail('project', 'shot', { ...candidate, displayPrompt: '原提示词', generation });
  assert.equal(value.displayPrompt, '原提示词');
  assert.deepEqual(value.generation, generation);
  assert.deepEqual(value.references, generation.references.map(item => ({ ...item, url: '/signed' })));
  assert.equal(value.created_at, candidate.created_at);
});

const source = readFileSync(new URL('../src/api/StoryboardGenerationDetail.js', import.meta.url), 'utf8')
  .replace(/^import .*;$/gm, '').replace('export ', '');
function reader(requestJson) {
  const env = { requestJson, getAuthSessionGeneration: () => 1, assertAuthSessionGeneration() {},
    applyCandidateHistory, findCandidateHistory, console: { warn() {} } };
  return new Function(...Object.keys(env), source + ';return readCandidateGenerationDetail;')(...Object.values(env));
}
const nativeRow = { ...history, displayPrompt: '历史提示词',
  sourceSnapshot: { episodeId: 'ep', shotNumber: 3, modelId: 'route-model', name: '视频生成' } };
const output = { index: 0, mediaType: 'video', status: 'registered', assetId: 'a', durationSeconds: 8.2, width: 1024 };
const job = {
  id: 'native', modelRef: 'model-ref', mode: 'full', completedAt: '2026-12-15T00:00:01Z', outputs: [output],
  effectiveParameters: { ratio: '4:3', resolution: '720p', durationSeconds: 8, generateAudio: false,
    prompt: 'private', references: [{ assetId: 'private', mediaType: 'audio' }] },
  inputSnapshot: [{ role: 'provider_voice', assetId: 'private' }], providerPrompt: 'private',
};

test('旧视频跨页匹配后只读原生视频任务并核对输出，仅取可靠请求参数', async () => {
  const urls = [];
  const { signal } = new AbortController();
  const read = reader(async (url, options) => {
    urls.push(url);
    assert.equal(options.signal, signal);
    if (urls.length === 1) return { items: [{ ...nativeRow, outputIndex: 1 }], nextCursor: 'a/b' };
    if (urls.length === 2) return { items: [nativeRow], nextCursor: null };
    return job;
  });
  const detail = await read('s', candidate, { signal });
  assert.deepEqual(urls, [
    '/api/v1/drama-shots/s/generation-history?mediaType=video&limit=10',
    '/api/v1/drama-shots/s/generation-history?mediaType=video&limit=10&cursor=a%2Fb',
    '/api/v1/compute/videos/native',
  ]);
  assert.equal(detail.displayPrompt, '历史提示词');
  assert.deepEqual(detail.generation, {
    mode: 'full', modelName: undefined, modelRef: 'model-ref', ratio: '4:3', resolution: '720p',
    generateAudio: false, durationSeconds: 8, references: [], completedAt: history.completedAt, editMode: undefined,
  });
  assert.equal(JSON.stringify(detail).includes('private'), false);
  const withoutCompletedAt = await reader(url => url.includes('compute') ? job
    : { items: [{ ...nativeRow, completedAt: null }] })('s', candidate);
  assert.equal(withoutCompletedAt.generation.completedAt, job.completedAt);
});

test('视频编辑用公开编辑参数和原片，同名文案或领域任务编号都不足以请求原生任务', async () => {
  for (const editMode of ['upscale', 'subtitle_remove']) {
    const sourceSnapshot = { ...nativeRow.sourceSnapshot, editMode, resolution: '1080p', sourceAssetId: 'original' };
    const calls = [];
    const edited = await reader(url => {
      calls.push(url);
      return { items: [{ ...nativeRow, sourceSnapshot }] };
    })('s', { ...candidate, source: 'edited' });
    assert.deepEqual(calls, ['/api/v1/drama-shots/s/generation-history?mediaType=video&limit=10']);
    assert.equal(edited.generation.editMode, editMode);
    assert.equal(edited.generation.resolution, '1080p');
    assert.deepEqual(edited.generation.references, [{ assetId: 'original', mediaType: 'video', role: 'reference_video' }]);
  }
  for (const row of [
    { ...nativeRow, taskId: 'domain' }, { ...nativeRow, sourceSnapshot: { name: '视频生成' } }, history,
    { ...nativeRow, sourceSnapshot: { ...nativeRow.sourceSnapshot, editMode: 'upscale' } },
  ]) {
    const calls = [];
    await reader(url => { calls.push(url); return { items: [row] }; })('s', candidate);
    assert.equal(calls.length, 1);
  }
});

test('任务、原件、媒体类型、登记状态或序号不符时不挪用参数，补查失败保留历史字段', async () => {
  const wrong = [{ assetId: 'other' }, { index: 1 }, { mediaType: 'image' }, { status: 'failed' }];
  for (const response of [null, { ...job, id: 'domain' }, ...wrong.map(fields => ({ ...job, outputs: [{ ...output, ...fields }] }))]) {
    const read = reader(url => {
      if (!url.includes('compute')) return { items: [nativeRow] };
      if (!response) throw new Error('任务已不可读');
      return response;
    });
    const detail = await read('s', candidate);
    assert.equal(detail.generation.modelRef, undefined);
    assert.equal(detail.generation.durationSeconds, undefined);
    assert.equal(detail.displayPrompt, '历史提示词');
    assert.equal(detail.generation.completedAt, history.completedAt);
  }
});

test('跨页重复身份不补查，旧历史公开的首尾帧、混合引用与主体保序显示', async () => {
  const read = reader(url => ({ items: [nativeRow], nextCursor: url.includes('cursor') ? null : 'page-2' }));
  assert.equal(await read('s', candidate), candidate);
  const parameters = {
    firstFrame: { assetId: 'first' }, lastFrame: { assetId: 'last' },
    references: [{ materialId: 'm' }, { assetId: 'audio', mediaType: 'audio' }],
    subjects: [{ name: '小云', images: [{ assetId: 's' }] }],
  };
  const value = applyCandidateHistory(candidate, { ...history, sourceSnapshot: { parameters } });
  assert.deepEqual(value.generation.references.map(item => item.assetId ?? item.materialId), ['first', 'last', 'm', 'audio', 's']);
  assert.equal(value.generation.references.at(-1).name, '小云');
});
