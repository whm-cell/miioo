import test from 'node:test';
import assert from 'node:assert/strict';
import { hookFixture } from './lib/workbench-hook-harness.mjs';
import { getCanvasFailureReason } from '../src/components/canvas/CanvasFailureFeedback.js';
import { createCanvasSaveSession } from '../src/components/canvas/CanvasSaveSession.js';

test('中文原因保留，底层异常和超限转换为中文', () => {
  assert.equal(getCanvasFailureReason(new Error('画布文件超过100MB，无法导出')), '画布文件超过100MB，无法导出');
  assert.match(getCanvasFailureReason(new Error('Failed to fetch')), /网络/);
  assert.match(getCanvasFailureReason(new Error('opaque')), /未知错误/);
  assert.match(getCanvasFailureReason({ status: 413 }), /大小/);
});

test('本地文档大小检查与服务端 PATCH 413 都标记 document，节点 413 单独提供具名下载提示', async () => {
  const errors = [];
  const session = createCanvasSaveSession(async () => { throw Object.assign(new Error('请求过大'), { status: 413 }); });
  for (const content of ['文'.repeat(700000), '小文档']) {
    await assert.rejects(session.save('a', 1, { content }), (error) => {
      errors.push(error);
      return error.status === 413 && error.saveScope === 'document';
    });
  }
  const messages = [];
  const fixture = await hookFixture('../../src/components/canvas/UseCanvasFileActions.js', 'useCanvasFileActions', {
    useLayoutEffect: (fn) => fn(), getAuthRequestSignal: (signal) => signal, getAuthSessionGeneration: () => 0,
    showGlobalToast: (...args) => messages.push(args), getCanvasFailureReason,
  });
  const actions = fixture.render({ canvasId: 'a' });
  for (const error of [...errors, { status: 413 }]) {
    actions.reportSaveError(error);
    assert.match(messages.at(-1)[0], /2 MiB/);
  }
  actions.reportSaveError({ status: 413, saveScope: 'node-result', nodeId: 'a', nodeLabel: '独白' });
  assert.match(messages.at(-1)[0], /独白.*256 KiB/);
  assert.ok(messages.every(([, type, options]) => type === 'error' && options.action.label === '下载画布'));
  fixture.unmount();
});

test('409 救稿动作读取最新节点，切换画布后不再使用旧动作', async () => {
  const messages = [], exported = [];
  const effects = [];
  const fixture = await hookFixture('../../src/components/canvas/UseCanvasFileActions.js', 'useCanvasFileActions', {
    useLayoutEffect: (fn) => effects.push(fn), getAuthRequestSignal: (signal) => signal, getAuthSessionGeneration: () => 0,
    showGlobalToast: (...args) => messages.push(args), getCanvasFailureReason,
    serializeCanvasFile: async (nodes) => { exported.push(nodes); throw new Error('本地素材读取失败'); },
  });
  const render = (nodes) => {
    const result = fixture.render({ nodes, getNodes: () => nodes, name: '测试', canvasId: 'a' });
    effects.splice(0).forEach((callback) => callback());
    return result;
  };
  const first = render(['旧内容']);
  first.reportSaveError({ status: 409, code: 'REVISION_CONFLICT' });
  const action = messages.at(-1)[2].action;
  assert.equal(action.label, '下载画布');
  render(['新内容']);
  await action.onClick();
  assert.deepEqual(exported, [['新内容']]);
  assert.equal(messages.at(-1)[0], '本地素材读取失败');
  fixture.unmount();
  await action.onClick();
  assert.equal(exported.length, 1);
});
