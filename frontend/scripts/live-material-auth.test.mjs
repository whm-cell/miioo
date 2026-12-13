import assert from 'node:assert/strict';
import test from 'node:test';
import { mockFetch } from './lib/mio-contract-harness.mjs';

const {
  apiCreateLiveMaterialAuthSession, apiGetLiveMaterialAuthSessionStatus, apiRefreshLiveMaterialAuthSession,
} = await import('../src/api/liveMaterials.js');
const message = '当前账号尚不可用于真人认证';

for (const status of [400, 403, 503]) {
  test('认证失败保留 Mio 错误包装 ' + status, async () => {
    mockFetch([() => Response.json({ error: { code: 'MATERIAL_UNAVAILABLE', message, requestId: 'offline' } }, { status })]);
    await assert.rejects(apiCreateLiveMaterialAuthSession(), { status, message, code: 'MATERIAL_UNAVAILABLE', requestId: 'offline' });
  });
}

test('空错误响应仍返回 HTTP 错误', async () => {
  mockFetch([() => new Response(null, { status: 502 })]);
  await assert.rejects(apiCreateLiveMaterialAuthSession(), { status: 502, message: '请求失败（502）' });
});

test('创建、读取和复核认证会话只透传字符串或空的错误说明', async () => {
  const sessionId = '22222222-2222-4222-8222-222222222222';
  const session = {
    sessionId, expiresAt: '2099-12-31T00:00:00Z', state: 'failed', pollAfterMs: 0, errorCode: 'UPSTREAM_REJECTED',
  };
  mockFetch([
    () => Response.json({ ...session, errorMessage: message }, { status: 202 }),
    { ...session, state: 'unknown', errorMessage: message },
    { ...session, errorMessage: null },
    session,
    { ...session, errorMessage: { message } },
  ]);
  const failed = await apiCreateLiveMaterialAuthSession();
  assert.equal(failed.errorCode, session.errorCode);
  assert.equal(failed.errorMessage, message);
  assert.equal((await apiGetLiveMaterialAuthSessionStatus(sessionId)).errorMessage, message);
  assert.equal((await apiRefreshLiveMaterialAuthSession(sessionId)).errorMessage, null);
  assert.equal((await apiGetLiveMaterialAuthSessionStatus(sessionId)).errorMessage, null);
  await assert.rejects(apiGetLiveMaterialAuthSessionStatus(sessionId), /认证会话响应格式无效/);
});

test('认证成功只接受该会话的公开应用 launch 地址', async () => {
  const sessionId = '22222222-2222-4222-8222-222222222222';
  const session = { sessionId, expiresAt: '2099-12-31T00:00:00Z', state: 'pending', pollAfterMs: 3000, errorCode: null };
  const launchUrl = 'https://tunnel.invalid/api/v1/materials/auth-sessions/' + sessionId + '/launch';
  mockFetch([{ ...session, launchUrl }, { ...session, launchUrl: 'https://other.invalid/launch' }, { session_id: sessionId }]);
  assert.equal((await apiCreateLiveMaterialAuthSession()).launchUrl, launchUrl);
  await assert.rejects(apiCreateLiveMaterialAuthSession(), /地址无效/);
  await assert.rejects(apiCreateLiveMaterialAuthSession(), /编号/);
});
