import { offlineSession } from './lib/mio-offline-session.mjs';
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { createTestViteServer } from './lib/create-test-vite-server.mjs';

const server = await createTestViteServer({
  server: { middlewareMode: true, hmr: false, ws: false, watch: null },
  optimizeDeps: { noDiscovery: true, include: [] }, appType: 'custom',
});
after(() => server.close());
const api = await server.ssrLoadModule('/src/api/liveMaterials.js');
const { setAuthSession } = await server.ssrLoadModule('/src/api/request.js');
const detail = '请前往请求接口所使用的 API Key 编辑页面，设置只用供应商，素材库使用请看文档 https://docs.onelinkai.cloud/8655248m0';

// 使用真实 V1 认证会话、写入记录和错误解析链，仅拦截网络。
function authResponse(t, response) {
  offlineSession(t, setAuthSession, async (url, options) => {
    assert.equal(url, '/api/v1/materials/auth-sessions');
    assert.equal(options.method, 'POST');
    assert.ok(JSON.parse(options.body).requestId);
    return response;
  });
}

for (const status of [400, 403, 500]) {
  test(`认证失败 ${status} 保留后端说明和文档地址`, async t => {
    const code = 'UPSTREAM_REJECTED';
    authResponse(t, Response.json({ error: { code, message: detail, requestId: 'test-request' } }, { status }));
    await assert.rejects(api.apiCreateLiveMaterialAuthSession({ source: 'assets' }), error => {
      assert.equal(error.status, status);
      assert.equal(error.code, code);
      assert.equal(error.requestId, 'test-request');
      assert.equal(error.isFallbackMessage, false);
      assert.equal(error.message, detail);
      return true;
    });
  });
}

test('空错误响应保留兜底信息，不伪造后端说明', async t => {
  authResponse(t, new Response('', { status: 502 }));
  await assert.rejects(api.apiCreateLiveMaterialAuthSession(), error => {
    assert.equal(error.status, 502);
    assert.equal(error.isFallbackMessage, true);
    assert.equal(error.detail, '');
    assert.equal(error.message, '请求失败（502）');
    return true;
  });
});

test('认证成功正常返回会话', async t => {
  const session = { sessionId: 'test-session', launchUrl: 'https://example.test/auth', state: 'pending' };
  authResponse(t, Response.json(session));
  assert.deepEqual(await api.apiCreateLiveMaterialAuthSession({ source: 'creation' }), {
    ...session, session_id: session.sessionId, launch_url: session.launchUrl,
  });
});
