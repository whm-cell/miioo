import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { mockFetch } from './lib/mio-contract-harness.mjs';
const { apiReopenScriptDialogue } = await import('../src/api/subject.js');

const page = readFileSync(new URL('../src/pages/ScriptPage.jsx', import.meta.url), 'utf8');
const start = page.indexOf('  const handleBackToConversation =');
const handler = page.slice(start, page.indexOf('  const runStructureChange', start));
const projectId = '22222222-2222-4222-8222-222222222222';
const requestId = '11111111-1111-4111-8111-111111111111';
function fixture(stage, options = {}) {
  let running = false;
  const controller = new AbortController();
  const actions = [];
  const scope = {
    workspace: { stage, revision: 11, structure: { publishedData: {} } },
    projectId,
    apiReopenScriptDialogue: async (id, input) => { actions.push([id, input.baseRevision]); await options.pending; if (options.error) throw options.error; },
    readWorkspace: async () => { actions.push('read'); },
    showGlobalToast: message => actions.push(message),
    setScriptOutlineMode: mode => actions.push(mode),
    isCurrent: () => !controller.signal.aborted,
    run: async action => {
      if (running) return;
      running = true;
      try { await action(controller); } finally { running = false; }
    },
  };
  const back = new Function(...Object.keys(scope), `${handler}\nreturn handleBackToConversation;`)(...Object.values(scope));
  return { back, actions, controller };
}

test('已发布结构必须等待原项目按当前版本 reopen 才返回对话', async () => {
  let finish;
  const state = fixture('published', { pending: new Promise(resolve => { finish = resolve; }) });
  const pending = state.back();
  await state.back();
  assert.deepEqual(state.actions, [[projectId, 11]]);
  finish();
  await pending;
  assert.deepEqual(state.actions, [[projectId, 11], 'read', false]);
});

test('reopen 的冲突留在当前编排并报告服务端错误', async () => {
  const state = fixture('published', { error: new Error('版本不匹配') });
  await state.back();
  assert.deepEqual(state.actions, [[projectId, 11], '版本不匹配']);
});

test('未发布的已有解构只切换视图，保留对话和草稿', async () => {
  const state = fixture('structured');
  await state.back();
  assert.deepEqual(state.actions, [false]);
});

test('reopen 请求精确携带工作区 baseRevision 与稳定请求编号', async () => {
  const calls = mockFetch([{ stage: 'dialogue', revision: 12, text: '保留正文', conversationId: null }]);
  assert.equal((await apiReopenScriptDialogue(projectId, { baseRevision: 11, requestId })).revision, 12);
  assert.equal(calls[0].url, `/api/v1/drama-projects/${projectId}/script/reopen`);
  assert.deepEqual(JSON.parse(calls[0].options.body), { baseRevision: 11, requestId });
});
