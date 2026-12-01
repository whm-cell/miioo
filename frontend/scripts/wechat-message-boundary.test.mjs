import assert from 'node:assert/strict';
import test from 'node:test';
import { mockFetch, request } from './lib/mio-contract-harness.mjs';
import { createWechatCallbackNotice, isCurrentWechatNotice } from '../src/utils/WechatCallbackMessage.js';
test('通知白名单去掉所有凭证和后端文案', () => {
  assert.deepEqual(createWechatCallbackNotice({ session_id: 'current', status: 'confirmed', access_token: 'test', refresh_token: 'test', bind_token: 'test', message: 'private' }), { type: 'wechat-callback-complete', payload: { session_id: 'current', status: 'confirmed' } });
  assert.equal(createWechatCallbackNotice({ status: 'confirmed' }), null);
  assert.equal(createWechatCallbackNotice({ session_id: 'current', status: 'error' }), null);
});
test('仅同源、当前iframe、当前会话的通知可唤醒轮询', () => {
  const source = {}, context = { origin: 'https://app.invalid', source, sessionId: 'current' };
  const event = { origin: context.origin, source, data: createWechatCallbackNotice({ session_id: 'current', status: 'confirmed' }) };
  assert.equal(isCurrentWechatNotice(event, context), true);
  for (const patch of [{ origin: 'https://other.invalid' }, { source: {} }, { source: null }, { data: createWechatCallbackNotice({ session_id: 'old', status: 'confirmed' }) }]) assert.equal(isCurrentWechatNotice({ ...event, ...patch }, context), false);
  assert.equal(isCurrentWechatNotice(event, { ...context, sessionId: '' }), false);
});
test('iframe 回调只转交结果，不写当前标签凭据', async () => {
  const { apiCompleteWechatCallback } = await import('../src/api/auth.js');
  const calls = mockFetch([{ status: 'confirmed', session_id: 'test', access_token: 'fixture-only' }]);
  const generation = request.getAuthSessionGeneration();
  const result = await apiCompleteWechatCallback({ code: 'test', state: 'test' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].options.credentials, 'include');
  assert.deepEqual(createWechatCallbackNotice(result), { type: 'wechat-callback-complete', payload: { session_id: 'test', status: 'confirmed' } });
  assert.equal(request.getAuthSessionGeneration(), generation);
  assert.equal(localStorage.getItem('token'), null);
});
