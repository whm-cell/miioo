import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createTestViteServer } from './lib/create-test-vite-server.mjs';
const server = await createTestViteServer({ server: { middlewareMode:true, hmr:false, ws:false }, appType:'custom' });
after(() => server.close());
const { normalizeAssetWaveform, apiGetAssetWaveform } = await server.ssrLoadModule('/src/api/AssetWaveforms.js');
test('真实峰值校验拒绝畸形ready，静音合法，各终态保留', () => {
  assert.equal(normalizeAssetWaveform({ status:'ready',peaks:[0,0],duration_seconds:2 }).status,'ready');
  for(const peaks of [[],[NaN],[-1],[2],['0.5']]) assert.equal(normalizeAssetWaveform({ status:'ready',peaks,duration_seconds:2 }).status,'failed');
  for(const status of ['pending','failed','missing_source','no_audio','unsupported']) assert.equal(normalizeAssetWaveform({status}).status,status);
  assert.equal(normalizeAssetWaveform(null).status,'failed');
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
