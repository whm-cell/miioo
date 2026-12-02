import test from 'node:test';
import assert from 'node:assert/strict';
import { mockFetch } from './lib/mio-contract-harness.mjs';

const {
  apiUpdateCanvasDocument, apiGetCanvasExecution, apiListCanvasExecutions,
  apiCreateCanvasDocument, apiArchiveCanvasDocument, apiImportSharedCanvas, completeCanvasOperation,
} = await import('../src/api/canvas.js');
const id = (n) => `70000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const body = (request) => JSON.parse(request.options.body);

test('v1 画布写入只发送声明字段，版本 0 与请求 ID 保留', async () => {
  const requests = mockFetch([{ canvasId: id(2), revision: 0 }, { id: id(2), revision: 1 }, { id: id(2), archivedAt: 'now' }]);
  await apiCreateCanvasDocument({ requestId: id(3), projectId: id(1), title: '画布', status: 'active' });
  await apiUpdateCanvasDocument(id(2), { requestId: id(3), baseRevision: 0, title: '画布2', projectId: id(1) });
  await apiArchiveCanvasDocument(id(2), { requestId: id(3) });
  assert.deepEqual(requests.map(body), [
    { requestId: id(3), projectId: id(1), title: '画布' }, { requestId: id(3), baseRevision: 0, title: '画布2' }, { requestId: id(3) },
  ]);
  assert.deepEqual(requests.map((request) => request.options.method), ['POST', 'PATCH', 'DELETE']);
});

test('服务端回传错误码、正文和请求编号，读取使用原 ID，不产生自动写入', async () => {
  const calls = mockFetch([
    { items: [], nextCursor: 'opaque' },
    () => Response.json({ error: { code: 'EXECUTION_NOT_FOUND', message: '执行不存在', requestId: 'server' } }, { status: 404 }),
  ]);
  assert.equal((await apiListCanvasExecutions(id(2), { limit: 100, cursor: 'a+b?c' })).nextCursor, 'opaque');
  await assert.rejects(apiGetCanvasExecution(id(2), id(4)), { code: 'EXECUTION_NOT_FOUND', status: 404, requestId: 'server' });
  assert.equal(calls[0].url, `/api/v1/canvases/${id(2)}/executions?limit=100&cursor=a%2Bb%3Fc`);
  assert.equal(calls[1].url, `/api/v1/canvases/${id(2)}/executions/${id(4)}`);
  assert.ok(calls.every((call) => !call.options.method));
});

test('已登录分享克隆受理后读取操作状态，失败时呈现后端原因', async () => {
  const token = 'a'.repeat(43);
  const calls = mockFetch([{ operationId: id(4) }, { operationId: id(4), status: 'failed', errorCode: 'SHARE_NOT_FOUND' }]);
  await assert.rejects(completeCanvasOperation(new Map(), token, (requestId) => apiImportSharedCanvas(token, { requestId })), { code: 'SHARE_NOT_FOUND' });
  assert.equal(calls[0].url, `/api/v1/canvas-shares/${token}/imports`);
  assert.equal(calls[0].options.credentials, 'include');
  assert.match(body(calls[0]).requestId, /^[0-9a-f]{8}-/);
  assert.equal(calls[1].url, `/api/v1/canvas-operations/${id(4)}`);
});
