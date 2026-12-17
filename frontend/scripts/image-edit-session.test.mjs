import test from 'node:test';
import assert from 'node:assert/strict';
import { deferred, mockFetch, request } from './lib/mio-contract-harness.mjs';

const { apiResolveImageEdit } = await import('../src/api/ImageEdit.js');
const { imageEditSessionCheck } = await import('../src/api/ImageEditSession.js');
const jobId = 'a0000000-0000-4000-8000-000000000001';
const assetId = 'a0000000-0000-4000-8000-000000000002';
let epoch = 0;
function session(owner = 'editor') { request.setAuthSession({ userId: owner, sessionId: String(++epoch) }); }
test.beforeEach(() => session());

test('真实会话检查拒绝退出后重新登录，不发任务或资产请求', async () => {
  const calls = mockFetch([]);
  const checkSession = imageEditSessionCheck();
  session();
  await assert.rejects(apiResolveImageEdit({ jobId, status: 'accepted' }, 'inpaint', { checkSession }), { name: 'AbortError' });
  assert.equal(calls.length, 0);
});

test('普通局部重绘失败优先显示任务公开说明，缺少说明时按码或编辑上下文提示', async () => {
  const code = 'IMAGE_INPUT_INVALID';
  const calls = mockFetch([]);
  for (const [errorCode, errorMessage, message] of [
    [code, '请上传 PNG 格式的蒙版', '请上传 PNG 格式的蒙版'],
    [code, code, '图片参数无效，请检查输入后重试'],
    [code, 'SAFETY_BLOCKED', 'SAFETY_BLOCKED'],
    ['UNKNOWN_EDIT_FAILURE', null, '编辑结束，未返回图片资产'],
  ]) {
    await assert.rejects(apiResolveImageEdit({ jobId, status: 'rejected', errorCode, errorMessage }, 'inpaint'),
      { code: errorCode, message, terminal: true });
  }
  assert.equal(calls.length, 0);
});

test('任务读取中更换登录会话，取消等待且不读取最终资产', async () => {
  const read = deferred();
  const calls = mockFetch([() => read.promise]);
  const pending = apiResolveImageEdit({ jobId, status: 'accepted' }, 'inpaint');
  await new Promise(resolve => setTimeout(resolve, 3100));
  session('other');
  read.resolve(Response.json({ jobId, status: 'completed', outputs: [{ index: 0, assetId }] }));
  await assert.rejects(pending, { name: 'AbortError' });
  assert.deepEqual(calls.map(call => call.url), ['/api/v1/compute/images/' + jobId]);
});

test('会话有效且任务已就绪时按真实资产 ID 重签，缺资产保留原任务', async () => {
  const calls = mockFetch([{ assets: [{ assetId, available: true, originalUrl: 'https://cos.test/result' }], materials: [] }]);
  const result = await apiResolveImageEdit({ jobId, status: 'completed', outputs: [{ index: 0, assetId }] }, 'inpaint');
  assert.equal(result.asset_id, assetId);
  assert.deepEqual(JSON.parse(calls[0].options.body).assetIds, [assetId]);
  await assert.rejects(apiResolveImageEdit({ jobId, status: 'completed', outputs: [] }, 'inpaint'), error => !error.terminal);
  await assert.rejects(apiResolveImageEdit({ jobId, status: 'failed' }, 'inpaint'), error => error.terminal === true);
});
