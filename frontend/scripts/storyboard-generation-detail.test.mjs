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
  const hook = readFileSync(new URL('../src/hooks/useCandidateGenerationDetail.js', import.meta.url), 'utf8');
  const useDetail = new Function('useEffect', 'useState', 'getAuthSessionGeneration', 'useDramaSnapshotReferences', 'readCandidateGenerationDetail',
    hook.slice(hook.indexOf('export default function')).replace('export default ', '') + ';return useCandidateGenerationDetail;'
  )(effect => effect(), () => [null], () => 1, (id, refs) => {
    assert.equal(id, 'project');
    return refs.map(item => ({ ...item, url: '/signed' }));
  }, () => assert.fail('不得回查历史'));
  const result = useDetail('project', 'shot', media);
  assert.deepEqual(result.generation, generation);
  assert.equal(result.displayPrompt, image.displayPrompt);
  assert.deepEqual(result.references.map(item => item.role), ['character', 'scene', 'prop', 'reference_image']);
  assert.ok(result.references.every(item => item.url === '/signed'));
  assert.equal(applyCandidateHistory(image, history), image);
});
