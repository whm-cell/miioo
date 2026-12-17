import test, { after } from 'node:test';
import { createTestViteServer } from './lib/create-test-vite-server.mjs';
import assert from 'node:assert/strict';
import { createOverviewPageController } from '../src/utils/projectOverviewPageController.js';

const server = await createTestViteServer({ server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom' });
after(() => server.close());
const { apiReadOverviewCategory } = await server.ssrLoadModule('/src/api/ProjectOverviewMedia.js');

test('每次最多10条，分类独立且并发去重，续页失败保留已读数据', async t => {
  let state, finish;
  const calls = [], requests = [];
  const clip = { id: 'a', assetId: 'audio', mediaType: 'audio', resource: {
    kind: 'business_reference', assetId: 'audio', context: { type: 'drama_project', id: 'p' }, positionId: 'episode/e/shot-audio/s',
  } };
  t.mock.method(globalThis, 'fetch', async path => {
    requests.push(path);
    if (path === '/api/v1/assets/resolve') return Response.json({ assets: [{ assetId: 'audio', available: false }] });
    return Response.json(await new Promise(resolve => { finish = resolve; }));
  });
  const c = createOverviewPageController({ projectId: 'p', episodeId: 'e', onChange: s => { state = s; },
    readPage: args => { calls.push(args); return apiReadOverviewCategory(args); } });
  const first = c.read('audio');
  await c.read('audio');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].limit, 10);
  finish({ items: [clip], nextCursor: 'next' });
  await first;
  const second = c.read('audio', 'next');
  finish({ items: Array.from({ length: 11 }, (_, i) => ({ ...clip, id: String(i) })), nextCursor: null });
  await second;
  assert.equal(state.audio.items[0].id, 'a');
  assert.equal(state.audio.cursor, 'next');
  assert.match(state.audio.error, /最多10条/);
  assert.equal(requests.filter(path => path.endsWith('/resolve')).length, 1);
  c.dispose();
});
test('切换项目后取消请求，迟到结果不回填；分镜带分集过滤', async () => {
 let state, finish, args;
 const c=createOverviewPageController({projectId:'p',episodeId:'e',onChange:s=>{state=s;},readPage:a=>{args=a;return new Promise(r=>{finish=r;});}});
 const task=c.read('storyboards');assert.equal(args.episodeId,'e');c.dispose();assert.equal(args.signal.aborted,true);
 finish({items:[{id:'s',episode_id:'e'}],nextCursor:null});await task;assert.equal(state.storyboards.loading,true);
});
test('游标重复和跨分集条目报错，不接受假空列表成功', async t => {
  let state;
  const calls = [];
  t.mock.method(globalThis, 'fetch', async path => {
    calls.push(path);
    return Response.json(path.includes('section=storyboards')
      ? { items: [{ id: 's', episodeId: 'other', finalizedMedia: null }], nextCursor: null }
      : { items: [], nextCursor: 'x' });
  });
  const c = createOverviewPageController({ projectId: 'p', episodeId: 'e',
    onChange: s => { state = s; }, readPage: apiReadOverviewCategory });
  await c.read('storyboards');
  assert.match(state.storyboards.error, /分集/);
  await c.read('audio');
  await c.read('audio', 'x');
  assert.match(state.audio.error, /游标/);
  assert.equal(calls.length, 3);
  c.dispose();
});
