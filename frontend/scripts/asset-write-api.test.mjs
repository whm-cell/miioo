import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { createTestViteServer } from './lib/create-test-vite-server.mjs';
import { hookFixture } from './lib/workbench-hook-harness.mjs';
const server = await createTestViteServer({ server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom' });
after(() => server.close());
const { createAssetManagementApi } = await server.ssrLoadModule('/src/api/assetManagement.js');

for (const [file, component, prop] of [['AccountMenu', 'AvatarSvg', 'avatarUrl'], ['ProfileModal', 'Avatar', 'src']]) {
  test(`${file} 同源头像加载失败回退默认 SVG，换头像后恢复显示`, async () => {
    const source = readFileSync(new URL('../src/utils/imageUrl.js', import.meta.url), 'utf8')
      .replaceAll('import.meta.env', 'env').replace(/^export /gm, '');
    for (const dev of [true, false]) {
      const env = { DEV: dev, PROD: !dev, VITE_API_BASE_URL: 'https://mio.example/api' };
      const normalizeImageUrl = runInNewContext(source + '\nnormalizeImageUrl', { URL, env });
      const avatar = await hookFixture(`../../src/components/${file}.jsx`, component, {
        normalizeImageUrl, element: (type, props, ...children) => ({ type, props, children }),
      });
      const render = src => avatar.render({ [prop]: src, size: 28 });
      const fallback = render(null);
      assert.equal(fallback.type, 'svg');
      const path = '/api/v1/me/avatar/first';
      const origin = dev ? '' : 'https://mio.example';
      const image = render(path);
      assert.equal(image.type, 'img');
      assert.equal(image.props.src, origin + path);
      image.props.onError();
      assert.deepEqual(render(path), fallback);
      assert.deepEqual(render(path.slice(1)), fallback);
      const next = render('/api/v1/me/avatar/next');
      assert.equal(next.type, 'img');
      assert.equal(next.props.src, origin + '/api/v1/me/avatar/next');
    }
  });
}

test('保存请求编号重试稳定，账号隔离且保存成功后可以再次保存', async () => {
  let owner = 'a'; let fail = true; const keys = []; const storage = new Map();
  const api = createAssetManagementApi({ getWriteScope: () => owner, writeStorage: () => ({ getItem: (key) => storage.get(key), setItem: (key, value) => storage.set(key, value) }), request: async (_path, options) => {
    assert.equal(_path, '/v1/personal-library/saves');
    assert.deepEqual(options.body.sources, [{ kind: 'generation_history', historyId: 'a' }]);
    keys.push(options.body.requestId);
    if (fail) throw new TypeError('network');
    return { items: [{ libraryItemId: 'copy' }] };
  } });
  const items = [{ resource_type: 'generation_history', resource_id: 'a' }];
  await assert.rejects(api.library.save(items));
  owner = 'b'; fail = false; await api.library.save(items);
  owner = 'a'; await api.library.save(items); await api.library.save(items);
  assert.equal(keys[0], keys[2]); assert.notEqual(keys[0], keys[1]); assert.notEqual(keys[2], keys[3]);
});

test('画布导入以原请求号恢复丢失响应，确认节点映射后才允许新建',async()=>{
  const keys=[];
  const api=createAssetManagementApi({getWriteScope:()=> 'canvas-test',writeStorage:()=>undefined,request:async(path,{body,method})=>{
    assert.equal(path,'/v1/canvas-project-imports');assert.equal(method,'POST');
    assert.deepEqual(body.items,[{type:'libraryItem',libraryItemId:'a'}]);
    assert.equal(body.projectName,'未命名项目');assert.ok(body.requestId);keys.push(body.requestId);
    if(keys.length===1)throw new TypeError('网络中断');
    return {projectId:'p',canvasId:'c',inputToNode:[{...body.items[0],nodeId:'n'}]};
  }});
  const input={projectName:'未命名项目',items:[{resource_id:'a',resource_type:'library_item'}]};
  await assert.rejects(api.canvas.importProject(input),/网络中断/);
  const result=await api.canvas.importProject(input);
  assert.deepEqual([result.project_id,result.canvas_id,result.input_to_node[0].node_id],['p','c','n']);
  await api.canvas.importProject(input);assert.equal(keys[0],keys[1]);assert.notEqual(keys[1],keys[2]);
});

test('完成响应丢失后只用原资产编号确认，不再上传', async () => {
  let puts = 0;
  let attempts = 0;
  const api = createAssetManagementApi({ uploadContent: async () => { puts++; }, request: async (path, options) => {
    assert.equal(path, '/v1/personal-library/uploads/asset/complete');
    assert.deepEqual(options.body, {});
    if (++attempts === 1) throw new TypeError('network');
    return { status: 'completed', item: { assetId: 'asset', libraryItemId: 'logical' } };
  } });
  const item = await api.library.uploadContent({ uploadId: 'asset' });
  assert.equal(item.id, 'logical');
  assert.equal(puts, 1);
  assert.equal(attempts, 2);
});

test('历史按类型传游标，目录副本保持独立身份且共用一次预览解析', async () => {
  const api = createAssetManagementApi({ request: async (path, options) => {
    if (path.startsWith('/v1/asset-history?')) {
      const params = new URL(path, 'https://test.invalid').searchParams;
      assert.equal(params.get('mediaType'), 'video');
      assert.equal(params.get('cursor'), 'x+y');
      return { items: [{ historyId: 'h', outputIndex: 0, preview: { durationSeconds: 0 } }], nextCursor: 'next' };
    }
    if (path.startsWith('/v1/personal-library/nodes?')) return { items: ['one', 'two'].map(libraryItemId => ({ kind: 'item', libraryItemId, assetId: 'a', revision: 3 })) };
    assert.equal(path, '/v1/assets/resolve');
    assert.deepEqual(options.body, { assetIds: ['a'] });
    return { assets: [{ assetId: 'a', available: true, originalUrl: 'preview' }] };
  } });
  const page = await api.history.list({ type: 'video', cursor: 'x+y' });
  assert.equal(page.next_cursor, 'next');
  assert.equal(page.items[0].media.duration_ms, 0);
  const result = await api.library.nodes();
  assert.deepEqual(result.items.map(x => x.id), ['one', 'two']);
  assert.equal(result.items[1].media.original_url, 'preview');
});

test('历史只对原生配音传递作业及输出身份，保留零声调、转写原文和空完成时间', async () => {
  const audio = { mediaType: 'audio', assetId: 'out', taskId: 'job', transcript: '历史转写', completedAt: null,
    displayPrompt: '展示提示词', preview: { transcript: '文件转写' } };
  const snapshot = { modelRef: 'model', text: '配音原文', voiceRef: 'voice', mode: 'standard',
    parameters: { speed: 1.2, pitch: 0, volume: 1 } };
  const api = createAssetManagementApi({ request: async () => ({ items: [
    { ...audio, historyId: 'work', sourceSnapshot: snapshot },
    { ...audio, historyId: 'canvas', transcript: null, sourceSnapshot: { kind: 'tts', voiceRef: 'voice' } },
    { ...audio, historyId: 'clone', sourceSnapshot: { ...snapshot, kind: 'clone' } },
    { ...audio, historyId: 'edit', sourceSnapshot: { editMode: 'audio_speed', voiceRef: 'voice' } },
  ] }) });
  const [work, canvas, clone, edit] = (await api.history.list()).items.map(x => x.historyDetail);
  assert.deepEqual(work, { taskId: 'job', assetId: 'out', voiceId: 'voice', modelRef: 'model',
    prompt: '历史转写', createdAt: null, pitch: 0, speed: 1.2, volume: 1, voiceSnapshot: undefined, emotion: undefined });
  assert.equal(canvas.taskId, 'job');
  assert.equal(canvas.prompt, '文件转写');
  assert.equal(clone.taskId, undefined);
  assert.equal(edit.taskId, undefined);
});

async function audioHistoryDetail(sourceSnapshot) {
  const row = { historyId: 'h', mediaType: 'audio', assetId: 'out', taskId: 'job', sourceSnapshot };
  const api = createAssetManagementApi({ request: async () => ({ items: [row] }) });
  return (await api.history.list()).items[0].historyDetail;
}

test('工作台单段配音快照完整时省去补查，分段或画布、漫剧缺参数时保留任务', async () => {
  const voiceSnapshot = { name: '  旁白  ', source: 'catalog', extra: '忽略' };
  const work = { modelRef: 'model', text: '正文', voiceRef: 'voice', voiceSnapshot,
    parameters: { speed: 1.2, pitch: 0, volume: 1, emotion: 'happy' } };
  const single = await audioHistoryDetail(work);
  assert.deepEqual(single.voiceSnapshot, { name: '旁白', source: 'catalog' });
  assert.equal(single.emotion, 'happy');
  assert.equal(Object.hasOwn(single, 'taskId'), false);
  for (const snapshot of [
    { kind: 'tts', voiceRef: 'voice', voiceSnapshot },
    { ...work, segments: [{ text: '正' }, { text: '文' }] },
  ]) {
    const detail = await audioHistoryDetail(snapshot);
    assert.deepEqual(detail.voiceSnapshot, single.voiceSnapshot);
    assert.equal(detail.taskId, 'job');
  }
});

test('音色快照缺少有效名称时仍补查配音，来源缺失不丢弃名称', async () => {
  const tts = { kind: 'tts', parameters: { pitch: 0 } };
  for (const voiceSnapshot of [null, '旁白', {}, { name: '  ' }, { name: 123 }]) {
    const detail = await audioHistoryDetail({ ...tts, voiceSnapshot });
    assert.equal(detail.voiceSnapshot, undefined);
    assert.equal(detail.taskId, 'job');
  }
  const missingSource = await audioHistoryDetail({ ...tts, voiceSnapshot: { name: '配音', source: 123 } });
  assert.deepEqual(missingSource.voiceSnapshot, { name: '配音', source: '' });
  assert.equal(missingSource.taskId, undefined);
});

test('复刻试听保留音色名，compute.media 截取不生成音色，两者均不补查配音', async () => {
  const voiceSnapshot = { name: '复刻试听', source: 'voice_cloning' };
  const clone = await audioHistoryDetail({ kind: 'clone', voiceSnapshot });
  assert.deepEqual(clone.voiceSnapshot, voiceSnapshot);
  assert.equal(clone.taskId, undefined);
  const trim = await audioHistoryDetail({ kind: 'compute.media', operation: 'audio.trim', parameters: { startSeconds: 0, endSeconds: 1 } });
  assert.equal(trim.voiceSnapshot, undefined);
  assert.equal(trim.taskId, undefined);
});

test('历史保留真实请求与输出实测值，工作台按 historyId 重签首尾帧、混合参考和主体', async () => {
  const requests = [];
  const video = {
    historyId: 'h', assetId: 'output', mediaType: 'video', completedAt: '2026-12-01T12:00:00Z',
    preview: { width: 1000, height: 777, durationSeconds: 3.97, posterUrl: '/cover', previewVideoUrl: '/play' },
    sourceSnapshot: { modelRef: 'custom:model:x', parameters: {
      prompt: '原始输入', mode: 'full', ratio: '3:2', resolution: '720p', durationSeconds: 4, generateAudio: false,
      firstFrame: { assetId: 'start' }, lastFrame: { assetId: 'end' },
      references: [{ assetId: 'video', mediaType: 'video' }, { materialId: 'remote' }, { materialId: 'cert' },
        { assetId: 'audio', mediaType: 'audio' }, { assetId: 'gone' }],
      subjects: [{ name: '角色甲', images: [{ assetId: 'start' }, { assetId: 'end' }] }],
    } },
  };
  const api = createAssetManagementApi({ request: async (path, { method, body }) => {
    requests.push({ path, method, body });
    if (path.startsWith('/v1/asset-history?')) return { items: [video,
      { ...video, historyId: 'old', sourceSnapshot: { name: '旧结果' } },
      { mediaType: 'image', historyId: 'i', sourceSnapshot: { sceneKey: 'image.smart_upscale',
        parameters: { aspect_ratio: '3:2', size: '2K', n: 2, imageAssetIds: ['end', 'start', 'end'] } } },
    ] };
    return {
      assets: [{ assetId: 'end', available: true, originalUrl: '/end' },
        { assetId: 'start', available: true, originalUrl: '/start' },
        { assetId: 'gone', available: false },
        { assetId: 'audio', available: true, filename: '现场.wav', size: 1024, originalUrl: '/audio' },
        { assetId: 'video', available: true, originalUrl: '/raw', previewVideoUrl: '/video', posterUrl: '/poster' }],
      materials: [{ materialId: 'remote', available: true, previewUnavailable: true },
        { materialId: 'cert', available: true, contentType: 'video/mp4', originalUrl: '/cert' }],
    };
  } });
  const [item, old, image] = (await api.history.list()).items;
  assert.equal(requests.length, 1);
  const saved = item.historyDetail;
  assert.deepEqual([saved.modelRef, saved.refMode, saved.ratio, saved.duration, saved.resolution, saved.sound],
    ['custom:model:x', 'full', '3:2', 4, '720p', false]);
  assert.deepEqual([item.media.width, item.media.duration_ms, item.media.preview_url, item.media.poster_url],
    [1000, 3970, '/play', '/cover']);
  assert.equal(old.historyDetail.duration, undefined);
  assert.equal(old.historyDetail.resolution, undefined);
  const files = await api.history.references(item);
  assert.deepEqual(requests[1], { path: '/v1/assets/resolve', method: 'POST',
    body: { historyId: 'h', assetIds: ['start', 'end', 'video', 'audio', 'gone'], materialIds: ['remote', 'cert'] } });
  assert.deepEqual([files.firstFrame, files.lastFrame], ['/start', '/end']);
  assert.deepEqual(files.refVideos.map(x => x.videoUrl), ['/video', '/cert']);
  assert.equal(files.refAudios[0].filename, '现场.wav');
  assert.deepEqual(files.refImages.map(ref => [ref.name, ref.url]), [['角色甲', '/start'], ['角色甲', '/end']]);
  const photo = image.historyDetail;
  assert.deepEqual([photo.sceneKey, photo.resolution, photo.ratio, photo.count], ['image.smart_upscale', '2K', '3:2', 2]);
  assert.deepEqual((await api.history.references(image)).refImages.map(ref => ref.url), ['/end', '/start', '/end']);
  assert.equal(requests[2].body.historyId, 'i');
});

test('回收站只接受整批同步回执，数量不符或丢失时保留原请求号，成功后新建身份', async () => {
  const calls = [];
  const api = createAssetManagementApi({
    getWriteScope: () => 'owner',
    request: async (path, { method, body }) => {
      assert.equal(method, 'POST');
      calls.push({ path, body });
      if (calls.length === 1) throw new TypeError('响应丢失');
      if (calls.length === 2) return { operation_id: 'unexpected' };
      if (calls.length === 3) return { purgedBatchCount: 1 };
      return { purgedBatchCount: body.batchIds?.length ?? 0 };
    },
  });
  const purge = () => api.recycle.purge(['first', 'second']);
  await assert.rejects(purge(), /响应丢失/);
  await assert.rejects(purge(), /未确认/);
  await assert.rejects(purge(), /未确认/);
  assert.deepEqual(await purge(), { purgedBatchCount: 2 });
  assert.ok(calls[0].body.requestId);
  for (const call of calls) assert.deepEqual(call, {
    path: '/v1/recycle-bin/purges', body: { requestId: calls[0].body.requestId, batchIds: ['first', 'second'] },
  });
  assert.deepEqual(await api.recycle.purge(['first']), { purgedBatchCount: 1 });
  assert.deepEqual(await api.recycle.empty(), { purgedBatchCount: 0 });
  assert.deepEqual(await api.recycle.empty(), { purgedBatchCount: 0 });
  for (const { path, body } of calls.slice(-2)) {
    assert.equal(path, '/v1/recycle-bin/empty');
    assert.deepEqual(Object.keys(body), ['requestId']);
  }
  assert.equal(new Set(calls.map(call => call.body.requestId)).size, 4);
});
