import test from 'node:test';
import assert from 'node:assert/strict';
import { createCanvasNode } from '../src/components/canvas/canvasNodeUtils.js';
import { clipSources, hydrateClipSegments, syncClips, linkClip, missingClipMetadata, hasPendingClipReplacement } from '../src/components/canvas/ClipProject.js';
import { createCanvasHistory } from '../src/components/canvas/CanvasHistory.js';
import { createCanvasSaveSession, mergeCanvasDocuments } from '../src/components/canvas/CanvasSaveSession.js';
import { removeCanvasReference } from '../src/components/canvas/CanvasReferences.js';
import { readCanvasDocument, serializeCanvasDocument } from '../src/components/canvas/CanvasDocument.js';
import { readMediaDuration } from '../src/utils/ReadMediaDuration.js';

const media = (id, type, data = {}) => {
  const n = createCanvasNode(type, undefined, id);
  n.data.asset = { asset_id:crypto.randomUUID(), asset_type:type, url:'https://assets.invalid/'+id, ...data };
  return n;
};
function connected(inputs) {
  let nodes = [createCanvasNode('clip', undefined, 'cut'), ...inputs];
  for (const node of inputs) nodes = linkClip(nodes, {source:node.id, target:'cut'});
  return syncClips(nodes);
}
test('视频和音频等待元数据并各自依连线顺序串接，永不使用三秒补时', () => {
  const graph = connected([media('v','video'), media('img','image',{width:1920,height:1080}),
    media('a1','audio'), media('a2','audio',{duration_ms:1250,duration:8})]);
  assert.deepEqual(missingClipMetadata(graph).map(n=>n.id), ['v','a1']);
  assert.deepEqual(graph[0].data.clip.segments, []);
  assert.equal(clipSources(graph,graph[0])[0].duration, null);
  assert.equal(graph[0].data.clip.aspectRatio,'16:9');
  Object.assign(graph[1].data.asset,{duration_ms:5400,width:1920,height:1080});
  graph[3].data.asset.duration_ms = 2500;
  const ready = syncClips(graph);
  assert.deepEqual(ready[0].data.clip.segments.map(s=>[s.sourceId,s.start,s.duration]),
    [['v',0,5.4],['img',5.4,3],['a1',0,2.5],['a2',2.5,1.25]]);
  const restored = readCanvasDocument(serializeCanvasDocument(ready)).nodes;
  assert.deepEqual(syncClips(restored)[0].data.clip,ready[0].data.clip);
});
test('默认画幅按输出分辨率与偶数长边限制推断，过长素材可用且不重复探测', () => {
  const wide = media('wide','image',{width:8193,height:1080});
  const tall = media('tall','video',{width:1,height:8,duration_ms:2000});
  const graph = connected([wide,tall]);
  assert.equal(graph[0].data.clip.aspectRatio, undefined);
  assert.equal(serializeCanvasDocument(graph).records[0].props.clip.aspectRatio, undefined);
  assert.equal(graph[0].data.clip.segments.length, 2);
  assert.deepEqual(missingClipMetadata(graph), []);
  const border = media('ok','image',{width:16384,height:2160});
  assert.equal(connected([wide,tall,border])[0].data.clip.aspectRatio, '1024:135');
  graph[0].data.clip.resolution = '720p';
  assert.equal(syncClips(graph)[0].data.clip.aspectRatio, '2731:360');
  graph[0].data.clip.resolution = '4k';
  assert.equal(syncClips(graph)[0].data.clip.aspectRatio, undefined);
  graph[0].data.clip.aspectRatio = '3:4';
  assert.equal(syncClips(graph)[0].data.clip.aspectRatio, '3:4');
});

test('非预设原始比例、手改后换版、续签与失败保留原片段', () => {
  const graph = connected([media('v','video',{width:1000,height:800,duration_ms:7000})]);
  const project = graph[0].data.clip;
  assert.equal(project.aspectRatio,'5:4');
  project.aspectRatio='3:4';
  Object.assign(graph[1].data.asset,{url:'https://renewed.invalid/v'});
  graph[1].data.generationError = '失败';
  assert.equal(syncClips(graph)[0].data.clip,project);
  graph[1].data.asset = {asset_id:crypto.randomUUID(),url:'https://new.invalid/v',width:800,height:450};
  assert.equal(syncClips(graph)[0].data.clip,project);
  assert.equal(hasPendingClipReplacement(graph),true);
  graph[1].data.asset.duration_ms=6100;
  const replaced = syncClips(graph);
  assert.equal(hasPendingClipReplacement(replaced),false);
  assert.equal(replaced[0].data.clip.segments[0].duration,6.1);
  assert.equal(syncClips(replaced.slice(0,1))[0].data.clip.aspectRatio,'3:4');
});
test('同轨断开多个无序片段仅收拢被删时段，撤销恢复参数且不影响另一工程', () => {
  for (const snap of [true,false]) {
    let graph = connected(['a','b','c'].map(id=>media(id,'video',{duration_ms:5000})).concat(media('sound','audio',{duration_ms:14000})));
    graph = syncClips(linkClip([...graph,createCanvasNode('clip',undefined,'other')],{source:'b',target:'other'}));
    const clip = graph[0].data.clip;
    clip.trackSettings.V1.excludeGaps = snap;
    const [,b,c] = clip.segments;
    b.offset=0.25;
    c.start=23;
    clip.segments.unshift({...b,id:'copy',start:14,duration:2});
    const history = createCanvasHistory(graph);
    history.setNodes(current=>syncClips(removeCanvasReference(current,'cut','b')));
    const next = history.getSnapshot().nodes;
    assert.deepEqual(next[0].data.clip.segments.map(s=>[s.sourceId,s.start]),[['a',0],['c',snap?16:23],['sound',0]]);
    assert.equal(next.at(-1), graph.at(-1));
    history.undo();
    assert.deepEqual(history.getSnapshot().nodes[0].data.clip,clip);
    history.dispose();
  }
});
test('签名地址只探测元数据，释放媒体且不回收外部 URL',async t=>{
  const previous = globalThis.document;
  t.after(()=>{globalThis.document=previous;});
  const video = {duration:4.321,videoWidth:1000,videoHeight:800,removeAttribute(name){delete this[name];},load(){this.released=true;}};
  globalThis.document = {createElement(type){assert.equal(type,'video');return video;}};
  let dimensions;
  const task = readMediaDuration('https://private.invalid/v','video',{onVideoSize:(w,h)=>{dimensions=[w,h];}});
  assert.equal(video.preload,'metadata');
  video.onloadedmetadata();
  assert.deepEqual(dimensions,[1000,800]);
  assert.equal(await task,4.321);
  assert.equal(video.released,true);
  assert.equal(video.src,undefined);
});
test('本地与远端剪辑分歧或远端删除时拒绝静默重试，独立新增的成片仍可合并',async()=>{
  const base = serializeCanvasDocument(connected([media('i','image',{width:1280,height:720})]));
  const local = structuredClone(base);
  local.records[0].props.clip.segments[0].duration = 1;
  const remote = structuredClone(base);
  remote.records[0].props.clip.segments[0].duration = 2;
  let writes = 0;
  const session = createCanvasSaveSession(async()=>{writes++;throw Object.assign(new Error('冲突'),{status:409});},crypto.randomUUID.bind(crypto),
    {current:()=>true,project:d=>d,read:async()=>({id:'c',revision:2,document:remote}),reconcile:()=>assert.fail('不得应用冲突版本')});
  session.remember('c',base);
  await assert.rejects(session.save('c',1,local),{code:'REVISION_CONFLICT'});
  assert.equal(writes,1);
  remote.records.shift();
  await assert.rejects(session.refresh('c',()=>local),{code:'REVISION_CONFLICT'});
  const result = {id:'out',props:{nodeType:'video'}};
  const merged = mergeCanvasDocuments(base,local,{...base,records:[...base.records,result]});
  assert.deepEqual(merged.records,JSON.parse(JSON.stringify([...local.records,result])));
});

test('认证来源以原身份恢复临时播放地址，不冒用普通资产编号', () => {
  const id = crypto.randomUUID();
  const graph = connected([media('live','video',{asset_id:null,liveMaterialAssetId:id,duration_ms:3000,originalUrl:'https://private.invalid/raw'})]);
  const {clip} = graph[0].data;
  const [segment] = hydrateClipSegments(clip.segments,clipSources(graph,graph[0]));
  assert.equal(clip.sources[0].key,id);
  assert.equal(segment.liveMaterialAssetId,id);
  assert.equal(segment.originalUrl,'https://private.invalid/raw');
  assert.ok(!segment.assetId);
  assert.ok(!JSON.stringify(serializeCanvasDocument(graph)).includes('private.invalid'));
});

test('个人库导入的原件仅在保存确认后可按画布身份读取', async()=>{
  const base = serializeCanvasDocument(connected([]));
  const local = serializeCanvasDocument(connected([media('v','video',{duration_ms:5000})]));
  const session = createCanvasSaveSession(async()=>({revision:2}),undefined,{read:()=>{},project:d=>d});
  session.remember('c',base);
  const ids = [local.records[1].props.assetId];
  assert.equal(session.hasSavedAssets(ids),false);
  await session.save('c',1,local);
  assert.equal(session.hasSavedAssets(ids),true);
});

test('换版失败停止探测，保留旧片段，换址或换资产后才重新探测，失败状态不落盘', () => {
  for (const type of ['video', 'audio']) {
    const graph = connected([media('m', type, { duration_ms: 5000 })]);
    const old = graph[0].data.clip;
    const asset = media('m', type).data.asset;
    asset.clipMetadataError = { key: asset.asset_id, url: asset.url };
    graph[1].data.asset = asset;
    const failed = syncClips(graph);
    assert.equal(failed[0].data.clip, old);
    const [source] = clipSources(failed, failed[0]);
    assert.equal(source.metadataError, true);
    assert.equal(source.pending, false);
    assert.equal(hasPendingClipReplacement(failed), false);
    assert.deepEqual(missingClipMetadata(failed), []);
    const removed = syncClips(removeCanvasReference(failed, 'cut', 'm'));
    assert.deepEqual(removed[0].data.clip.segments, []);
    assert.doesNotMatch(JSON.stringify(serializeCanvasDocument(removed)), /clipMetadataError/);
    for (const change of [{ url: '/renewed' }, { asset_id: crypto.randomUUID() }]) {
      graph[1].data.asset = { ...asset, ...change };
      assert.deepEqual(missingClipMetadata(graph), [graph[1]]);
      assert.equal(hasPendingClipReplacement(graph), true);
      assert.equal(clipSources(graph, graph[0])[0].pending, true);
    }
    graph[1].data.asset.duration_ms = 2450;
    const next = syncClips(graph)[0].data.clip;
    assert.equal(next.sources[0].key, graph[1].data.asset.asset_id);
    assert.equal(next.segments[0].duration, 2.45);
  }
});

test('历史换版已明确无法提供地址时不再等待，已知时长不因尺寸读取失败而失效', () => {
  const graph = connected([media('v', 'video', { duration_ms: 5000 })]);
  for (const availability of ['missing', 'forbidden', 'unavailable']) {
    const next = syncClips([graph[0], media('v', 'video', { url: undefined, availability })]);
    const [source] = clipSources(next, next[0]);
    assert.equal(source.pending, false);
    assert.equal(source.metadataError, true);
    assert.deepEqual(missingClipMetadata(next), []);
    assert.equal(next[0].data.clip, graph[0].data.clip);
  }
  for (const type of ['image', 'video']) {
    const item = media('m', type, { duration_ms: 5000 });
    const asset = item.data.asset;
    asset.clipMetadataError = { key: asset.asset_id, url: asset.url };
    const nodes = connected([item]);
    assert.equal(clipSources(nodes, nodes[0])[0].metadataError, false);
    assert.deepEqual(missingClipMetadata(nodes), []);
    assert.equal(nodes[0].data.clip.segments[0].duration, type === 'image' ? 3 : 5);
  }
});
