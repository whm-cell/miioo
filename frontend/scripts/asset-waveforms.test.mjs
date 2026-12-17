import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createTestViteServer } from './lib/create-test-vite-server.mjs';
const server = await createTestViteServer({ server: { middlewareMode:true, hmr:false, ws:false }, appType:'custom' });
after(() => server.close());
const { normalizeAssetWaveform, apiGetAssetWaveform, apiEnsureAssetWaveform } = await server.ssrLoadModule('/src/api/AssetWaveforms.js');
const { getAuthRequestSignal, getAuthSessionGeneration, setAuthSession, clearAuthSession } = await server.ssrLoadModule('/src/api/request.js');

test('真实峰值校验拒绝畸形ready，静音合法，各终态保留', () => {
  assert.equal(normalizeAssetWaveform({ status:'ready',peaks:[0,0],duration_seconds:2 }).status,'ready');
  for(const peaks of [[],[NaN],[-1],[2],['0.5']]) assert.equal(normalizeAssetWaveform({ status:'ready',peaks,duration_seconds:2 }).status,'failed');
  for(const status of ['pending','failed','missing_source','no_audio','unsupported']) assert.equal(normalizeAssetWaveform({status}).status,status);
  assert.equal(normalizeAssetWaveform(null).status,'failed');
});

for (const [method, path, request] of [
  ['GET', '/api/assets/asset/waveform', apiGetAssetWaveform],
  ['POST', '/api/assets/asset/ensure-media-derivatives', apiEnsureAssetWaveform],
]) {
  test(`资产波形 ${method} 沿用 Cookie 鉴权，调用方取消与登录切换相互隔离`, async t => {
    const previous = { window: globalThis.window, localStorage: globalThis.localStorage, sessionStorage: globalThis.sessionStorage };
    globalThis.window = new EventTarget();
    globalThis.localStorage = { length: 0, getItem: key => key === 'token' ? 'test-only-token' : null };
    globalThis.sessionStorage = { length: 0 };
    t.after(() => { clearAuthSession(); Object.assign(globalThis, previous); });
    setAuthSession({ userId: 'a', sessionId: 'session-a' });

    const combine = t.mock.method(AbortSignal, 'any');
    const send = t.mock.method(globalThis, 'fetch', async () => Response.json({ status: 'ready', peaks: [0, 1], duration_seconds: 2 }));
    const caller = new AbortController();
    const generation = getAuthSessionGeneration();
    const session = getAuthRequestSignal();
    const result = await request('asset', caller.signal);
    if (method === 'GET') assert.equal(result.status, 'ready');
    else assert.equal(result, null);
    await assert.rejects(request('', caller.signal), /素材编号缺失/);
    assert.equal(send.mock.callCount(), 1);
    const [url, options] = send.mock.calls[0].arguments;
    assert.ok(url.endsWith(path));
    assert.equal(options.method, method);
    assert.equal(options.credentials, 'include');
    assert.equal(options.headers.has('Authorization'), false);
    // POST 等待 Cookie 锁时也会组合信号，按 fetch 实际收到的对象核对两端引用。
    const composition = combine.mock.calls.find(call => call.result === options.signal);
    assert.ok(composition);
    const [source, login] = composition.arguments[0];
    assert.strictEqual(source, caller.signal);
    assert.strictEqual(login, session);
    assert.equal(options.signal.aborted, false);

    function pendingRequest(signal) {
      const started = Promise.withResolvers();
      send.mock.mockImplementationOnce((url, options) => new Promise((resolve, reject) => {
        options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true });
        started.resolve(options.signal);
      }));
      return { started: started.promise, response: request('asset', signal) };
    }

    const cancelled = pendingRequest(caller.signal);
    const cancelledSignal = await cancelled.started;
    caller.abort();
    assert.strictEqual(cancelledSignal.reason, caller.signal.reason);
    await assert.rejects(cancelled.response, error => error === caller.signal.reason);
    assert.equal(session.aborted, false);
    assert.equal(getAuthSessionGeneration(), generation);

    const next = new AbortController();
    const stale = pendingRequest(next.signal);
    const staleSignal = await stale.started;
    setAuthSession({ userId: 'b', sessionId: 'session-b' });
    assert.notEqual(getAuthSessionGeneration(), generation);
    assert.equal(session.aborted, true);
    assert.strictEqual(staleSignal.reason, session.reason);
    await assert.rejects(stale.response, { name: 'AbortError' });
    assert.equal(next.signal.aborted, false);
    await request('asset', next.signal);
    assert.equal(send.mock.callCount(), 4);
    assert.equal(send.mock.calls[3].arguments[1].signal.aborted, false);
  });
}
