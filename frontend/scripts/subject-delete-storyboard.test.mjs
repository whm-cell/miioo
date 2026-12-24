import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { buildVideoPromptMentions } from '../src/utils/storyboardPromptBindingRepair.js';
import { writeDramaPrompt } from '../src/utils/DramaSubjectMentions.js';
import { cached, invalidate, peekCache, setCache } from '../src/utils/cache.js';
import { K, MEDIUM } from '../src/utils/cacheKeys.js';

const scene = { id: 'remaining', name: '渡口', type: 'scene' };
const subjects = [
  scene,
  { id: 'rain', name: '小雨', type: 'char' },
  { id: 'bell', name: '青铜铃', type: 'prop' },
];

test('删除同名主体后，普通描述、一致性字段和简称都保持纯文本', () => {
  const prompt = '小雨在渡口摇响青铜铃。\n场景一致性：渡口，清晨\n角色一致性: 小雨\n道具一致性：铜铃';
  assert.deepEqual(buildVideoPromptMentions(prompt, subjects), []);
  assert.equal(writeDramaPrompt(prompt, subjects), prompt);
});

test('只绑定明确的 @ 名称，按首次提及去重，歧义名称不写入编号', () => {
  const prompt = '@小雨走到渡口，@小雨回望@渡口。\n道具一致性：青铜铃';
  const mentions = buildVideoPromptMentions(prompt, subjects);
  assert.deepEqual(mentions.map(m => [m.subject_id, m.subject_type]), [
    ['rain', 'character'], ['remaining', 'scene'],
  ]);
  assert.equal(writeDramaPrompt(prompt, subjects),
    '@[rain]走到渡口，@[rain]回望@[remaining]。\n道具一致性：青铜铃');
  const sameName = [...subjects, { ...scene, id: 'another' }];
  assert.deepEqual(buildVideoPromptMentions('@渡口', sameName), []);
  assert.equal(writeDramaPrompt('@渡口', sameName), '@渡口');
});

const page = readFileSync(new URL('../src/pages/SubjectPage.jsx', import.meta.url), 'utf8');
const start = page.indexOf('  const handleDeleteSubject = async ');
const end = page.indexOf('\n  const handleRemoveSubjectVoice', start);
assert.ok(start > 0 && end > start);

function deletion(t) {
  const values = new Map();
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    get length() { return values.size; },
    key: i => [...values.keys()][i],
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: key => values.delete(key),
  } });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
    else delete globalThis.localStorage;
  });

  const projectId = 'p1';
  const keys = [K.storyboards(projectId), K.storyboards(projectId, 'ep1'),
    K.storyboards(projectId, 'ep2'), K.storyboards('p10', 'ep1')];
  for (const key of keys) setCache(key, key, { medium: MEDIUM.CONTENT });
  const snapshot = () => keys.map(key => peekCache(key, MEDIUM.CONTENT));
  const request = Promise.withResolvers();
  const calls = [], events = [], errors = [];
  let scenes = [{ ...scene, id: 'deleted' }, scene];
  const noop = () => {};
  const deps = {
    projectId, K, MEDIUM, invalidate, chars: [], scenes, props: [],
    apiDeleteSubject: (...args) => { calls.push(args); return request.promise; },
    window: { dispatchEvent: event => events.push({ event, cache: snapshot() }) },
    setScenes: update => { scenes = update(scenes); },
    setChars: noop, setProps: noop, setSelectedChar: noop, setSelectedScene: noop, setSelectedProp: noop,
    console: { error: (_, error) => errors.push(error) },
  };
  const remove = new Function(...Object.keys(deps),
    page.slice(start, end) + ';return handleDeleteSubject;')(...Object.values(deps));
  const done = remove('deleted');
  assert.deepEqual(calls, [[projectId, 'deleted']]);
  assert.deepEqual(snapshot(), keys);
  assert.deepEqual(events, []);
  return { request, done, snapshot, keys, events, errors, scenes: () => scenes };
}

test('删除成功后通知订阅者前清空本项目全量和各集缓存，迟到的旧请求不能回填', async t => {
  const h = deletion(t);
  const stale = Promise.withResolvers();
  const key = K.storyboards('p1', 'ep3');
  const reading = cached(key, () => stale.promise, { medium: MEDIUM.CONTENT });
  h.request.resolve({ id: 'deleted', deleted: true });
  await h.done;
  stale.resolve('旧镜头');
  await reading;
  assert.deepEqual(h.errors, []);
  assert.equal(peekCache(key, MEDIUM.CONTENT), undefined);
  const after = [undefined, undefined, undefined, h.keys[3]];
  assert.deepEqual(h.snapshot(), after);
  assert.deepEqual(h.events.map(({ event }) => event.type), ['subject:deleted', 'project-assets:deleted']);
  for (const { event, cache } of h.events) {
    assert.deepEqual(cache, after);
    assert.deepEqual(event.detail, { projectId: 'p1', subjectId: 'deleted', subjectType: 'scene', assetIds: [] });
  }
  assert.deepEqual(h.scenes(), [scene]);
});

test('删除失败时保留主体和所有分镜缓存，不发布删除事件', async t => {
  const h = deletion(t);
  const conflict = new Error('REVISION_CONFLICT');
  h.request.reject(conflict);
  await h.done;
  assert.deepEqual(h.errors, [conflict]);
  assert.deepEqual(h.snapshot(), h.keys);
  assert.deepEqual(h.events, []);
  assert.deepEqual(h.scenes().map(item => item.id), ['deleted', 'remaining']);
});

test('删除响应晚于切页时，只有本项目主体删除会更换已挂载分镜页的 React key', () => {
  const home = readFileSync(new URL('../src/pages/Home.jsx', import.meta.url), 'utf8');
  const begin = home.indexOf('const handleProjectAssetsDeleted = ');
  const update = home.indexOf('setStoryboardReload(', begin);
  assert.ok(begin > 0 && update > begin);
  const activeProject = { id: 'p1' };
  let reload = 0;
  const onDelete = new Function('activeProject', 'setStoryboardReload',
    home.slice(begin, home.indexOf(';', update) + 1) + '}; return handleProjectAssetsDeleted;'
  )(activeProject, fn => { reload = fn(reload); });
  const [ , expression ] = home.match(/<StoryboardPage\s+key=\{(`[^`]+`)\}/);
  const key = new Function('activeProject', 'storyboardReload', 'return ' + expression);
  const before = key(activeProject, reload);
  onDelete({ detail: { projectId: 'p2', subjectId: 'deleted' } });
  onDelete({ detail: { projectId: 'p1', assetIds: ['image'] } });
  assert.equal(key(activeProject, reload), before);
  onDelete({ detail: { projectId: 'p1', subjectId: 'deleted' } });
  assert.notEqual(key(activeProject, reload), before);
});

test('删除后分镜 GET 先于首帧返回，初始化不能再把新镜头清空', async () => {
  const source = readFileSync(new URL('../src/pages/StoryboardPage.jsx', import.meta.url), 'utf8');
  const start = source.indexOf('    if (!projectId) return;', source.indexOf('// 页面加载时从后端获取剧本数据'));
  const stop = source.indexOf('  }, [projectId, episode, activeEpisodes', start);
  assert.ok(start > 0 && stop > start);
  const frames = [];
  const fresh = [{ id: 's', description: '渡口' }];
  let shots, loading;
  const noop = () => {};
  const deps = {
    projectId: 'p1', episode: { id: 'e' }, getEpisodeId: ep => ep.id, activeEpisodes: [],
    K, MEDIUM, peekCache: noop, normalizeStoryboardList: data => data, storyboardSubjects: [scene],
    STORYBOARD_PAGE_SIZE: 20, loadedEpisodeRef: { current: null }, requestAnimationFrame: fn => frames.push(fn),
    apiGetStoryboards: async () => fresh, subscribe: () => noop,
    isGenerating: false, homeIsGenerating: false,
    setShots: next => { shots = next; }, setIsLoadingEpisode: value => { loading = value; },
    setStoryboardLoadError: noop, setEpisodeGenerationError: noop, setHasLoadedEpisodeData: noop,
    setHasMoreShots: noop, setIsLoadingMoreShots: noop, setLoadedEpisodeDataKey: noop,
    loadShotCandidates: noop, hydrateCreationForms: noop,
  };
  const cleanup = new Function(...Object.keys(deps), source.slice(start, stop))(...Object.values(deps));
  await new Promise(resolve => setImmediate(resolve));
  frames.forEach(run => run());
  assert.deepEqual(shots, fresh);
  assert.equal(loading, false);
  cleanup();
});
