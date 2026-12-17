import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createTestViteServer } from './lib/create-test-vite-server.mjs';
import { normalizeCanvasGenerationRecord } from '../src/utils/canvasGenerationHistoryAdapter.js';

// SSR 不挂载 Portal、不执行 effect。只接管音频弹窗的状态和 effect，保留真实补查、身份核对和标签渲染。
const server = await createTestViteServer({
  server: { middlewareMode: true, hmr: false, ws: false, watch: null },
  optimizeDeps: { noDiscovery: true, include: [] }, appType: 'custom',
  ssr: { noExternal: ['react-dom'] },
  plugins: [{
    name: 'canvas-audio-detail', enforce: 'pre',
    transform(code, id) {
      if (id.endsWith('/CreationAudioDetailModal.jsx')) return code.replace("from 'react';", "from 'virtual:audio-hooks';");
    },
    resolveId(id) {
      if (id === 'react-dom' || id === 'virtual:audio-hooks') return '\0audio-host';
    },
    load(id) {
      if (id === '\0audio-host') return `
        export { useRef } from 'react';
        const states = [];
        let index;
        export let props;
        export const effects = [];
        export function createPortal(element) {
          props = element.props;
          index = 0;
          effects.length = 0;
          return element;
        }
        export function useState(initial) {
          const key = index++;
          return [key in states ? states[key] : initial, value => { states[key] = value; }];
        }
        export function useEffect(effect) { effects.push(effect); }
      `;
    },
  }],
});
after(() => server.close());
const { normalizeAudioAssetDetail, normalizeCreationAudioDetail } = await server.ssrLoadModule('/src/utils/creationAudioDetailAdapter.js');
const { default: CanvasLibraryDetail } = await server.ssrLoadModule('/src/components/assets/CanvasLibraryDetail.jsx');
const host = await server.ssrLoadModule('virtual:audio-hooks');

test('音频数值缺失时保持 undefined，显式零值优先于元数据和回退值', () => {
  const empty = { speed: '', pitch: null };
  const zero = { speed: 1.2, pitch: 0, volume: 0 };
  for (const field of ['speed', 'pitch', 'volume', 'duration']) {
    assert.equal(normalizeAudioAssetDetail(empty)[field], undefined);
    assert.equal(normalizeCreationAudioDetail(empty, empty)[field], undefined);
  }
  for (const detail of [
    normalizeAudioAssetDetail({ ...zero, metadata: { pitch: 2, volume: 1 } }),
    normalizeAudioAssetDetail({ ...empty, metadata: zero }),
    normalizeCreationAudioDetail(zero, { pitch: 2, volume: 1 }),
    normalizeCreationAudioDetail(empty, zero),
  ]) {
    assert.equal(detail.speed, 1.2);
    assert.equal(detail.pitch, 0);
    assert.equal(detail.volume, 0);
  }
});

test('画布历史配音按任务及原件补查并渲染参数，换条目后不带入上条记录', async t => {
  globalThis.window = { innerWidth: 1400, innerHeight: 860 };
  globalThis.document = { body: {} };
  t.after(() => { delete globalThis.window; delete globalThis.document; });
  const job = { jobId: 'task', kind: 'tts', status: 'ready', recordId: 'rec', voiceRef: 'voice', assetIds: ['asset'] };
  const record = { ...job, assetId: 'asset', text: '补查正文', voiceSnapshot: { name: '历史音色', source: 'system' },
    parameters: { speed: 1.25, pitch: 0, volume: 0.8 } };
  const requests = [];
  t.mock.method(globalThis, 'fetch', async url => {
    requests.push(url);
    return Response.json(requests.length === 1 ? job : record);
  });
  const render = kind => {
    const item = normalizeCanvasGenerationRecord({
      historyId: 'history', taskId: 'task', assetId: 'asset', mediaType: 'audio', available: true,
      transcript: '画布原文', completedAt: '2026-12-17T01:02:03Z', sourceSnapshot: { kind, voiceRef: 'voice' },
      preview: { originalUrl: '/audio', durationSeconds: 99 },
    });
    const entry = { asset_id: item.assetId, asset: item.asset, taskId: item.raw.taskId };
    return renderToStaticMarkup(createElement(CanvasLibraryDetail, { entry, historyMode: true }));
  };
  const initial = render('tts');
  assert.match(initial, /画布原文/);
  assert.doesNotMatch(initial, /语速|声调|音量 0.8|历史音色/);
  const cleanups = host.effects.map(run => run());
  t.after(() => cleanups.forEach(cleanup => cleanup?.()));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(requests, ['/api/v1/audio/jobs/task', '/api/v1/audio/records/rec']);
  const hydrated = render('tts');
  assert.match(hydrated, /画布原文.*语速 1\.25×.*声调 0.*音量 0\.8.*历史音色.*系统音色/s);
  assert.doesNotMatch(hydrated, /补查正文|截取|变速/);
  assert.equal(host.props.audioUrl, '/audio');
  assert.equal(host.props.createdAt, '2026-12-17T01:02:03.000Z');
  assert.equal(host.props.voiceId, 'voice');
  assert.equal(Object.hasOwn(host.props, 'duration'), false);
  assert.doesNotMatch(render('clone'), /历史音色|语速 1\.25×|声调 0|音量 0\.8/);
  assert.equal(host.props.taskId, undefined);
});
