import assert from 'node:assert/strict';
import test from 'node:test';
import { deferred } from './lib/mio-contract-harness.mjs';
import { flush, hookFixture } from './lib/workbench-hook-harness.mjs';

async function setup(overrides = {}) {
  let generation = 1;
  const opened = [], feedback = [];
  const hook = await hookFixture('../../src/components/canvas/UseCanvasProjects.js', 'useCanvasProjects', {
    getAuthSessionGeneration: () => generation, getToken: () => true,
    apiListCanvasProjects: async () => [], apiGetCanvasProjectEntry: async () => 'canvas-a',
    apiUpdateCanvasProject: async (id, { name }) => ({ id, name }), apiArchiveCanvasProject: async () => ({ id: 'p' }),
    showGlobalToast: (...args) => feedback.push(args), ...overrides,
  });
  const props = { active: true, isLoggedIn: true, onLogin() {}, onOpen: (id) => opened.push(id) };
  hook.render(props);
  await flush();
  return { render: () => hook.render(props), opened, feedback, unmount: hook.unmount, change: () => { generation += 1; } };
}

test('创建项目防并发，按正式 firstCanvasId 导航', async () => {
  const response = deferred(), calls = [];
  const app = await setup({ apiCreateCanvasProject: (input) => { calls.push(input); return response.promise; } });
  const instance = app.render();
  const first = instance.create();
  await instance.create();
  response.resolve({ projectId: 'p', firstCanvasId: 'canvas-first' });
  await first;
  assert.equal(calls.length, 1);
  assert.deepEqual(app.opened, ['canvas-first']);
  app.unmount();
});

test('离开或换账号后忽略迟到的创建回执', async () => {
  const response = deferred();
  const app = await setup({ apiCreateCanvasProject: () => response.promise });
  const first = app.render().create();
  app.change();
  response.resolve({ projectId: 'p', firstCanvasId: 'canvas-first' });
  await first;
  assert.deepEqual(app.opened, []);
  app.unmount();
});

test('复制已完成后补读列表失败仅提示列表刷新，不能误报复制失败', async () => {
  let submissions = 0;
  const app = await setup({
    apiCopyCanvasProject: async () => { submissions += 1; return { operationId: 'operation' }; },
    completeCanvasOperation: async (_pending, _key, start) => {
      assert.deepEqual(await start('request'), { operationId: 'operation' });
      return { projectId: 'copied', canvasId: 'canvas-copied' };
    },
    apiGetCanvasProject: async () => { throw new Error('read failed'); },
  });
  await app.render().copy({ id: 'source' });
  assert.equal(submissions, 1);
  assert.deepEqual(app.feedback.map(([message]) => message), ['项目已复制', '复制已完成，项目列表更新失败，请刷新列表']);
  app.unmount();
});
