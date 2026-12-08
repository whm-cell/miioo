import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { cache, mockFetch, request } from './lib/mio-contract-harness.mjs';
import { episodeDisplayStatus, isEpisodeEditingUnlocked, resolveEpisodeSteps } from '../src/utils/EpisodeEditingProgress.js';
import { buildEpisodeStatusMap } from '../src/utils/episodeStatusAdapter.js';

test('仅第一集进入剪辑：跨设备重建得到相同状态，其他分集不解锁', () => {
  const episodes = [{ id: 'a', status: 'editing' }, { id: 'b', status: 'storyboarded' }, { id: 'c', status: 'scripted' }];
  assert.deepEqual(buildEpisodeStatusMap(null, episodes), { 0: 'generated', 1: 'storyboarded', 2: 'pending' });
  assert.deepEqual(episodes.filter(isEpisodeEditingUnlocked).map(e => e.id), ['a']);
  assert.equal(resolveEpisodeSteps([], episodes).has('edit'), true);
});
test('旧浏览器 edit 解锁与生成视频不能使任何分集进入剪辑', () => {
  const episodes = [{ status: 'storyboarded' }, { status: 'generated' }, { status: 'videos_ready' }];
  assert.equal(resolveEpisodeSteps(['edit'], episodes).has('edit'), false);
  assert.deepEqual(episodes.map(episodeDisplayStatus), ['storyboarded', 'storyboarded', 'storyboarded']);
});
test('概览顺序不同或状态过期，不覆盖分集列表的权威进度', () => {
  const episodes = [{ id: 'a', status: 'editing' }, { id: 'b', status: 'storyboarded' }];
  const overview = { episode_progress: [{ episode_id: 'b', status: 'editing' }, { episode_id: 'a', status: 'storyboarded' }] };
  assert.deepEqual(buildEpisodeStatusMap(overview, episodes), { 0: 'generated', 1: 'storyboarded' });
});
test('完成状态保持完成且可进入剪辑，缺少状态不能借数量解锁剪辑', () => {
  assert.equal(episodeDisplayStatus({ status: 'edited' }), 'edited');
  assert.equal(isEpisodeEditingUnlocked({ status: 'edited' }), true);
  assert.equal(isEpisodeEditingUnlocked({ storyboard_count: 10 }), false);
});
const { apiStartEpisodeEditing } = await import('../src/api/EpisodeEditing.js');
const { K } = await import('../src/utils/cacheKeys.js');
const projectId = 'a0000000-0000-4000-8000-000000000001';
const episodeId = 'a0000000-0000-4000-8000-000000000002';
const otherId = 'a0000000-0000-4000-8000-000000000003';
const editCacheKeys = [K.episodes(projectId), K.projectOverview(projectId)];
const confirmedEpisode = { id: episodeId, projectId, status: 'editing', revision: 8 };
test.before(() => request.setAuthSession({ userId: 'editor', sessionId: 'edit-session' }));

function editCache(value) {
  return Promise.all(editCacheKeys.map(key => cache.cached(key, async () => value, { ttl: 60_000 })));
}

test('按分集修订提交 Mio 开编，确认归属和状态后才失效缓存', async () => {
  editCacheKeys.forEach(key => cache.invalidate(key));
  await editCache('before');
  const calls = mockFetch([confirmedEpisode]);
  assert.deepEqual(await apiStartEpisodeEditing(projectId, episodeId, 7), confirmedEpisode);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, `/api/v1/drama-episodes/${episodeId}/start-edit`);
  assert.equal(calls[0].options.method, 'POST');
  const body = JSON.parse(calls[0].options.body);
  assert.match(body.requestId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.deepEqual(body, { requestId: body.requestId, baseRevision: 7 });
  assert.deepEqual(await editCache('after'), ['after', 'after']);
});

test('旧版本、状态未推进、项目或分集不符时拒绝解锁并保留缓存', async () => {
  editCacheKeys.forEach(key => cache.invalidate(key));
  await editCache('before');
  for (const response of [
    () => Response.json({ error: { code: 'REVISION_CONFLICT', message: '修订冲突' } }, { status: 409 }),
    { ...confirmedEpisode, status: 'storyboarded' },
    { ...confirmedEpisode, id: otherId },
    { ...confirmedEpisode, projectId: otherId },
  ]) {
    const calls = mockFetch([response]);
    await assert.rejects(apiStartEpisodeEditing(projectId, episodeId, 7));
    assert.equal(calls.length, 1);
    assert.deepEqual(await editCache('unexpected'), ['before', 'before']);
  }
});

test('无效分集修订在 API 边界拒绝提交', async () => {
  const calls = mockFetch([]);
  for (const revision of [undefined, 0, '7', 1.5]) await assert.rejects(apiStartEpisodeEditing(projectId, episodeId, revision), /当前修订/);
  assert.equal(calls.length, 0);
});

const homeSource = readFileSync(new URL('../src/pages/Home.jsx', import.meta.url), 'utf8');
function enterHarness(scriptEpisodes = [
  { id: 'e', projectId: 'p', status: 'storyboarded', revision: 7 },
  { id: 'other', projectId: 'p', status: 'storyboarded', revision: 2 },
]) {
  const from = homeSource.indexOf('  const handleStartEpisodeEdit = async');
  const to = homeSource.indexOf('  const retrySubjects =', from);
  const body = homeSource.slice(from, to) + '; return handleStartEpisodeEdit;';
  const events = [];
  const confirmed = { episodes: [], projectId: null };
  const owner = { current: { id: 'p' } }, version = { current: 1 }, pending = { current: new Set() };
  let finish;
  const response = new Promise(resolve => { finish = resolve; });
  const args = { activeProject: { id: 'p' }, getAuthSessionGeneration: () => 1, projectDetailVersion: version,
    projectDetailOwner: owner, episodeEditPending: pending, scriptEpisodes,
    apiStartEpisodeEditing: async (...args) => { events.push(args); return response; },
    setScriptEpisodes: update => { events.push(update(scriptEpisodes)); },
    prepareOnlineEditing: async () => { events.push('draft'); return { draft: null, skipped: 0 }; },
    window: { history: { pushState: (...args) => events.push(args[2]) } }, URLSearchParams,
    setConfirmedEditingEpisodes: update => { confirmed.episodes = update(confirmed.episodes); },
    setEpisodesReadProjectId: id => { confirmed.projectId = id; },
    setEditEntry: () => events.push('entry'), setActiveStep: () => events.push('navigate'), showToast: () => {},
  };
  const enter = new Function(...Object.keys(args), body)(...Object.values(args));
  return { enter, finish, events, owner, pending, confirmed };
}
test('进入剪辑等待保存，同集重复点击只提交一次，只回写该集', async () => {
  const h = enterHarness();
  const running = h.enter('e');
  await h.enter('e');
  assert.deepEqual(h.events, [['p', 'e', 7]]);
  h.finish({ id: 'e', projectId: 'p', status: 'editing', revision: 8 });
  await running;
  assert.deepEqual(h.events[1].map(e => e.status), ['editing', 'storyboarded']);
  assert.equal(h.events[2], 'draft');
  assert.equal(h.events.at(-1), 'navigate');
  assert.equal(h.pending.current.size, 0);
  assert.deepEqual(h.confirmed.episodes, [{ id: 'e', projectId: 'p', status: 'editing', revision: 8 }]);
  assert.equal(h.confirmed.projectId, 'p');
});
test('保存期间切换项目，旧响应不回写、不创建草稿、不导航', async () => {
  const h = enterHarness();
  const running = h.enter('e');
  h.owner.current = { id: 'another' };
  h.finish({ id: 'e', projectId: 'p', status: 'editing', revision: 8 });
  await running;
  assert.deepEqual(h.events, [['p', 'e', 7]]);
  assert.equal(h.pending.current.size, 0);
  assert.deepEqual(h.confirmed, { episodes: [], projectId: null });
});

test('首页找不到对应项目的有效分集修订时无请求、无导航', async () => {
  for (const scriptEpisodes of [[], [{ id: 'e', projectId: 'p' }], [{ id: 'e', projectId: 'other', revision: 7 }]]) {
    const h = enterHarness(scriptEpisodes);
    await assert.rejects(h.enter('e'), /缺少当前分集的修订/);
    assert.deepEqual(h.events, []);
    assert.equal(h.pending.current.size, 0);
  }
});

// 执行首页实际选择表达式，覆盖导航与草稿页共享的数据边界。
function restoredEditingState({ projectId = 'p', readProjectId = 'p', loading = false, error = '' } = {}) {
  const episodes = [{ id: 'a', status: 'editing' }, { id: 'b', status: 'storyboarded' }, { id: 'c', status: 'scripted' }];
  const from = homeSource.indexOf('  const editingEpisodes =');
  const to = homeSource.indexOf('  const displayEpisodeStatuses', from);
  assert.ok(from >= 0 && to > from);
  const evaluate = new Function('episodesReadProjectId', 'activeProject', 'confirmedEditingEpisodes', 'unlockedSteps', 'projectRead', 'resolveEpisodeSteps',
    homeSource.slice(from, to) + '; return { editingEpisodes, effectiveUnlockedSteps };');
  return evaluate(readProjectId, { id: projectId }, episodes, new Set(), { loading, error }, resolveEpisodeSteps);
}
test('无痕无本地解锁记录：分集成功后其他资源失败或仍在加载也能进入第一集', () => {
  for (const state of [{}, { error: '主体读取失败' }, { error: '剧本读取失败' }, { error: '概览读取失败' }, { error: '分镜读取失败' }, { loading: true }]) {
    const result = restoredEditingState(state);
    assert.equal(result.effectiveUnlockedSteps.has('edit'), true);
    assert.deepEqual(result.editingEpisodes.filter(isEpisodeEditingUnlocked).map(e => e.id), ['a']);
  }
  const editPage = homeSource.slice(homeSource.indexOf('<EditPage'));
  assert.match(editPage.slice(0, editPage.indexOf('/>')), /episodes=\{editingEpisodes\}/);
});
test('当前分集未确认、读取失败或切换项目，不复用其他项目解锁状态', () => {
  for (const state of [{ readProjectId: null }, { readProjectId: null, error: '分集读取失败' }, { projectId: 'other' }]) {
    const result = restoredEditingState(state);
    assert.equal(result.effectiveUnlockedSteps.has('edit'), false);
    assert.deepEqual(result.editingEpisodes, []);
  }
});
