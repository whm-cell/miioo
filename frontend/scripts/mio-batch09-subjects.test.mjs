import { rememberSubjectSnapshot } from '../src/utils/SubjectHistorySnapshot.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readResponseBlobWithProgress } from '../src/utils/responseBlobProgress.js';
import { createTestViteServer } from './lib/create-test-vite-server.mjs';

const page = readFileSync(new URL('../src/pages/SubjectPage.jsx', import.meta.url), 'utf8');
const source = readFileSync(new URL('../src/api/DramaSubjects.js', import.meta.url), 'utf8').replace(/^import .*;$/gm, '').replaceAll('export ', '');
function setup(request) {
  const calls = [], resolves = [];
  const env = {
    rememberSubjectSnapshot,
    requestJson: async (...args) => { calls.push(args); return request(...args); },
    getAuthSessionUserId: () => 'owner', readSubjectGenerationPreferences: () => ({}),
    saveSubjectGenerationPreferences() {}, getAuthSessionGeneration: () => 1,
    assertAuthSessionGeneration() {}, createProjectResource() { throw new Error('未注入'); },
    async apiResolveMediaAssets(input) {
      resolves.push(input);
      const assets = input.assetIds.map(assetId => ({
        assetId, available: true, originalUrl: 'https://media/' + assetId,
        thumbnailUrl: assetId === 'original-only' ? null : 'https://thumb/' + assetId + '.webp',
        downloadUrl: 'https://download/' + assetId,
      }));
      return { assets: assets.reverse() };
    },
  };
  const api = new Function(...Object.keys(env), source +
    ';return {readSubjectList,readSubjectEditor,readSubjectCandidates,writeSubjectMedia,updateSubjectRecord,setSubjectPrimaryByCandidate};')(...Object.values(env));
  return { calls, resolves, api, apiResolveMediaAssets: env.apiResolveMediaAssets };
}
const subject={id:'s',projectId:'p',kind:'character',name:'角色',description:'描述',displayPrompt:'提示',revision:4,primaryCandidateId:'c',primaryAssetId:'image',references:[{assetId:'ref',primary:true}]};
const candidates={revision:4,primaryCandidateId:'c',items:[{id:'c',assetId:'image',subjectId:'s',source:'generated'}]};
test('主体详情保持候选身份、稳定资产身份和独立参考图',async()=>{
 const h=setup(async url=>url.endsWith('/candidates')?candidates:subject);
 const detail=await h.api.readSubjectEditor('p','s');
 assert.equal(detail.prompt,'提示');assert.equal(detail.primary_image.id,'c');assert.equal(detail.primary_image.assetId,'image');
 assert.equal(detail.candidate_images.length,1);assert.equal(detail.reference_images[0].id,'ref');
 assert.equal(detail.primary_image.image_url,'https://media/image');
});
test('不同修订的候选和主体不能拼成可编辑快照',async()=>{
 const h=setup(async url=>url.endsWith('/candidates')?{...candidates,revision:5}:subject);
 await assert.rejects(h.api.readSubjectEditor('p','s'),/主体内容已变化/);
});
test('列表保留 kind 和 episodeId，直接解析定稿资产，未定稿不取候选', async () => {
  const draft = { ...subject, id: 'draft', primaryCandidateId: null, primaryAssetId: null };
  const h = setup(async () => ({ items: [subject, draft] }));
  const [saved, empty] = await h.api.readSubjectList('p', { type: 'character', episode_id: 'e' });
  assert.deepEqual(h.calls.map(([path]) => path), ['/api/v1/drama-projects/p/subjects?kind=character&episodeId=e']);
  assert.deepEqual(h.resolves, [{ dramaProjectId: 'p', assetIds: ['image'] }]);
  assert.equal(saved.primary_asset_id, subject.primaryAssetId);
  assert.equal(saved.primary_image_url, 'https://media/image');
  assert.equal(saved.primary_thumbnail_url, 'https://thumb/image.webp');
  assert.equal(empty.primary_asset_id, null);
  assert.equal(empty.primary_image_url, null);
  assert.equal(empty.primary_thumbnail_url, null);
  const drafts = setup(async () => ({ items: [draft] }));
  await drafts.api.readSubjectList('p');
  assert.equal(drafts.calls.length, 1);
  assert.deepEqual(drafts.resolves, []);
});

test('跨角色、场景、道具只取一次列表，重复资产先去重再按 100 条分片，按资产编号回填', async () => {
  const ids = Array.from({ length: 101 }, (_, i) => 'image-' + i);
  const items = [...ids, ids[0]].map((primaryAssetId, i) => ({
    ...subject, id: 's' + i, primaryCandidateId: 'c' + i, primaryAssetId,
    kind: ['character', 'scene', 'prop'][i % 3],
  }));
  const h = setup(async () => ({ items }));
  const list = await h.api.readSubjectList('p');
  assert.deepEqual(h.calls.map(([path]) => path), ['/api/v1/drama-projects/p/subjects']);
  assert.deepEqual(h.resolves, [
    { dramaProjectId: 'p', assetIds: ids.slice(0, 100) },
    { dramaProjectId: 'p', assetIds: ids.slice(100) },
  ]);
  assert.deepEqual(list.map(s => s.primary_image_url), items.map(s => 'https://media/' + s.primaryAssetId));
  assert.deepEqual(list.map(s => s.primary_thumbnail_url), items.map(s => 'https://thumb/' + s.primaryAssetId + '.webp'));
});

test('真实主体卡片优先懒加载缩略图，缩略图缺失回退原图，无封面保留空态', async t => {
  const server = await createTestViteServer({
    configFile: false, appType: 'custom', server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  t.after(() => server.close());
  const { normalizeSubjects } = await server.ssrLoadModule('/src/utils/subjectAdapter.js');
  const { SubjectCard } = await server.ssrLoadModule('/src/components/subject/SubjectCard.jsx');
  const items = [
    subject,
    { ...subject, id: 'scene', kind: 'scene', name: '渡口', primaryAssetId: 'original-only' },
    { ...subject, id: 'prop', kind: 'prop', name: '铜铃', primaryAssetId: null, primaryCandidateId: null },
  ];
  const h = setup(async () => ({ items }));
  const cards = normalizeSubjects(await h.api.readSubjectList('p'));
  assert.equal(h.calls.length, 1);
  assert.deepEqual(h.resolves, [{ dramaProjectId: 'p', assetIds: ['image', 'original-only'] }]);
  const render = (id, loading = false) => renderToStaticMarkup(createElement(SubjectCard, {
    ...cards.find(item => item.id === id), emptyIcon: '空封面', loading,
  }));
  const markup = render('s');
  const image = markup.match(/<img\b[^>]*>/)?.[0];
  assert.ok(image);
  for (const attr of ['src="https://thumb/image.webp"', 'alt="角色"', 'loading="lazy"', 'decoding="async"', 'class="h-full w-full object-cover"']) {
    assert.ok(image.includes(attr), attr);
  }
  assert.match(markup, /aspect-ratio:200\/246/);
  assert.match(markup, /aria-label="主体更多操作"/);
  assert.match(render('s', true), /dots-loading-dot/);
  assert.doesNotMatch(markup, /background[^;]*url\(|https:\/\/media\/image|空封面/);
  assert.match(render('scene'), /<img\b[^>]*src="https:\/\/media\/original-only"/);
  assert.match(render('prop'), /空封面/);
  assert.doesNotMatch(render('prop'), /<img\b/);
});

test('仅未定稿批量生成以候选编号为准，签名缺失和过期地址不改变判断', () => {
  const start = page.indexOf('const loadingMap = {};', page.indexOf('const handleBatchGenerate = async'));
  const end = page.indexOf('setBatchLoadingSubjects(loadingMap)', start);
  assert.ok(start > 0 && end > start);
  const loading = new Function('currentSubjects', 'params', page.slice(start, end) + 'return loadingMap;');
  const subjects = [
    { id: 'saved', primaryCandidateId: 'c', primary_image_url: null, imageUrl: null },
    { id: 'draft', primaryCandidateId: null, primary_image_url: 'stale', imageUrl: 'stale' },
  ];
  assert.deepEqual(loading(subjects, { only_undrafted: true }), { draft: true });
  assert.deepEqual(loading(subjects, { only_undrafted: false }), { saved: true, draft: true });
});

test('下载按定稿候选取原图 downloadUrl，无候选时不下载缩略图', async () => {
  const api = readFileSync(new URL('../src/api/subject.js', import.meta.url), 'utf8');
  const start = api.indexOf('export async function apiGetSubjectImages(');
  const end = api.indexOf('export async function apiBatchGenerate(', start);
  const from = page.indexOf('const handleDownloadSubjectImage = async');
  const to = page.indexOf('const handleDeleteSubject = async', from);
  assert.ok(start > 0 && end > start && from > 0 && to > from);
  const calls = [], results = [];
  const h = setup(async path => {
    assert.ok(path.endsWith('/candidates'));
    return { ...candidates, items: path.includes('/empty/') ? [] : [
      { id: 'other', assetId: 'unused' }, ...candidates.items,
    ] };
  });
  const deps = {
    projectId: 'p', projectName: '故事', chars: [{ ...subject, imageUrl: 'https://thumb/image.webp' }], scenes: [], props: [],
    readSubjectCandidates: h.api.readSubjectCandidates, apiResolveMediaAssets: h.apiResolveMediaAssets,
    readResponseBlobWithProgress, fetch: async (...args) => { calls.push(args); return new Response('original'); },
    getSubjectDownloadName: () => '原图.png', downloadBlob: async blob => results.push(await blob.text()),
    startDownloadFeedback: () => ({ complete() {}, fail: (_, kind) => results.push(kind) }),
    console: { warn() {}, error: (_, error) => { throw error; } },
  };
  const download = new Function(...Object.keys(deps),
    api.slice(start, end).replaceAll('export ', '') + page.slice(from, to) + 'return handleDownloadSubjectImage;')(...Object.values(deps));
  await download('s');
  await download('empty');
  assert.deepEqual(calls, [['https://download/image', { credentials: 'omit' }]]);
  assert.deepEqual(results, ['original', 'warning']);
});

test('主体归属错误、损坏列表必须报错',async()=>{
 await assert.rejects(setup(async()=>({items:[{...subject,projectId:'other'}]})).api.readSubjectList('p'));
 await assert.rejects(setup(async()=>({})).api.readSubjectList('p'));
});

test('配置组只保存生成模式，不提交模型比例分辨率',async()=>{
 const h=setup(async(_url,options)=>options?.method?{...subject,revision:5,generationMode:options.body.generationMode}:subject);
 await h.api.updateSubjectRecord('p','s',{name:'新名',gen_config:{model:'m',ratio:'16:9',resolution:'2K',generation_mode:'three_view'}});
 assert.deepEqual(h.calls.at(-1)[1].body,{baseRevision:4,name:'新名',generationMode:'three_view'});
});
test('仅本次选项不发保存请求，未知字段仍拒绝',async()=>{
 const h=setup(async()=>subject);
 assert.equal((await h.api.updateSubjectRecord('p','s',{gen_config:{model:'m',ratio:'16:9'}})).localOptionsOnly,true);
 assert.equal(h.calls.length,0);
 await assert.rejects(h.api.updateSubjectRecord('p','s',{gen_config:{unknown:'x'}}));
});

test('自动定稿按原任务候选身份写入，不依赖签名地址',async()=>{
 const h=setup(async(url,options)=>options?.method==='PUT'?{revision:5}:({...candidates,primaryCandidateId:null}));
 await h.api.setSubjectPrimaryByCandidate('p','s','c');
 const write=h.calls.find(call=>call[1]?.method==='PUT');
 assert.equal(write[1].body.candidateId,'c');assert.equal(write[1].body.baseRevision,4);
 await assert.rejects(h.api.setSubjectPrimaryByCandidate('p','s','missing'),/原任务候选已不存在/);
});
