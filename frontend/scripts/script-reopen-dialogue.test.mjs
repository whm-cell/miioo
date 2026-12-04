import assert from 'node:assert/strict';
import test from 'node:test';
import { mockFetch } from './lib/mio-contract-harness.mjs';
const { apiReopenScriptDialogue } = await import('../src/api/subject.js');

const projectId = '22222222-2222-4222-8222-222222222222';
const requestId = '11111111-1111-4111-8111-111111111111';

test('reopen 请求精确携带工作区 baseRevision 与稳定请求编号', async () => {
  const calls = mockFetch([{ stage: 'dialogue', revision: 12, text: '保留正文', conversationId: null }]);
  assert.equal((await apiReopenScriptDialogue(projectId, { baseRevision: 11, requestId })).revision, 12);
  assert.equal(calls[0].url, `/api/v1/drama-projects/${projectId}/script/reopen`);
  assert.deepEqual(JSON.parse(calls[0].options.body), { baseRevision: 11, requestId });
});
