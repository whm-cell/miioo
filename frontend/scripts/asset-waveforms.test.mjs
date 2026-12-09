import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createWaveformSession } from '../src/components/compositionEditor/CompositionWaveforms.js';
import { createTestViteServer } from './lib/create-test-vite-server.mjs';
import { flush, hookFixture } from './lib/workbench-hook-harness.mjs';
const server = await createTestViteServer({ server: { middlewareMode:true, hmr:false, ws:false }, appType:'custom' });
after(() => server.close());
const { normalizeAssetWaveform, apiGetAssetWaveform } = await server.ssrLoadModule('/src/api/AssetWaveforms.js');
const { clearAuthSession, getAuthSessionGeneration, setAuthSession } = await server.ssrLoadModule('/src/api/request.js');

async function waveformHook(t, respond) {
  const previous = { fetch: globalThis.fetch, localStorage: globalThis.localStorage,
    sessionStorage: globalThis.sessionStorage, window: globalThis.window };
  const calls = [];
  globalThis.window = { dispatchEvent: () => {} };
  globalThis.localStorage = { getItem: () => null };
  globalThis.sessionStorage = { length: 0 };
  globalThis.fetch = async (url, options) => {
    assert.match(url, /^\/api\/v1\/drama-projects\/[a-f\d-]+\/media-waveforms$/);
    assert.equal(options.method, 'POST');
    const call = { ...JSON.parse(options.body), signal: options.signal };
    calls.push(call);
    return respond(call);
  };
  t.after(() => Object.assign(globalThis, previous));
  const hook = await hookFixture('../../src/components/compositionEditor/UseCompositionWaveforms.js', 'useCompositionWaveforms', {
    apiGetAssetWaveform, normalizeAssetWaveform, getAuthSessionGeneration, createWaveformSession,
  });
  t.after(() => hook.unmount());
  return { hook, calls };
}

const missingAsset = () => Response.json({ error: { code: 'ASSET_NOT_FOUND', message: '素材未持有' } }, { status: 404 });
const waveReady = (assetId, jobId) => Response.json({ assetId, jobId, state: 'succeeded', peaks: [0, 1], durationSeconds: 2 });

test('真实峰值校验拒绝畸形ready，静音合法，各终态保留', () => {
  assert.equal(normalizeAssetWaveform({ status:'ready',peaks:[0,0],duration_seconds:2 }).status,'ready');
  for(const peaks of [[],[NaN],[-1],[2],['0.5']]) assert.equal(normalizeAssetWaveform({ status:'ready',peaks,duration_seconds:2 }).status,'failed');
  for(const status of ['pending','failed','missing_source','no_audio','unsupported']) assert.equal(normalizeAssetWaveform({status}).status,status);
  assert.equal(normalizeAssetWaveform(null).status,'failed');
});

test('真实波形适配持续观察六个进行中状态，同号读到成功峰值', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const [projectId, compositionId, assetId, jobId] = Array.from({ length: 4 }, () => crypto.randomUUID());
  const states = ['accepted', 'pending', 'queued', 'running', 'reconciling', 'cancel_requested'];
  let index = 0;
  const { hook, calls } = await waveformHook(t, () => index < states.length
    ? Response.json({ assetId, jobId, state: states[index++] }, { status: 202 })
    : waveReady(assetId, jobId));
  const segments = [{ assetId, type: 'video' }];
  const render = () => hook.render(segments, projectId, compositionId);
  render();
  for (const state of states) {
    await flush();
    assert.deepEqual(render().waveforms[assetId], { status: 'pending', peaks: [], duration: 0, version: jobId }, state);
    t.mock.timers.tick(2000);
  }
  await flush();
  assert.deepEqual(render().waveforms[assetId], { status: 'ready', peaks: [0, 1], duration: 2, version: jobId });
  t.mock.timers.tick(4000);
  assert.equal(calls.length, states.length + 1);
  assert.ok(calls.every(call => call.assetId === assetId && call.requestId === calls[0].requestId));
});

test('只有视频素材的 failed INPUT_INVALID 显示无音轨', async (t) => {
  const [projectId, compositionId, video, audio, otherFailure, cancelled] = Array.from({ length: 6 }, () => crypto.randomUUID());
  const cases = [
    { assetId: video, type: 'video', state: 'failed', errorCode: 'INPUT_INVALID', status: 'no_audio' },
    { assetId: audio, type: 'audio', state: 'failed', errorCode: 'INPUT_INVALID', status: 'failed' },
    { assetId: otherFailure, type: 'video', state: 'failed', errorCode: 'COMPUTE_UNAVAILABLE', status: 'failed' },
    { assetId: cancelled, type: 'video', state: 'cancelled', errorCode: 'INPUT_INVALID', status: 'failed' },
  ];
  const { hook, calls } = await waveformHook(t, ({ assetId }) => {
    const { state, errorCode } = cases.find(item => item.assetId === assetId);
    return Response.json({ assetId, jobId: crypto.randomUUID(), state, errorCode });
  });
  const segments = [...cases, { assetId: video, type: 'audio' }];
  hook.render(segments, projectId, compositionId);
  await flush();
  const { waveforms } = hook.render(segments, projectId, compositionId);
  assert.deepEqual(cases.map(({ assetId }) => waveforms[assetId].status), cases.map(({ status }) => status));
  assert.equal(calls.length, 4);
});

test('保存后只补查仍在轨道中的 HTTP 404，一次失败后保留手动重试', async (t) => {
  const [projectId, compositionId, missing, removed, unavailable, jobId] = Array.from({ length: 6 }, () => crypto.randomUUID());
  let granted = false;
  const { hook, calls } = await waveformHook(t, ({ assetId }) => {
    if (assetId === unavailable) return Response.json({ error: { code: 'COMPUTE_UNAVAILABLE' } }, { status: 503 });
    return granted ? waveReady(assetId, jobId) : missingAsset();
  });
  const segments = [missing, unavailable, removed].map(assetId => ({ assetId, type: 'audio' }));
  const remaining = segments.slice(0, 2);
  hook.render(segments, projectId, compositionId);
  await flush();
  assert.equal(hook.render(segments, projectId, compositionId).waveforms[missing].status, 'failed');
  hook.render(remaining, projectId, compositionId, 1);
  await flush();
  assert.equal(hook.render(remaining, projectId, compositionId, 2).waveforms[missing].status, 'failed');
  await flush();
  assert.equal(calls.filter(call => call.assetId === missing).length, 2);
  assert.equal(calls.filter(call => call.assetId === removed).length, 1);
  assert.equal(calls.filter(call => call.assetId === unavailable).length, 1);

  granted = true;
  hook.render(remaining, projectId, compositionId, 2).retryWaveform(missing);
  await flush();
  assert.equal(hook.render(remaining, projectId, compositionId, 2).waveforms[missing].status, 'ready');
  const retries = calls.filter(call => call.assetId === missing);
  assert.equal(retries.length, 3);
  assert.equal(new Set(retries.map(call => call.requestId)).size, 1);
});

test('保存前发出的请求晚到 404 补查一次，保存后新请求等待下次保存', async (t) => {
  const [projectId, compositionId, slow, later, jobId] = Array.from({ length: 5 }, () => crypto.randomUUID());
  const lateResponse = Promise.withResolvers();
  const attempts = new Map();
  const { hook, calls } = await waveformHook(t, ({ assetId }) => {
    const attempt = (attempts.get(assetId) ?? 0) + 1;
    attempts.set(assetId, attempt);
    if (attempt > 1) return waveReady(assetId, jobId);
    return assetId === slow ? lateResponse.promise : missingAsset();
  });
  const [first, second] = [slow, later].map(assetId => ({ assetId, type: 'audio' }));
  hook.render([first], projectId, compositionId);
  await flush();
  hook.render([first, second], projectId, compositionId, 1);
  await flush();
  lateResponse.resolve(missingAsset());
  await flush();
  const saved = hook.render([first, second], projectId, compositionId, 1).waveforms;
  assert.deepEqual([saved[slow].status, saved[later].status], ['ready', 'failed']);
  assert.deepEqual(calls.map(call => call.assetId), [slow, later, slow]);
  assert.equal(calls[0].requestId, calls[2].requestId);
  hook.render([first, second], projectId, compositionId, 2);
  await flush();
  assert.equal(hook.render([first, second], projectId, compositionId, 2).waveforms[later].status, 'ready');
  assert.deepEqual(calls.map(call => call.assetId), [slow, later, slow, later]);
  assert.equal(calls[1].requestId, calls[3].requestId);
});

test('切换项目、草稿或登录会话丢弃上次的待补查素材', async (t) => {
  const [projectId, otherProject, firstDraft, secondDraft, assetId, userId, sessionId] = Array.from({ length: 7 }, () => crypto.randomUUID());
  const { hook, calls } = await waveformHook(t, () => missingAsset());
  const segments = [{ assetId, type: 'audio' }];
  try {
    hook.render(segments, projectId, firstDraft, 0);
    await flush();
    hook.render(segments, projectId, secondDraft, 1);
    await flush();
    assert.equal(calls.length, 2);
    hook.render(segments, otherProject, secondDraft, 2);
    await flush();
    assert.equal(calls.length, 3);
    setAuthSession({ userId, sessionId });
    hook.render(segments, otherProject, secondDraft, 3);
    await flush();
    assert.equal(calls.length, 4);
    assert.ok(calls.slice(0, 3).every(call => call.signal.aborted));
    assert.equal(new Set(calls.map(call => call.requestId)).size, 4);
  } finally {
    clearAuthSession();
  }
});
test('波形原生接口用同一编号观察且传递登录及取消信号', async () => {
  const oldFetch=globalThis.fetch; const oldStorage=globalThis.localStorage;
  const oldWindow=globalThis.window; globalThis.window={dispatchEvent:()=>{}};
  const calls=[]; const controller=new AbortController();
  const [projectId, assetId, requestId, jobId] = Array.from({ length: 4 }, () => crypto.randomUUID());
  globalThis.localStorage={getItem:()=>null};
  globalThis.fetch=async (url,options)=>{calls.push({url,options});return Response.json({ assetId, jobId, state:calls.length === 1 ? 'running' : 'succeeded',peaks:[0,1],durationSeconds:2 });};
  try {
    assert.equal((await apiGetAssetWaveform(projectId,assetId,requestId,controller.signal)).state,'running');
    assert.equal((await apiGetAssetWaveform(projectId,assetId,requestId,controller.signal)).state,'succeeded');
    assert.ok(calls.every(call => call.url === `/api/v1/drama-projects/${projectId}/media-waveforms` && call.options.method === 'POST'));
    assert.deepEqual(calls.map(call => JSON.parse(call.options.body)), [{ assetId, requestId }, { assetId, requestId }]);
    assert.equal(calls[0].options.credentials,'include');
    controller.abort();
    assert.equal(calls[0].options.signal.aborted,true);
    await assert.rejects(apiGetAssetWaveform(projectId,'',requestId));
  } finally {globalThis.fetch=oldFetch;globalThis.localStorage=oldStorage;globalThis.window=oldWindow;}
});
