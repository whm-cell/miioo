import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test, { after } from 'node:test';
import { createTestViteServer } from './lib/create-test-vite-server.mjs';
import { offlineSession } from './lib/mio-offline-session.mjs';
import { readCookieResponseError } from '../src/api/error.js';

const server = await createTestViteServer({ server: { middlewareMode: true, hmr: false, ws: false, watch: null },
  optimizeDeps: { noDiscovery: true, include: [] }, appType: 'custom' });
after(() => server.close());
const { planSubjectBatches, readSkippedBatchSubjects } = await server.ssrLoadModule('/src/api/SubjectBatchGeneration.js');
const { assertSubjectImageParams } = await server.ssrLoadModule('/src/api/SubjectGeneration.js');
const { apiBatchGenerateStream } = await server.ssrLoadModule('/src/api/subject.js');
const { setAuthSession } = await server.ssrLoadModule('/src/api/request.js');
const page = readFileSync(new URL('../src/pages/SubjectPage.jsx', import.meta.url), 'utf8');
// Preserve callback-level regressions (including duplicate/missing notifications).
// The browser suite separately exercises the actual transport, storage and UI.
const coordination = page.slice(page.indexOf('  function readGenerationRecords'), page.indexOf('  async function watchSingle'))
  + page.slice(page.indexOf('  async function watchBatch'), page.indexOf('  // 日志、待办'));
function scope() {
  return { current: { session: 1, active: new Set(), polling: new Set(), tracking: new Map(), uncleared: new Map(), controller: new AbortController() } };
}
const common = {
  finishSubjectWrite() {}, subjectWriteIds: () => [], recoverSubjectBatchSubmission: () => null,
  pendingGenerations: Object.assign(new Map(), { assertReadable() {} }), getAuthSessionUserId: () => 'a',
  readSkippedBatchSubjects, projectId: 'p', ownerId: 'a', getAuthSessionGeneration: () => 1,
  belongsToSubjectOwner: (record, project, owner) => record.projectId === project && record.ownerId === owner,
  isSubjectTaskTerminal: response => response.done,
  getPendingGenTabSetter: (_tab, setters) => setters.setChars,
  normalizeImageUrl: url => url,
  apiUpdateSubject: async (_p, _id, data) => ({ primaryCandidateId: data.candidate_id }),
  sleep: async () => {}, PENDING_GEN_STALE_MS: 900000, console: { error() {} },
};
const task = (id, extra = {}) => ({ type: 'batch-subject', taskId: id, projectId: 'p', ownerId: 'a', tab: 'char', subjectIds: [id], primaryVersions: { [id]: 0 }, ...extra });
async function recover(tasks, query, { cancel = false, manual = false } = {}) {
  const state = { removed: [], images: [], toasts: [], loading: { single: true }, tabs: {}, subjects: tasks.flatMap(t => (t.subjectIds || []).map(id => ({ id }))) };
  const calls = {};
  const batchScopeRef = scope();
  batchScopeRef.current.active.add({ subjectId: 'single' });
  const setter = update => { state.subjects = update(state.subjects); };
  const bindings = {
    ...common, batchScopeRef, getPendingTasks: () => tasks,
    setBatchLoadingSubjects: loading => { state.loading = loading; },
    setChars: setter, setScenes: setter, setProps: setter,
    readSubjectGenerationTask: async (_project, id) => {
      calls[id] = (calls[id] || 0) + 1;
      await Promise.resolve();
      if (cancel) batchScopeRef.current = null;
      const response = query(id, calls[id]);
      return { ...response, results: response.results.map(item => ({ ...item, id: 'candidate-' + item.subject_id, image_url: item.url })) };
    },
    getSubjectTaskResults: response => response.results,
    extractSubjectImageResult: response => ({ rawUrl: response.image_url }),
    getSubjectGenerationErrorMessage: response => response.error || '',
    canApplyAutomaticPrimary: () => !manual,
    appendBatchGeneratedImage: (...args) => state.images.push(args),
    removePendingTask: (_project, id) => state.removed.push(id),
    showGlobalToast: (...args) => state.toasts.push(args),
    saveAutomaticPrimary: async (_p,_s,_v,save) => { if (!manual) return save(); },
  };
  const run = new Function(...Object.keys(bindings), coordination +
    ';return Promise.all([...readGenerationRecords().tasks.values()].map(restoreGeneration));');
  await run(...Object.values(bindings));
  return { ...state, calls };
}
const done = id => ({ done: true, results: [{ subject_id: id, url: '/image' }] });
test('恢复所有归属匹配任务，不恢复其他账号及无归属旧记录', async () => {
  const result = await recover([task('a'), task('b'), task('other', { ownerId: 'b' }), task('old', { ownerId: undefined })], done);
  assert.deepEqual(Object.keys(result.calls).sort(), ['a', 'b']);
  assert.deepEqual(result.removed.sort(), ['a', 'b']);
  assert.equal(result.loading.single, true);
  assert.equal(result.loading.a, undefined);
  assert.equal(result.tabs.char, undefined);
});
test('连续三次失败暂停且保留任务记录，不永久加载', async () => {
  const result = await recover([task('a')], () => { throw new Error('断网'); });
  assert.equal(result.calls.a, 3);
  assert.deepEqual(result.removed, []);
  assert.equal(result.toasts.length, 1);
  assert.equal(result.loading.a, undefined);
});
test('短暂查询失败后恢复，重复结果只入缓存一次', async () => {
  const result = await recover([task('a')], (id, n) => {
    if (n === 1) throw new Error('断网');
    return { ...done(id), done: n >= 3 };
  });
  assert.equal(result.calls.a, 3);
  assert.equal(result.images.length, 1);
  assert.deepEqual(result.removed, ['a']);
});
test('请求期间离页，迟到结果不回写、不删记录', async () => {
  const result = await recover([task('a')], done, { cancel: true });
  assert.deepEqual(result.images, []);
  assert.deepEqual(result.removed, []);
});
test('手动定稿版本变化或旧任务缺少版本，只加候选图不改封面', async () => {
  for (const [record, manual] of [[task('a'), true], [task('a', { primaryVersions: undefined }), false]]) {
    const result = await recover([record], done, { manual });
    assert.equal(result.subjects[0].imageUrl, undefined);
    assert.equal(result.images.length, 1);
  }
});
test('任务结果包含其他主体时不写回', async () => {
  const result = await recover([task('a')], () => done('unknown'));
  assert.deepEqual(result.images, []);
  assert.deepEqual(result.removed, []);
  assert.equal(result.calls.a, 5);
  assert.equal(result.toasts.length, 1);
});

test('终态先到、结果后到时补查原任务，完整后才删除记录', async () => {
  const result = await recover([task('a')], (id, n) => n < 3 ? { done: true, results: [] } : done(id));
  assert.equal(result.calls.a, 3);
  assert.deepEqual(result.removed, ['a']);
});
test('只等待预计生成主体，已有定稿图的跳过项不算缺失', async () => {
  const result = await recover([task('a', { subjectIds: ['a', 'b'], expectedSubjectIds: ['a'] })], done);
  assert.deepEqual(result.removed, ['a']);
  assert.equal(result.calls.a, 1);
});

const submitSection = page.slice(page.indexOf('  const handleBatchGenerate = async '));
const submit = submitSection.slice(submitSection.indexOf('{') + 1, submitSection.indexOf('\n  const [confirmStoryboardOpen')).replace(/};\s*$/, '');
async function generate({ switchScope = false, manual = false, missing = false, storageFailure = false, query,
  subjects = [{ id: 'a' }], params = {}, stream } = {}) {
  const state = { subjects, images: [], removed: [], pending: [], toasts: [], loading: {}, tabs: {}, refreshes: 0 };
  const batchScopeRef = scope();
  const setter = update => { state.subjects = update(state.subjects); };
  const bindings = {
    ...common, saved: undefined,
    saveAutomaticPrimary: async (_p,_s,_v,save) => { if (!manual) return save(); },
    assertSubjectImageParams, planSubjectBatches, params, getToken: () => true,
    showBatchToast: (...args) => state.toasts.push(args), activeTab: 'char', chars: state.subjects, scenes: [], props: [],
    batchScopeRef,
    getPendingTasks: () => [], showGlobalToast: (...args) => state.toasts.push(args),
    setBatchGenOpen() {}, getPrimaryVersion: () => 0, canApplyAutomaticPrimary: () => !manual,
    setChars: setter, setScenes: setter, setProps: setter,
    setBatchLoadingSubjects: update => { state.loading = typeof update === 'function' ? update(state.loading) : update; },
    hasExternalChars: true, hasExternalScenes: true, hasExternalProps: true,
    onRefreshSubjects: async () => { state.refreshes++; },
    apiBatchGenerateStream: async (_project, _params, callbacks) => {
      const accept = callbacks.onSubjectImage;
      callbacks.onSubjectImage = (id, url, result) => accept(id, url, { id: 'image-' + id, image_url: url, ...result });
      if (stream) return stream(callbacks, _params);
      callbacks.onTaskCreated('task');
      if (switchScope) batchScopeRef.current = {};
      if (!missing) await callbacks.onSubjectImage('a', '/image', {});
      if (!missing) await callbacks.onSubjectImage('a', '/image', {});
      await callbacks.onSubjectImage('foreign', '/foreign', {});
      callbacks.onComplete();
    },
    addPendingTask: (_project, record) => { if (storageFailure) throw Object.assign(new Error('任务记录保存失败'), { code: 'TASK_STORAGE' }); state.pending.push(record); },
    removePendingTask: (_project, id) => state.removed.push(id),
    appendBatchGeneratedImage: (...args) => state.images.push(args),
    readSubjectGenerationTask: async (_project, id) => { state.queries = (state.queries || 0) + 1; return query?.(id, state.queries) || { results: [] }; },
    getSubjectTaskResults: response => response.results.map(item => ({ ...item, image_url: item.url, id: item.subject_id })),
    extractSubjectImageResult: response => ({ rawUrl: response.url }),
    getSubjectGenerationErrorMessage: response => response.error || '',
  };
  await new Function(...Object.keys(bindings), `${coordination} return (async () => {${submit}})();`)(...Object.values(bindings));
  return state;
}
test('只拦同账号项目有效未结束编号的交集，无归属、历史终态和单独 loading 不误拦', () => {
  const bindings = { ...common, batchScopeRef: scope(), batchLoadingSubjects: { past: true },
    getPendingTasks: () => [task('past', { done: true }), task('other', { ownerId: 'b' }),
      task('unowned', { ownerId: undefined }), task('other-project', { projectId: 'q' }), task('active')],
  };
  const check = new Function(...Object.keys(bindings), coordination + ';return checkSubjects;')(...Object.values(bindings));
  check(['past', 'other', 'unowned', 'other-project']);
  assert.throws(() => check(['past', 'active']), /查询原任务/);
  const claim = { subjectId: 'sub' };
  bindings.batchScopeRef.current.active.add(claim);
  assert.throws(() => check(['sub']), /进行中/);
  check(['sub'], claim);
});
test('当前页面仍在提交时静默忽略重复点击', async () => {
  const batchScopeRef = scope();
  batchScopeRef.current.active.add({ subjectIds: ['s'] });
  const bindings = { ...common, getToken: () => true, saved: null, batchScopeRef,
    activeTab: 'char', chars: [{ id: 's' }], params: {}, planSubjectBatches,
    showGlobalToast: assert.fail, showBatchToast: assert.fail, setBatchGenOpen: assert.fail };
  await new Function(...Object.keys(bindings), `${coordination} return (async () => {${submit}})();`)(...Object.values(bindings));
});
test('即时终态缺结果时只补查原任务，回填成功才清记录', async () => {
  const result = await generate({ missing: true, query: () => done('a') });
  assert.equal(result.queries, 1);
  assert.equal(result.pending.length, 1);
  assert.equal(result.images.length, 1);
  assert.deepEqual(result.removed, ['task']);
});
test('补查五次仍不完整时保留原任务且不提示完成', async () => {
  const result = await generate({ missing: true });
  assert.equal(result.queries, 5);
  assert.deepEqual(result.removed, []);
  assert.match(result.toasts[0][0], /仍在同步/);
  assert.doesNotMatch(result.toasts[0][0], /请勿重复|勿直接重新生成/);
});
test('即时结果去重并校验主体范围，新任务保存归属和定稿版本', async () => {
  const result = await generate();
  assert.equal(result.images.length, 1);
  assert.equal(result.subjects[0].imageUrl, '/image');
  assert.equal(result.pending[0].ownerId, 'a');
  assert.deepEqual(result.pending[0].primaryVersions, { a: 0 });
  assert.deepEqual(result.loading, {});
  assert.deepEqual(result.removed, ['task']);
});
test('任务恢复记录保存失败不阻止当前批量生成且不提示门禁', async () => {
  const result = await generate({ storageFailure: true });
  assert.equal(result.images.length, 1);
  assert.equal(result.subjects[0].imageUrl, '/image');
  assert.deepEqual(result.pending, []);
  assert.deepEqual(result.toasts, [['任务记录保存失败', 'error'], ['批量生成全部完成', 'success']]);
});
test('即时任务切换归属后不回填、不清记录、不提示完成', async () => {
  const result = await generate({ switchScope: true });
  assert.deepEqual(result.images, []);
  assert.deepEqual(result.removed, []);
  assert.deepEqual(result.toasts, []);
});
test('即时任务期间手动定稿后保留封面，仍接收候选图', async () => {
  const result = await generate({ manual: true });
  assert.equal(result.subjects[0].imageUrl, undefined);
  assert.equal(result.images.length, 1);
});

test('自动定稿按服务端回执标记，同一候选重签不重复，迟到批量不能覆盖手动定稿', () => {
  const appendSource = page.slice(page.indexOf('function appendBatchGeneratedImage('), page.indexOf('const SingleGeneration ='));
  const mergeSource = page.slice(page.indexOf('          const without = prev.filter(img => img.id !== BATCH_PLACEHOLDER);'), page.indexOf('        });\n      } else {\n        // 无缓存'));
  const cache = new Map();
  const append = new Function('batchGeneratedImagesCache', 'mapSubjectImageResponse', appendSource + ';return appendBatchGeneratedImage;')(
    cache, candidate => ({ ...candidate, settled: candidate.is_primary })
  );
  const merge = new Function('prev', 'newImgs', 'getPrimaryVersion', 'BATCH_PLACEHOLDER', 'projectId', 'char', mergeSource);
  const image = { id: 'c', is_primary: false };
  append('s', '/first', image, { primaryCandidateId: 'c' }, 0);
  const incoming = cache.get('s');
  const before = [{ id: 'b', settled: true }, { id: 'c', url: '/resigned', settled: false }];
  const fresh = merge(before, incoming, () => 0, 'wait', 'p', { id: 's' });
  assert.deepEqual(fresh.map(item => [item.id, item.settled]), [['b', false], ['c', true]]);
  assert.deepEqual(merge(before, incoming, () => 1, 'wait', 'p', { id: 's' }), before);
  const missed = merge([{ id: 'wait' }], incoming, () => 0, 'wait', 'p', { id: 's' });
  assert.equal(missed[0].settled, true);
  append('t', '/second', image, null, 0);
  assert.deepEqual(merge(before, cache.get('t'), () => 0, 'wait', 'p', { id: 't' }), before);
});

test('刷新恢复批量结果时保留有效候选，逐项显示说明且不暴露内部主体编号', async () => {
  const subjectIds = ['first-id', 'second-id', 'third-id'];
  const result = await recover([task('batch', { subjectIds })], () => ({
    state: 'failed', done: true, error: '任务级原因', results: [
      { subject_id: subjectIds[0], url: '/image' },
      { subject_id: subjectIds[1], error: '上传图片过大' },
      { subject_id: subjectIds[2], error: '缺少必要的提示词' },
    ],
  }));
  assert.equal(result.images.length, 1);
  assert.deepEqual(result.removed, ['batch']);
  assert.deepEqual(result.toasts, [['主体 2：上传图片过大；主体 3：缺少必要的提示词', 'error', { compact: true }]]);
});

test('实时批量部分成功、部分失败、部分待确认时，保留原任务和具体原因，长文案在原提示位截断', async () => {
  const subjects = [{ id: 'a' }, { id: 'b', name: '角色乙' }, { id: 'c', name: '角色丙' }];
  const reason = '参考素材过大，请压缩后重试。'.repeat(24);
  const state = await generate({ subjects, stream: async callbacks => {
    callbacks.onTaskCreated('task');
    await callbacks.onSubjectImage('a', '/image', {});
    callbacks.onSubjectError('b', reason);
    throw Object.assign(new Error('批量生成结果尚未确认，已保留原任务，请稍后查询'), { code: 'TASK_UNKNOWN' });
  } });
  assert.deepEqual(state.removed, []);
  assert.equal(state.pending[0].taskId, 'task');
  assert.equal(state.subjects[0].imageUrl, '/image');
  assert.equal(state.images.length, 1);
  assert.equal(state.refreshes, 0);
  assert.deepEqual(state.loading, {});
  const [message, type, options] = state.toasts.at(-1);
  assert.equal(type, 'warning');
  assert.equal(options.compact, true);
  assert.match(message, /尚未确认.*保留原任务/);
  assert.ok(message.includes('「角色乙」生成失败：' + reason));
  assert.doesNotMatch(message, /角色丙|TASK_UNKNOWN/);
});

test('恢复中保留已获图片和失败项，待确认主体不冒充失败，不删除记录', async () => {
  const state = await recover([task('batch', { subjectIds: ['a', 'b', 'c'] })], () => ({
    state: 'unknown', error: '旧任务说明', results: [
      { subject_id: 'a', url: '/image' }, { subject_id: 'b', error: '请修改提示词' },
    ],
  }));
  assert.deepEqual(state.removed, []);
  assert.equal(state.calls.batch, 1);
  assert.equal(state.images.length, 1);
  const [message, type, options] = state.toasts.at(-1);
  assert.equal(type, 'warning');
  assert.equal(options.compact, true);
  assert.match(message, /尚未确认.*保留原任务.*主体 2：请修改提示词/);
  assert.doesNotMatch(message, /旧任务说明|主体 3/);
});

test('批量 503 展示明确的公开原因或中文码表及已确认失败，不误报断网', async () => {
  for (const [message, expected] of [['请检查服务商账户额度', '请检查服务商账户额度'], ['IMAGE_AUTH', '图片服务认证失败']]) {
    const error = await readCookieResponseError(Response.json({ error: { code: 'IMAGE_AUTH', message } }, { status: 503 }));
    const state = await generate({ stream: async callbacks => {
      callbacks.onTaskCreated('task');
      callbacks.onSubjectError('a', '请更换输入图片');
      throw error;
    } });
    assert.deepEqual(state.removed, []);
    assert.equal(state.pending[0].taskId, 'task');
    const [summary] = state.toasts.at(-1);
    assert.ok(summary.includes(expected));
    assert.match(summary, /请更换输入图片/);
    assert.doesNotMatch(summary, /网络连接失败|IMAGE_AUTH/);
  }
});

test('过滤定稿后按 54/54/1 串行，逐批独立任务记录，部分失败继续并按全局位置汇总', async () => {
  const subjects = Array.from({ length: 109 }, (_, i) => ({ id: 's' + i }));
  subjects.splice(10, 0, { id: 'd1', primary_image_url: '/a' }, { id: 'd2', imageUrl: '/b' },
    { id: 'd3', primaryCandidateId: 'primary' });
  const sent = [];
  let active = false;
  const result = await generate({ subjects, params: { only_undrafted: true }, stream: async (cb, input) => {
    assert.equal(active, false);
    active = true;
    sent.push(input.subject_ids);
    cb.onTaskCreated('batch' + sent.length);
    await cb.onSubjectImage('s108', '/wrong-batch', {});
    for (const id of input.subject_ids) {
      if (id === 's54') cb.onSubjectError(id, '图片格式无效');
      else await cb.onSubjectImage(id, '/' + id, {});
    }
    active = false;
    if (sent.length === 2) throw Object.assign(Error('图片格式无效'), { code: 'BATCH_FAILED' });
    cb.onComplete();
  } });
  assert.deepEqual(sent.map(ids => ids.length), [54, 54, 1]);
  assert.deepEqual(sent.flat(), Array.from({ length: 109 }, (_, i) => 's' + i));
  assert.deepEqual(result.pending.map(t => t.subjectIds), sent);
  assert.deepEqual(result.pending.map(t => Object.keys(t.primaryVersions)), sent);
  assert.deepEqual(result.removed, ['batch1', 'batch2', 'batch3']);
  assert.equal(result.images.length, 108);
  assert.match(result.toasts[0][0], /54\/109/);
  assert.match(result.toasts.at(-1)[0], /成功 108，失败 1.*主体 55.*图片格式无效/);
  assert.deepEqual(result.loading, {});
  assert.deepEqual(result.tabs, {});
});

test('全部已定稿零提交，关闭过滤时仍提交完整选择', async () => {
  const subjects = Array.from({ length: 55 }, (_, i) => ({ id: 's' + i, imageUrl: '/done' }));
  const result = await generate({ subjects, params: { only_undrafted: true }, stream: assert.fail });
  assert.deepEqual(result.pending, []);
  assert.match(result.toasts[0][0], /无需生成/);
  assert.deepEqual(planSubjectBatches(subjects, false).map(ids => ids.length), [54, 1]);
});

test('首批受理前失败时全部计入未提交', async () => {
  const subjects = Array.from({ length: 110 }, (_, i) => ({ id: 's' + i }));
  const result = await generate({ subjects, stream: async () => {
    throw Object.assign(Error('项目版本冲突'), { status: 409 });
  } });
  assert.deepEqual(result.pending, []);
  assert.match(result.toasts.at(-1)[0], /成功 0，失败 0，后续未提交 110.*项目版本冲突/);
});

for (const accepted of [true, false]) {
  test(`第二批受理前失败，首批${accepted ? '重复通知受理' : '无编号但正常完成'}时均剩 56 个未提交`, async () => {
    const subjects = Array.from({ length: 110 }, (_, i) => ({ id: 's' + i }));
    const attempts = [];
    const result = await generate({ subjects, stream: async (cb, input) => {
      attempts.push(input.subject_ids[0]);
      if (attempts.length === 2) throw Object.assign(Error('请求过于频繁'), { status: 429 });
      if (accepted) {
        cb.onTaskCreated('batch1');
        cb.onTaskCreated('batch1');
      }
      for (const id of input.subject_ids) await cb.onSubjectImage(id, '/' + id, {});
      cb.onComplete();
    } });
    assert.deepEqual(attempts, ['s0', 's54']);
    assert.match(result.toasts.at(-1)[0], /成功 54，失败 0，后续未提交 56.*请求过于频繁/);
    assert.deepEqual(result.pending.map(t => t.taskId), accepted ? ['batch1'] : []);
    assert.deepEqual(result.removed, accepted ? ['batch1'] : []);
    assert.deepEqual(result.loading, {});
  });
}

test('第二批待确认时不提交第三批，恢复只查未结算的任务并保留之前的汇总', async () => {
  const subjects = Array.from({ length: 110 }, (_, i) => ({ id: 's' + i }));
  const result = await generate({ subjects, stream: async (cb, input) => {
    const first = input.subject_ids[0];
    cb.onTaskCreated(first);
    if (first === 's54') throw Object.assign(Error('尚未确认'), { code: 'TASK_UNKNOWN' });
    for (const id of input.subject_ids) await cb.onSubjectImage(id, '/' + id, {});
    cb.onComplete();
  } });
  assert.deepEqual(result.pending.map(t => t.taskId), ['s0', 's54']);
  assert.deepEqual(result.removed, ['s0']);
  assert.match(result.toasts.at(-1)[0], /成功 54，失败 0，后续未提交 2.*尚未确认/);
  const pending = result.pending[1];
  const recovered = await recover([{ ...pending, projectId: 'p' }], () => ({
    done: true, state: 'failed', results: pending.subjectIds.map((subject_id, i) =>
      i ? { subject_id, url: '/image' } : { subject_id, error: '请检查提示词' }),
  }));
  assert.deepEqual(recovered.calls, { s54: 1 });
  assert.deepEqual(recovered.removed, ['s54']);
  assert.equal(recovered.images.length, 53);
  assert.match(recovered.toasts[0][0], /成功 107，失败 1，后续未提交 2.*主体 55：请检查提示词/);
});

test('恢复时只跳过已确认被后端过滤的定稿项，原任务有输出时继续等待候选', async t => {
  offlineSession(t, setAuthSession, async () => Response.json({ items: [{ id: 'drafted', primaryCandidateId: 'primary' }] }));
  const record = task('t', { subjectIds: ['a', 'drafted'], onlyUndrafted: true });
  const skipped = await recover([record], () => ({ ...done('a'), state: 'succeeded', output: [{ subjectId: 'a' }] }));
  assert.deepEqual(skipped.removed, ['t']);
  const missing = await recover([record], () => ({ ...done('a'), state: 'succeeded', output: [{ subjectId: 'drafted' }] }));
  assert.deepEqual(missing.removed, []);
});

test('页面经 v1 适配为每批独立受理，重读版本，轮询原任务并合并已结算的失败', async t => {
  const sent = [], queried = [];
  const project = '/api/v1/drama-projects/p';
  offlineSession(t, setAuthSession, async (url, options) => {
    if (url.endsWith('/models?category=image')) {
      return Response.json({ items: [{ modelRef: 'm', image: { enabled: true, runnable: true,
        parameters: { allowedSizes: null, allowedAspectRatios: [] } } }] });
    }
    if (url === project) return Response.json({ id: 'p', revision: 7 + sent.length });
    if (url === project + '/subject-generations') {
      sent.push(JSON.parse(options.body));
      return Response.json({ id: 'job' + sent.length, state: 'pending', projectId: 'p' });
    }
    const taskId = 'job' + sent.length;
    if (url === project + '/tasks/' + taskId) {
      queried.push(taskId);
      const output = sent.at(-1).subjectIds.map(subjectId => subjectId === 's1'
        ? { subjectId, status: 'failed', errorMessage: '参考图不可用' }
        : { subjectId, status: 'succeeded', candidateIds: [subjectId] });
      return Response.json({ id: taskId, projectId: 'p', state: sent.length === 1 ? 'failed' : 'succeeded', output });
    }
    if (url.endsWith('/candidates')) {
      const id = url.split('/').at(-2);
      return Response.json({ revision: 1, items: [{ id, assetId: id, taskId }] });
    }
    if (url === '/api/v1/assets/resolve') {
      const [assetId] = JSON.parse(options.body).assetIds;
      return Response.json({ assets: [{ assetId, available: true, originalUrl: '/' + assetId }] });
    }
    assert.fail(url);
  });
  const subjects = Array.from({ length: 56 }, (_, i) => ({ id: 's' + i }));
  subjects[0].primaryCandidateId = 'existing';
  const result = await generate({ subjects, params: { model: 'm', only_undrafted: true },
    stream: (callbacks, params) => apiBatchGenerateStream('p', params, callbacks) });
  assert.deepEqual(sent.map(request => request.subjectIds.length), [54, 1]);
  assert.deepEqual(sent.flatMap(request => request.subjectIds), subjects.slice(1).map(subject => subject.id));
  assert.deepEqual(sent.map(request => request.baseRevision), [7, 8]);
  assert.ok(sent.every(request => request.onlyWithoutPrimary && !('progress' in request)));
  assert.equal(new Set(sent.map(request => request.requestId)).size, 2);
  assert.deepEqual(queried, ['job1', 'job2']);
  assert.deepEqual(result.removed, queried);
  assert.equal(result.images.length, 54);
  assert.match(result.toasts.at(-1)[0], /成功 54，失败 1.*参考图不可用/);
});
