import assert from 'node:assert/strict';
import test from 'node:test';
import { deferred, mockFetch, request } from './lib/mio-contract-harness.mjs';

const auth = await import('../src/api/auth.js');
const account = { userId: 'first', sessionId: 'session-before' };

for (const name of ['apiPollWechatQrCodeStatus', 'apiConfirmWechatLogin', 'apiCompleteWechatCallback']) {
  for (const reason of ['关闭', '换账号', '有效']) {
    test(name + '：' + reason + '时隔离旧流程', async () => {
      request.setAuthSession(account);
      const response = deferred();
      const sent = deferred();
      const calls = mockFetch([() => { sent.resolve(); return response.promise; }]);
      let current = true;
      const input = name === 'apiPollWechatQrCodeStatus' ? 'test' : { session_id: 'test', code: 'test', state: 'test' };
      const pending = auth[name](input, { isCurrent: () => current });
      await sent.promise;
      if (reason === '关闭') current = false;
      if (reason === '换账号') request.setAuthSession({ userId: 'next', sessionId: 'session-next' });
      response.resolve(Response.json({ status: 'confirmed' }));
      if (reason === '有效') {
        assert.deepEqual(await pending, { status: 'confirmed' });
        assert.equal(request.getAuthSessionUserId(), account.userId);
      } else {
        await assert.rejects(pending, { name: 'AbortError' });
      }
      assert.equal(calls.length, 1);
      assert.equal(calls[0].options.headers.has('Authorization'), false);
    });
  }
}
