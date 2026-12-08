import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { mockFetch, request } from './lib/mio-contract-harness.mjs';
import { assertImageReferenceUrls, buildImageReferences, getImageReferenceUrl, resolveImageReference } from '../src/api/ImageReferences.js';
const id = '11111111-1111-4111-8111-111111111111';
const uploaded = { uploaded_url: '/uploads/original.png', asset_id: id };

test('真实资产只提交身份，临时预览不会发送；原图优先', async () => {
 const result = await buildImageReferences([{ asset_id: id, url: 'blob:preview' }], { upload() { throw Error('不应上传'); } });
 assert.deepEqual(result, { reference_images: [], attachments: [{asset_id:id,asset_type:'image',role:'reference'}] });
 assert.equal(getImageReferenceUrl({original_url:'/original.png',url:'/thumb.png'}),'/original.png');
});
test('本地文件和临时地址先上传并保留绑定；同图去重', async () => {
 let uploads = 0;
 const options = { upload: async (file) => { assert.ok(file instanceof File); uploads++; return uploaded; }, fetchLocal: async () => new Response(new Blob(['png'],{type:'image/png'})) };
 const result = await buildImageReferences([{url:'blob:one'},{url:'blob:one'}],options);
 assert.equal(uploads,1); assert.deepEqual(result.reference_images,['/uploads/original.png']); assert.equal(result.attachments[0].asset_id,id);
 await resolveImageReference(new File(['x'],'x.png',{type:'image/png'}),options);
 assert.equal(uploads,2);
});
test('失败、无资产编号、无地址、本地伪地址、上传中均拒绝', async () => {
 for (const ref of [{url:'file:/a'}, {url:'filesystem:a'}, {url:'local-a'}, {}, {url:'blob:x',uploadStatus:'uploading'}, {url:'blob:x',uploadStatus:'error'}]) {
  await assert.rejects(resolveImageReference(ref,{upload:async()=>uploaded}));
 }
 for (const result of [{}, {uploaded_url:'/uploads/x'}, {asset_id:id,uploaded_url:'blob:x'}]) {
  await assert.rejects(resolveImageReference(new File(['x'],'x.png'),{upload:async()=>result}));
 }
 await assert.rejects(resolveImageReference(new File(['x'],'x.png'),{upload:async()=>{throw Error('上传失败');}}),/上传失败/);
});
test('多图顺序、去重和取消',async()=>{
 const result=await buildImageReferences([{url:'/a.png'},{url:'/b.png'},{url:'/a.png'}],{});
 assert.deepEqual(result.reference_images,['/a.png','/b.png']);
 const controller=new AbortController(); controller.abort();
 await assert.rejects(resolveImageReference({url:'/a.png'},{signal:controller.signal}),{name:'AbortError'});
});
test('接口防线拒绝临时地址，主体兼容真实资产编号',()=>{
 for (const url of ['blob:x','data:image/png,x','file:/x','filesystem:x','local-x','local_x','//host/x','']) assert.throws(()=>assertImageReferenceUrls([url]));
 assertImageReferenceUrls(['/uploads/x','https://cdn.test/x']);
 assertImageReferenceUrls([id],{allowAssetIds:true});
});
const { prepareWorkbenchReferences } = await import('../src/api/WorkbenchReferences.js');
const { apiSubmitWorkbenchImage, readWorkbenchJob, waitForWorkbenchJob } = await import('../src/api/creation.js');
const { imageCapabilities, imagePayloadParameters } = await import('../src/utils/WorkbenchParameters.js');
const id2 = '22222222-2222-4222-8222-222222222222';
const owner = { userId: 'image-user', sessionId: 'image-test' };
const file = new File(['png'], 'frame.png');
const imageSpec = imageCapabilities({ image: {
  parameters: { allowedAspectRatios: ['1:1'], allowedSizes: ['1024x1024'], defaultSize: null, maxN: 4, maxReferenceImages: 2 },
  adaptation: { metadata: { image: { modes: ['generate'], async: { operations: ['generate'], maxQueries: 30, maxAgeSeconds: 900 } } } },
} });
async function sendWorkbenchImage(entries) {
  const uploaded = await prepareWorkbenchReferences('image', entries);
  return apiSubmitWorkbenchImage({
    requestId: id2, modelRef: 'one-image',
    parameters: imagePayloadParameters({ prompt: '参考图', n: 4, imageAssetIds: uploaded.map(item => item.assetId) }, imageSpec),
  });
}

test('工作台上传失败不得创建任务', async () => {
  request.setAuthSession(owner);
  const calls = mockFetch([{ assetId: id, uploadUrl: 'https://cos.test/put', uploadHeaders: {} },
    () => new Response('', { status: 500 })]);
  await assert.rejects(sendWorkbenchImage([{ file, mediaType: 'image' }]), /文件上传失败/);
  assert.deepEqual(calls.map(call => call.url), ['/api/v1/assets/uploads', 'https://cos.test/put']);
});

test('图片原件与临时预览独立，直连请求保留资产、顺序及份数', async () => {
  request.setAuthSession(owner);
  const calls = mockFetch([{ assetId: id2, uploadUrl: 'https://cos.test/put', uploadHeaders: {} },
    () => new Response(''), { assetId: id2, status: 'ready' }, { jobId: id, status: 'accepted' }]);
  await sendWorkbenchImage([
    { assetId: id, mediaType: 'image', originalUrl: 'https://cos.test/original', url: 'blob:local' },
    { file, mediaType: 'image' },
  ]);
  assert.deepEqual(JSON.parse(calls.at(-1).options.body), {
    requestId: id2, modelRef: 'one-image', parameters: { prompt: '参考图', n: 4, imageAssetIds: [id, id2] },
  });
  assert.equal(calls.at(-1).url, '/api/v1/compute/images');
});

test('分镜旧接口在网络请求前拒绝本地地址', async () => {
 for (const [path, name, start] of [
  ['storyboard.js','apiGenerateStoryboardImage','export async function apiGenerateStoryboardImage'],
 ]) {
  const source=readFileSync(new URL('../src/api/'+path,import.meta.url),'utf8');
  const offset=source.indexOf(start);
  const end=source.indexOf('\nexport ',offset+1);
  const body=source.slice(offset,end<0?undefined:end).replace(/^export /,'');
  let calls=0;
  const fn=runInNewContext(body+'\n'+name,{assertImageReferenceUrls, normalizeStoryboardImageSize:v=>v, BASE:'https://test.invalid',authFetch:async()=>{calls++;throw Error('网络已调用');}});
  await assert.rejects(fn('project','item',{reference_images:['blob:local']}),/参考图/);
  assert.equal(calls,0);
  await assert.rejects(fn('project','item',{reference_images:['/uploads/a.png']}),/网络已调用/);
  assert.equal(calls,1);
 }
});

test('主体生成仅使用已保存参考图，临时原件不能作为生成参数', async () => {
  const { apiGenerateSubjectImage, apiBindSubjectReferenceImages } = await import('../src/api/subject.js');
  const calls = mockFetch([{ id: id2, state: 'pending' }]);
  assert.throws(() => apiBindSubjectReferenceImages(id, id2, { baseRevision: 1, assetIds: ['blob:local'] }), /编号无效/);
  await apiGenerateSubjectImage(id, id2, { requestId: id, baseRevision: 1, modelRef: 'onelink:model:fixture',
    reference_images: ['blob:local'], parameters: { size: '1024x1024' } });
  assert.deepEqual(JSON.parse(calls[0].options.body), {
    requestId: id, baseRevision: 1, modelRef: 'onelink:model:fixture', parameters: { size: '1024x1024' },
  });
});

test('图片同任务轮询保持原始输出序号和永久资产编号', async () => {
  request.setAuthSession(owner);
  const accepted = { jobId: id, status: 'accepted', requestedCount: 3 };
  const completed = { jobId: id, status: 'partial', requestedCount: 3, outputs: [{ index: 0, assetId: id }, { index: 2, assetId: id2 }] };
  const calls = mockFetch([completed]);
  const result = await waitForWorkbenchJob('image', accepted, { intervalMs: 0 });
  assert.deepEqual(result.outputs, completed.outputs);
  assert.equal(result.id, readWorkbenchJob('image', accepted).id);
  assert.deepEqual(calls.map(call => [call.options.method ?? 'GET', call.url]), [['GET', '/api/v1/compute/images/' + id]]);
});
