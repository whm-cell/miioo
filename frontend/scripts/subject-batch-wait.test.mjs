import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../src/api/subject.js', import.meta.url), 'utf8');
const body = source.slice(source.indexOf('export async function apiBatchGenerateStream'), source.indexOf('export async function apiUpdateSubjectCompat'));
const batch = readFileSync(new URL('../src/api/SubjectBatchGeneration.js', import.meta.url), 'utf8');

// v1 uses persistent task polling. Exercise the page entry and its actual observer together.
function setup({ tasks = [], signal } = {}) {
  const events = [];
  let queries = 0;
  let releases = 0;
  let posts = 0;
  const bindings = {
    runProjectWrite: async (_scope, _input, execute) => {
      try { return await execute({ requestId: 'request' }, () => {}); }
      finally { releases++; }
    },
    getAuthSessionGeneration: () => 1, assertAuthSessionGeneration() {},
    apiListModels: async () => [{ modelRef: 'm' }],
    requestJson: async (url, options) => {
      if (!options) return { id: 'project-1', revision: 1 };
      assert.equal(url, '/api/v1/drama-projects/project-1/subject-generations');
      assert.equal(options.method, 'POST');
      posts++;
      return { id: 'task-1', projectId: 'project-1', state: 'pending' };
    },
    readSubjectGenerationTask: async (project, id, options) => {
      assert.deepEqual([project, id, options], ['project-1', 'task-1', { batch: true }]);
      queries++;
      const next = tasks.shift() ?? { status: 'running' };
      if (next instanceof Error) throw next;
      if (next.httpError) throw Object.assign(new Error('查询失败 503'), { status: 503 });
      return next;
    },
    invalidateSubjects: () => events.push('invalidate'), setTimeout: resolve => resolve(),
  };
  const run = new Function(...Object.keys(bindings),
    (batch + body).replace(/^import .*;$/gm, '').replaceAll('export ', '') + ';return apiBatchGenerateStream;')(...Object.values(bindings));
  return {
    events, queries: () => queries, releases: () => releases, posts: () => posts,
    run: () => run('project-1', { subject_ids: ['s1'], model: 'm' }, {
      signal,
      onTaskCreated: id => events.push(['task', id]),
      onComplete: () => events.push('complete'),
      onSubjectImage: id => events.push(['image', id]),
      onSubjectError: id => events.push(['error', id]),
    }),
  };
}

test('连续三次查询失败暂停，不发送完成或缓存失效', async () => {
  const harness = setup({ tasks: [{ httpError: true }, new Error('断网'), { httpError: true }] });
  await assert.rejects(harness.run(), { status: 503, message: '查询失败 503' });
  assert.equal(harness.queries(), 3);
  assert.equal(harness.posts(), 1);
  assert.deepEqual(harness.events, [['task', 'task-1']]);
});

test('达到查询上限不冒充任务完成', async () => {
  const harness = setup();
  await assert.rejects(harness.run(), /超时/);
  assert.equal(harness.queries(), 200);
  assert.equal(harness.posts(), 1);
  assert.deepEqual(harness.events, [['task', 'task-1']]);
});

test('短暂失败后恢复，结果去重且普通说明不是错误', async () => {
  const result = { subject_id: 's1', image_url: '/image.png', message: '已生成' };
  const harness = setup({ tasks: [new Error('断网'), { status: 'running', results: [result] }, { status: 'completed', results: [result] }] });
  await harness.run();
  assert.deepEqual(harness.events, [['task', 'task-1'], ['image', 's1'], 'invalidate', 'complete']);
});

test('收到图片后连接中断，未确认终态不冒充成功', async () => {
  const harness = setup({ tasks: [{ status: 'running', results: [{ subject_id: 's1', image_url: '/image.png' }] },
    ...Array.from({ length: 3 }, () => Error('连接已中断'))] });
  await assert.rejects(harness.run(), /连接已中断/);
  assert.deepEqual(harness.events, [['task', 'task-1'], ['image', 's1']]);
  assert.equal(harness.releases(), 1);
  assert.equal(harness.posts(), 1);
});

test('任务查询错误向调用方传播，受理锁只释放一次', async () => {
  const harness = setup({ tasks: Array.from({ length: 3 }, () => new Error('断网')) });
  await assert.rejects(harness.run(), /断网/);
  assert.equal(harness.queries(), 3);
  assert.equal(harness.releases(), 1);
  assert.equal(harness.posts(), 1);
  assert.ok(!harness.events.includes('complete'));
});

test('明确终态且逐项齐全才完成', async () => {
  const incomplete = setup({ tasks: [{ status: 'completed', results: [] }] });
  await assert.rejects(incomplete.run(), /逐项结果不完整/);
  assert.deepEqual(incomplete.events, [['task', 'task-1']]);
  const harness = setup({ tasks: [{ status: 'completed', results: [{ subject_id: 's1', image_url: '/ok' }] }] });
  await harness.run();
  assert.deepEqual(harness.events, [['task', 'task-1'], ['image', 's1'], 'invalidate', 'complete']);
});

test('取消后不查询也不完成', async () => {
  const controller = new AbortController();
  controller.abort();
  const harness = setup({ signal: controller.signal });
  await assert.rejects(harness.run(), { name: 'AbortError' });
  assert.equal(harness.posts(), 0);
  assert.equal(harness.queries(), 0);
  assert.ok(!harness.events.includes('complete'));
});
