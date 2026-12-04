import assert from 'node:assert/strict';
import test from 'node:test';
import { prepareScriptChat, hasActiveScriptTurn } from '../src/components/script/PrepareScriptChat.js';
const busy = { script: { active_turn_id: 'old' }, active_turn: { status: 'running' } };
test('空闲工作区只读取，不停止任务', async () => {
  let stops = 0;
  await prepareScriptChat({ readWorkspace: async () => ({}), interrupt: async () => stops++, isCurrent: () => true });
  assert.equal(stops, 0);
});
test('旧任务停止并补读确认后才允许继续', async () => {
  const calls = []; let reads = 0;
  await prepareScriptChat({ readWorkspace: async () => { calls.push('read'); return reads++ ? {} : busy; }, interrupt: async () => calls.push('stop'), isCurrent: () => true });
  assert.deepEqual(calls, ['read', 'stop', 'read']);
});
test('停止失败阻止发送', async () => {
  await assert.rejects(prepareScriptChat({ readWorkspace: async () => busy, interrupt: async () => { throw new Error('停止失败'); }, isCurrent: () => true }), /停止失败/);
});
test('停止响应成功但任务仍活跃时阻止发送', async () => {
  await assert.rejects(prepareScriptChat({ readWorkspace: async () => busy, interrupt: async () => ({}), isCurrent: () => true }), /尚未停止/);
});
test('读取失败时不尝试停止或发送', async () => {
  let stops = 0;
  await assert.rejects(prepareScriptChat({ readWorkspace: async () => { throw new Error('断网'); }, interrupt: async () => stops++, isCurrent: () => true }), /断网/);
  assert.equal(stops, 0);
});
test('等待期间取消或切换项目后不再停止任务', async () => {
  let active = true, stops = 0;
  await assert.rejects(prepareScriptChat({ readWorkspace: async () => { active = false; return busy; }, interrupt: async () => stops++, isCurrent: () => active }), { name: 'AbortError' });
  assert.equal(stops, 0);
});
test('终态摘要不误判为运行中，兼容仅有任务编号', () => {
  assert.equal(hasActiveScriptTurn({ active_turn: { status: 'interrupted' } }), false);
  assert.equal(hasActiveScriptTurn({ script: { active_turn_id: 'old' } }), true);
});

const { readFileSync } = await import('node:fs');
test('在途对话保留输入并把主按钮交给显式停止操作', () => {
  const input = readFileSync(new URL('../src/components/script/InputCard.jsx', import.meta.url), 'utf8');
  assert.match(input, /onClick=\{turnActive \? handleStop : handleSend\}/);
  assert.match(input, /if \(disabled \|\| turnActive \|\| !hasText/);
});
