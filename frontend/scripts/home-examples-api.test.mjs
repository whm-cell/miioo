import assert from 'node:assert/strict';
import test, { before, beforeEach } from 'node:test';
import { setImmediate as flush } from 'node:timers/promises';
import { apiClaimHomeExample, apiGetHomeExamples } from '../src/api/homeExamples.js';
import { clearAuthSession, getAuthSessionUserId, setAuthSession } from '../src/api/request.js';
import { offlineSession } from './lib/mio-offline-session.mjs';

const root = '/api/v1/home-examples';
const canvas = `POST ${root}/canvas/claim`;
const drama = `POST ${root}/drama/claim`;
const jobId = 'ad20dde7-4579-48d9-803d-d2faefaed6a8';
const poll = `GET ${root}/claims/${jobId}`;
const pending = (id = jobId) => Response.json({ status: 'pending', slot: 'drama', jobId: id }, { status: 202 });
const job = (status, fields) => Response.json({ jobId, slot: 'drama', status, projectId: null, errorCode: null, ...fields });
const error = (status, code) => Response.json({ error: { code, message: code } }, { status });

// 保留同一浏览器的内存 Cookie 标记，每个用例使用独立身份。只替换 fetch 和计时器。
before(t => offlineSession(t, setAuthSession, assert.fail));
beforeEach(t => {
  setAuthSession({ userId: t.name, sessionId: t.name });
  t.mock.timers.enable({ apis: ['setTimeout'] });
});

async function advance(t, milliseconds = 1000) {
  t.mock.timers.tick(milliseconds);
  await flush();
}

function respond(t, ...steps) {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const response = steps[calls.length]?.[1];
    calls.push({ ...options, route: `${options.method ?? 'GET'} ${url}` });
    if (response instanceof Error) throw response;
    assert.ok(response, `未预期的请求 ${url}`);
    return response;
  });
  t.after(async () => {
    await advance(t, 60_000);
    assert.deepEqual(calls.map(call => call.route), steps.map(([route]) => route));
    for (const call of calls) {
      assert.equal(call.credentials, 'include');
      assert.equal(call.headers.has('Authorization'), false);
      if (call.method === 'POST') {
        assert.equal(call.headers.get('Content-Type'), 'application/json');
        assert.deepEqual(JSON.parse(call.body), {});
      } else assert.equal(call.body, undefined);
    }
  });
  return calls;
}

test('匿名读取公开卡片，登录不打断在途请求，未配置的槽位保持空缺', async t => {
  clearAuthSession();
  const late = Promise.withResolvers();
  const cards = { canvas: { slot: 'canvas', title: '雨夜', revision: 3, coverUrl: '/cover.webp' }, drama: null };
  const calls = respond(t, [`GET ${root}`, late.promise]);
  const result = apiGetHomeExamples();
  await flush();
  assert.equal(getAuthSessionUserId(), null);
  assert.equal(calls.length, 1);
  setAuthSession({ userId: 'next', sessionId: 'next' });
  late.resolve(Response.json(cards));
  assert.deepEqual(await result, cards);
});

test('公开列表不可用时保留服务错误，不伪造示例', async t => {
  respond(t, [`GET ${root}`, error(503, 'HOME_EXAMPLES_UNAVAILABLE')]);
  await assert.rejects(apiGetHomeExamples(), { status: 503, code: 'HOME_EXAMPLES_UNAVAILABLE' });
});

test('离页仍能取消不依赖登录态的公开列表请求', async t => {
  const controller = new AbortController();
  const late = Promise.withResolvers();
  const calls = respond(t, [`GET ${root}`, late.promise]);
  const read = apiGetHomeExamples({ signal: controller.signal });
  controller.abort();
  assert.equal(calls[0].signal.aborted, true);
  late.resolve(Response.json({ canvas: null, drama: null }));
  await assert.rejects(read, { name: 'AbortError' });
});

test('200 画布新领、复用、删后重领及漫剧复用均取本次返回的项目编号', async t => {
  const ready = (projectId, reused) => Response.json({
    status: 'ready', slot: 'canvas', projectId, defaultCanvasId: 'child', reused,
  });
  respond(t, [canvas, ready('first', false)], [canvas, ready('first', true)], [canvas, ready('second', false)],
    [drama, Response.json({ status: 'ready', slot: 'drama', projectId: 'movie', reused: true })]);
  assert.equal(await apiClaimHomeExample('canvas'), 'first');
  assert.equal(await apiClaimHomeExample('canvas'), 'first');
  assert.equal(await apiClaimHomeExample('canvas'), 'second');
  assert.equal(await apiClaimHomeExample('drama'), 'movie');
});

test('202 漫剧仅提交一次，串行读取 pending、running 和 succeeded，不重叠查询', async t => {
  const slow = Promise.withResolvers();
  const calls = respond(t, [drama, pending()], [poll, job('pending')], [poll, slow.promise],
    [poll, job('succeeded', { projectId: 'movie' })]);
  const result = apiClaimHomeExample('drama');
  await flush();
  await advance(t, 999);
  assert.equal(calls.length, 1);
  await advance(t, 1);
  assert.equal(calls.length, 2);
  await advance(t);
  await advance(t, 5000);
  assert.equal(calls.length, 3);
  slow.resolve(job('running'));
  await flush();
  await advance(t);
  assert.equal(await result, 'movie');
});

test('任务失败停止查询并保留错误，用户再次领用只查询新的任务', async t => {
  const retryId = 'd02188b0-33a6-4ab6-b683-a2df2e65fbb5';
  const calls = respond(t, [drama, pending()], [poll, job('failed', { errorCode: 'HOME_EXAMPLE_COPY_FAILED' })],
    [drama, pending(retryId)], [`GET ${root}/claims/${retryId}`, job('succeeded', { jobId: retryId, projectId: 'recovered' })]);
  const failure = assert.rejects(apiClaimHomeExample('drama'), { code: 'HOME_EXAMPLE_COPY_FAILED', message: /重试/ });
  await flush();
  await advance(t);
  await failure;
  await advance(t, 60_000);
  assert.equal(calls.length, 2);
  const retry = apiClaimHomeExample('drama');
  await flush();
  await advance(t);
  assert.equal(await retry, 'recovered');
});

test('领用 401 交由会话层登出，不重放 POST', async t => {
  respond(t, [canvas, error(401, 'UNAUTHORIZED')]);
  await assert.rejects(apiClaimHomeExample('canvas'), { status: 401, code: 'UNAUTHORIZED' });
  assert.equal(getAuthSessionUserId(), null);
});

test('上个账号的漫剧轮询迟到 401 不得注销新账号', async t => {
  const late = Promise.withResolvers();
  const calls = respond(t, [drama, pending()], [poll, late.promise]);
  const failure = assert.rejects(apiClaimHomeExample('drama'), { name: 'AbortError' });
  await flush();
  await advance(t);
  assert.equal(calls.length, 2);
  setAuthSession({ userId: 'next', sessionId: 'next' });
  late.resolve(error(401, 'UNAUTHORIZED'));
  await failure;
  await flush();
  assert.equal(getAuthSessionUserId(), 'next');
});

test('领用时槽位已清空或提交结果未知，不自动重放', async t => {
  respond(t, [canvas, error(404, 'HOME_EXAMPLE_NOT_CONFIGURED')], [drama, new TypeError('offline')]);
  await assert.rejects(apiClaimHomeExample('canvas'), { status: 404, code: 'HOME_EXAMPLE_NOT_CONFIGURED' });
  await assert.rejects(apiClaimHomeExample('drama'), { isNetworkError: true });
  assert.equal(getAuthSessionUserId(), t.name);
});

for (const [reason, reply, expected] of [
  ['任务不可见', error(404, 'PROJECT_NOT_FOUND'), { status: 404, code: 'PROJECT_NOT_FOUND' }],
  ['网络中断', new TypeError('offline'), { isNetworkError: true }],
  ['其他任务', job('succeeded', { jobId: 'other', projectId: 'wrong' }), /不匹配/],
  ['其他槽位', job('succeeded', { slot: 'canvas', projectId: 'wrong' }), /不匹配/],
  ['缺失项目编号', job('succeeded'), /项目编号/],
]) {
  test(`漫剧轮询遇到${reason}时明确失败并停止请求`, async t => {
    respond(t, [drama, pending()], [poll, reply]);
    const failure = assert.rejects(apiClaimHomeExample('drama'), expected);
    await flush();
    await advance(t);
    await failure;
  });
}

for (const action of ['切号', '离页']) {
  for (const phase of ['画布提交中', '等待轮询', '漫剧查询中']) {
    test(`${phase}${action}会中止领用，迟到的结果不能继续使用`, async t => {
      const controller = new AbortController();
      const late = Promise.withResolvers();
      const submitting = phase === '画布提交中';
      const steps = submitting ? [[canvas, late.promise]] : [[drama, pending()]];
      if (phase === '漫剧查询中') steps.push([poll, late.promise]);
      const calls = respond(t, ...steps);
      const claim = apiClaimHomeExample(submitting ? 'canvas' : 'drama', { signal: controller.signal });
      const cancelled = assert.rejects(claim, { name: 'AbortError' });
      await flush();
      if (phase === '漫剧查询中') await advance(t);
      assert.equal(calls.length, steps.length);
      if (action === '切号') setAuthSession({ userId: 'next', sessionId: 'next' });
      else controller.abort();
      assert.equal(calls.at(-1).signal.aborted, true);
      late.resolve(submitting
        ? Response.json({ slot: 'canvas', status: 'ready', projectId: 'old', reused: false })
        : job('succeeded', { projectId: 'old' }));
      await cancelled;
      assert.equal(getAuthSessionUserId(), action === '切号' ? 'next' : t.name);
    });
  }
}
