import assert from 'node:assert/strict';
import test from 'node:test';
import { mockFetch, request } from './lib/mio-contract-harness.mjs';

const { uploadImageEditFile, prepareImageEditDestination, bindImageEditResult } = await import('../src/api/ImageEditSave.js');
const id = n => `a0000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
test.before(() => request.setAuthSession({ userId: 'editor', sessionId: 'editor-session' }));

test('本地裁剪转 PNG 命名走直传，保存回执只有身份，结果打开时读原件', async () => {
  const png = new Blob(['PNG result for contract fixture']);
  const calls = mockFetch([{ assetId: id(2), uploadUrl: 'https://cos.test/put', uploadHeaders: { 'x-cos-acl': 'private' } },
    () => new Response(''), { assetId: id(2), status: 'ready', downloadUrl: 'https://cos.test/receipt' },
    { assetId: id(2), status: 'ready', downloadUrl: 'https://cos.test/fresh' }]);
  const receipt = await uploadImageEditFile(png, { sourceAssetId: id(1), editMode: 'crop' });
  assert.deepEqual(JSON.parse(calls[0].options.body), { filename: 'image-edit.png', contentType: 'image/png', size: png.size });
  assert.equal(calls[1].options.headers['x-cos-acl'], 'private');
  assert.deepEqual(receipt, { id: id(2), asset_id: id(2), edit_type: 'image_edit', edit_mode: 'crop', source_asset_id: id(1) });
  const destination = await prepareImageEditDestination('workbench:owner:editor:source', id(1));
  const saved = await bindImageEditResult(receipt, destination);
  assert.equal(saved.originalUrl, 'https://cos.test/fresh');
  assert.equal(saved.creationAssetId, id(2));
  assert.equal(saved.source_asset_id, id(1));
  assert.equal(calls[3].url, '/api/v1/assets/' + id(2));
  assert.equal(calls.length, 4, '独立创作不写分镜候选');
});

test('主体和分镜保留各自绑定目标，无法从旧创作或分镜编号冒充范围', async () => {
  const projectId = id(3), subjectId = id(4), shotId = id(5);
  const calls = mockFetch([{ revision: 7, items: [] }]);
  assert.deepEqual(await prepareImageEditDestination('creation:owner:editor:old'), { kind: 'creation' });
  assert.deepEqual(await prepareImageEditDestination(`subject:${projectId}:${subjectId}`), { kind: 'subject', project_id: projectId, targetId: subjectId });
  const { requestId, ...destination } = await prepareImageEditDestination(`storyboard:${projectId}:${shotId}`);
  assert.match(requestId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.deepEqual(destination, { kind: 'storyboard', project_id: projectId, targetId: shotId, baseRevision: 7 });
  await assert.rejects(prepareImageEditDestination(`storyboard:${projectId}:null`), /缺少原图片/);
  await assert.rejects(prepareImageEditDestination(`storyboard:${projectId}:target`), /漫剧资源编号无效/);
  assert.deepEqual(calls.map(call => [call.options.method ?? 'GET', call.url]), [
    ['GET', `/api/v1/drama-shots/${shotId}/candidates`],
  ]);
});

test('分镜绑定传已登记资产编号，临时读取地址不会流入候选请求', async () => {
  const projectId = id(3), shotId = id(5), assetId = id(2);
  const path = `/api/v1/drama-shots/${shotId}/candidates`;
  const calls = mockFetch([{ revision: 6, items: [] }, { id: id(6), shotId, assetId, revision: 7 }]);
  const destination = await prepareImageEditDestination(`storyboard:${projectId}:${shotId}`);
  const edited = await bindImageEditResult({ asset_id: assetId, original_url: 'https://cos.test/temporary', edit_mode: 'crop', source_asset_id: id(1) }, destination);
  assert.equal(edited.creationAssetId, assetId);
  assert.deepEqual(calls.map(call => [call.options.method ?? 'GET', call.url]), [['GET', path], ['POST', path]]);
  assert.deepEqual(JSON.parse(calls[1].options.body), { requestId: destination.requestId, baseRevision: 6, assetId, mediaType: 'image', source: 'project_upload' });
  assert.doesNotMatch(calls[1].options.body, /https:|\burl\b/);
});
