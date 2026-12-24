import test from 'node:test';
import assert from 'node:assert/strict';
import {clipSources, hydrateClipSegments, serializeClipSegment, syncClips, linkClip} from '../src/components/canvas/ClipProject.js';
import {createCanvasNode} from '../src/components/canvas/canvasNodeUtils.js';
import {readCanvasDocument, serializeCanvasDocument} from '../src/components/canvas/CanvasDocument.js';
import {copyCanvasNodes, duplicateCanvasNodes, pasteCanvasNodes} from '../src/components/canvas/CanvasNodeActions.js';
const input = (id,type='video') => {
  const node = createCanvasNode(type, undefined, id);
  if (type === 'text') node.data.content = '字幕';
  else node.data.asset = {asset_id: crypto.randomUUID(), asset_type:type, duration:5};
  return node;
};
function fixture(manual=false) {
  let nodes = [createCanvasNode('clip',undefined,'c'),input('a'),input('b'),input('d','audio'),input('e','text')];
  for (const source of ['b','a','d','e']) nodes=linkClip(nodes,{source,target:'c'},manual);
  return syncClips(nodes);
}
test('连接顺序与独立轨道，字幕只进素材箱',()=>{
  const project=fixture()[0].data.clip;
  assert.deepEqual(project.segments.map(s=>[s.sourceId,s.track,s.start]),[['b','V1',0],['a','V1',5],['d','A1',0]]);
  assert.equal(project.sources.length,4);
  assert.equal(fixture(true)[0].data.clip.segments.length,0);
});

for (const [slots, expectedSlot] of [[[1, 0], 2], [[0, 2147483647], 1], [[3, 7], 0]]) {
  test(`重开槽位 [${slots}] 后手动追加来源占用首个空槽，保留连线顺序且不上轨`, () => {
    const nodes = [createCanvasNode('clip', undefined, 'c'), input('a', 'image'), input('b', 'image')];
    const existing = [{sourceId:'a', slot:slots[0]}, {sourceId:'b', slot:slots[1]}];
    nodes[0].data.referenceInputs = existing;
    const reopened = readCanvasDocument(serializeCanvasDocument(syncClips(nodes))).nodes;
    const linked = linkClip([...reopened, input('extra', 'image')], {source:'extra', target:'c'}, true);
    const saved = serializeCanvasDocument(syncClips(linked));
    const { referenceInputs, clip } = readCanvasDocument(saved).nodes[0].data;
    assert.deepEqual(referenceInputs, [...existing, {sourceId:'extra', slot:expectedSlot, manual:true}]);
    assert.deepEqual(clip.sources.map(source => source.sourceId), ['a', 'b', 'extra']);
    assert.deepEqual(saved.businessBindings.map(binding => [binding.fromId, binding.order]), [['a', 0], ['b', 1], ['extra', 2]]);
    assert.deepEqual(clip.segments, reopened[0].data.clip.segments);
  });
}

test('跨轨重复片段替换只保留最早位置，字幕换版清空旧引用',()=>{
  const nodes=fixture();
  const list=nodes[0].data.clip.segments;
  list[0].start=10;
  list.push({...list[0],id:'copy',track:'V2',start:2,offset:1},
    {sourceId:'e',type:'subtitle',track:'S1',start:0,duration:3});
  nodes[2].data.asset.asset_id=crypto.randomUUID();
  nodes[4].data.content='新字幕';
  const synced=syncClips(nodes);
  const {segments:result, sources}=synced[0].data.clip;
  assert.deepEqual(result.filter(s=>s.sourceId==='b').map(s=>[s.track,s.start,s.offset]),[['V2',2,0]]);
  assert.equal(sources[0].key,nodes[2].data.asset.asset_id);
  assert.equal(sources[3].key,'080bcdc5a0635c27');
  assert.ok(result.every(s=>!Object.hasOwn(s,'assetId')));
  assert.equal(hydrateClipSegments(result,clipSources(synced,synced[0])).find(s=>s.sourceId==='b').assetId,nodes[2].data.asset.asset_id);
  assert.ok(!result.some(s=>s.sourceId==='e'));
});
test('断开按轨道吸附设置补位',()=>{
  for(const snap of [true,false]) {
    const nodes=fixture();
    nodes[0].data.clip.trackSettings.V1.excludeGaps=snap;
    const p=syncClips(nodes.filter(n=>n.id!=='b'))[0].data.clip;
    assert.equal(p.segments[0].start,snap?0:5);
    assert.equal(p.sources.length,3);
  }
});
test('替换重置剪辑，已移出轨道的素材不回填',()=>{
  const nodes=fixture();
  nodes[0].data.clip.segments.splice(1,1);
  nodes[0].data.clip.segments[0].speed=2;
  for(const n of nodes.slice(1,3)) n.data.asset.asset_id=crypto.randomUUID();
  const p=syncClips(nodes)[0].data.clip;
  assert.equal(p.segments.length,2);
  assert.equal(p.segments[0].speed,1);
  assert.equal(p.sources[0].key,nodes[2].data.asset.asset_id);
  assert.equal(p.sources[1].key,nodes[1].data.asset.asset_id);
  assert.ok(!p.segments.some(s=>s.sourceId==='a' || Object.hasOwn(s,'assetId')));
});

test('空工程、尚无素材的手工来源、独立字幕保存后仍可重开', () => {
  const clip = createCanvasNode('clip', undefined, 'clip');
  const empty = syncClips([clip]);
  const { nodes: restored } = readCanvasDocument(serializeCanvasDocument(empty));
  assert.deepEqual(restored[0].data.clip.segments, []);
  assert.deepEqual(restored[0].data.clip.sources, []);
  const linked = syncClips(linkClip([...restored, createCanvasNode('video', undefined, 'video')],
    {source:'video', target:'clip'}, true));
  const project = linked[0].data.clip;
  assert.deepEqual(project.sources, [{sourceId:'video', key:null}]);
  assert.deepEqual(project.segments, []);
  project.segments.push({id:'manual', type:'subtitle', text:'data:字幕，https://example.test/正文', track:'S1',
    start:0, duration:3, offset:0, name:'不落库', speed:1, style:{fontFamily:'sans-serif', outlineOn:true, x:50}});
  const saved = serializeCanvasDocument(linked);
  const { nodes } = readCanvasDocument(JSON.parse(JSON.stringify(saved)));
  assert.deepEqual(nodes[0].data.clip.segments, [{id:'manual', type:'subtitle', sourceId:null,
    text:'data:字幕，https://example.test/正文', track:'S1', start:0, duration:3, offset:0,
    style:{fontFamily:'sans-serif', outlineOn:true, x:50}}]);
  assert.deepEqual(nodes[0].data.referenceInputs, [{sourceId:'video', slot:0, manual:true}]);
  saved.records[0].props.clip.segments[0].sourceId = 'video';
  assert.throws(() => readCanvasDocument(saved), /缺少有效来源/);
});

test('混合连线按顺序保存摘要，编辑器从上游恢复媒体，片段只写剪辑参数', () => {
  const nodes = fixture();
  nodes[4].data.content = '字幕😀';
  Object.assign(nodes[2].data.asset, {ratio:'16:9', url:'https://private.test/video', posterUrl:'https://private.test/poster',
    thumbnailUrl:'https://private.test/thumb'});
  const linked = syncClips(linkClip([...nodes, input('extra','image')], {source:'extra',target:'c'}, true));
  const project = linked[0].data.clip;
  const sources = clipSources(linked,linked[0]);
  assert.equal(sources[3].content, '字幕😀');
  const runtime = hydrateClipSegments(project.segments, sources);
  assert.deepEqual([runtime[0].assetId, runtime[0].sourceDuration, runtime[0].sourceAspectRatio,
    runtime[0].sourceUrl, runtime[0].posterUrl, runtime[0].thumbnailUrl],
  [nodes[2].data.asset.asset_id, 5, '16:9', 'https://private.test/video', 'https://private.test/poster', 'https://private.test/thumb']);
  assert.deepEqual(runtime.map(serializeClipSegment), project.segments);
  const transform = {version:1,mode:'manual',center_x:0.5,center_y:0.5,width:1,height:0.8};
  Object.assign(runtime[0], {volume:0, hasAudio:false, visualTransform:transform, originalUrl:'blob:temporary'});
  project.segments = runtime;
  const document = serializeCanvasDocument(linked);
  const props = document.records[0].props;
  assert.deepEqual(props.clip.sources[3], {sourceId:'e', key:'40d47c23031dfd24'});
  assert.ok(!JSON.stringify(props).includes('字幕😀'));
  assert.ok(!JSON.stringify(document).includes('private.test'));
  assert.deepEqual(props.clip.segments[0], {id:runtime[0].id, sourceId:'b', type:'video', track:'V1',
    start:0, duration:5, offset:0, speed:1, volume:0, hasAudio:false, visualTransform:transform});
  assert.deepEqual(props.clip.sources.map(s=>s.sourceId), props.referenceInputs.map(i=>i.sourceId));
  assert.deepEqual(document.businessBindings.map(b=>[b.fromId,b.toId,b.order,b.role]),
    [['b','c',0,'reference'],['a','c',1,'reference'],['d','c',2,'reference'],['e','c',3,'prompt'],['extra','c',4,'reference']]);
  const restored = readCanvasDocument(JSON.parse(JSON.stringify(document))).nodes;
  assert.deepEqual(serializeCanvasDocument(syncClips(restored)).records[0].props, props);
  assert.equal(runtime[0].sourceUrl, 'https://private.test/video');
});

test('跨画布粘贴和原地复制仅重映射选中来源，保留独立字幕及分轨裁切', () => {
  const nodes = fixture();
  const clip = nodes[0].data.clip;
  nodes[0].data.referenceInputs[0].manual = true;
  Object.assign(clip.segments[0], {track:'V2', start:6, duration:1, offset:2});
  clip.segments.push({id:'linked',type:'subtitle',sourceId:'e',text:'字幕',track:'S1',start:0,duration:1},
    {id:'manual',type:'subtitle',sourceId:null,text:'独立',track:'S1',start:2,duration:1});
  nodes[1].selected = nodes[3].selected = false;
  const before = structuredClone(nodes);
  for (const copies of [pasteCanvasNodes([],copyCanvasNodes(nodes),{x:0,y:0}), duplicateCanvasNodes(nodes).slice(nodes.length)]) {
    const [target, video, text] = copies;
    assert.notEqual(video.id,'b');
    assert.notEqual(text.id,'e');
    assert.deepEqual(target.data.referenceInputs,[{sourceId:video.id,slot:0,manual:true},{sourceId:text.id,slot:3,manual:false}]);
    assert.deepEqual(target.data.clip.sources,[{sourceId:video.id,key:clip.sources[0].key},{sourceId:text.id,key:clip.sources[3].key}]);
    assert.deepEqual(syncClips(copies)[0].data.clip.segments, [
      {...clip.segments[0],sourceId:video.id}, {...clip.segments[3],sourceId:text.id}, clip.segments[4]]);
    assert.deepEqual(serializeCanvasDocument(copies).businessBindings.map(b=>b.fromId),[video.id,text.id]);
  }
  assert.deepEqual(nodes,before);
});

test('失联节点、错误顺序或把字幕原文作为版本号时停止处理', () => {
  const nodes = fixture();
  const document = serializeCanvasDocument(nodes);
  document.records.pop();
  assert.throws(() => readCanvasDocument(document), /节点不存在/);
  nodes[0].data.clip.sources[3].key = '字幕原文';
  assert.throws(() => serializeCanvasDocument(nodes), /版本标识无效/);
  nodes[0].data.clip.sources.reverse();
  assert.throws(() => serializeCanvasDocument(nodes), /连线不一致/);
});
