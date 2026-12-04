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
  assert.deepEqual(await prepareImageEditDestination('creation:owner:editor:old'), { kind: 'creation' });
  assert.deepEqual(await prepareImageEditDestination('subject:project:target'), { kind: 'subject', project_id: 'project', targetId: 'target' });
  assert.deepEqual(await prepareImageEditDestination('storyboard:project:target'), { kind: 'storyboard', project_id: 'project', targetId: 'target' });
  await assert.rejects(prepareImageEditDestination('storyboard:project:null'), /缺少原图片/);
});

test('分镜绑定传已登记资产编号，临时读取地址不会流入候选请求', async () => {
  const calls = mockFetch([{ id: id(5), asset_id: id(2) }]);
  const destination = await prepareImageEditDestination('storyboard:project:target');
  await bindImageEditResult({ asset_id: id(2), original_url: 'https://cos.test/temporary', edit_mode: 'crop', source_asset_id: id(1) }, destination);
  assert.equal(JSON.parse(calls[0].options.body).asset_id, id(2));
  assert.doesNotMatch(calls[0].options.body, /https:|\burl\b/);
});
