import assert from 'node:assert/strict';
import test from 'node:test';
import { flush, hookFixture } from './lib/workbench-hook-harness.mjs';

const canvas = { id: 'canvas-1', projectId: 'project-1', title: '画布1', revision: 0 };
const second = { ...canvas, id: 'canvas-2', title: '画布2' };

async function fixture(overrides = {}, props = {}) {
  const navigation = [], feedback = [], calls = [];
  const host = await hookFixture('../../src/components/canvas/UseCanvasList.js', 'useCanvasList', {
    apiGetCanvasProject: async (id) => ({ id }),
    apiListCanvasDocuments: async ({ projectId, cursor }) => {
      calls.push(['list', projectId, cursor]);
      return cursor ? { items: [second] } : { items: [canvas], nextCursor: 'page-2' };
    },
    showGlobalToast: (...args) => feedback.push(args),
    ...overrides,
  });
  const options = { canvas, persistCanvas: async (retry) => { calls.push(['save', retry]); return true; },
    renameCurrent: async (title) => { calls.push(['renameCurrent', title]); return { revision: 1 }; },
    onSelectCanvas: (id) => navigation.push(id), onBackProjects: () => navigation.push('projects'), ...props };
  host.render(options);
  await flush();
  return { host, view: () => host.render(options), navigation, feedback, calls };
}

test('分页保持同项目画布顺序，创建先检查保存，再打开正式回执', async () => {
  const created = [];
  const ctx = await fixture({ apiCreateCanvasDocument: async (params) => { created.push(params); return { canvasId: 'canvas-3', title: '画布3' }; } });
  assert.deepEqual(ctx.view().items.map(({ id }) => id), ['canvas-1', 'canvas-2']);
  assert.equal(await ctx.view().create(), true);
  assert.deepEqual(ctx.calls, [['list', 'project-1', undefined], ['list', 'project-1', 'page-2'], ['save', true]]);
  assert.equal(created[0].title, '画布3');
  assert.equal(created[0].projectId, 'project-1');
  assert.match(created[0].requestId, /^[\da-f-]{36}$/);
  assert.deepEqual(ctx.navigation, ['canvas-3']);
  ctx.host.unmount();
});

test('同项目改名区分当前保存队列与目标文档版本，切换先确认保存', async () => {
  const updates = [];
  const ctx = await fixture({ apiGetCanvasDocument: async (id) => ({ id, revision: 0 }),
    apiUpdateCanvasDocument: async (id, patch) => { updates.push([id, patch]); return { revision: 1 }; } });
  assert.equal(await ctx.view().rename(canvas.id, '  当前  '), true);
  assert.equal(await ctx.view().rename(second.id, '  目标  '), true);
  assert.deepEqual(ctx.view().items.map(({ name, revision }) => [name, revision]), [['当前', 1], ['目标', 1]]);
  assert.equal(updates[0][0], second.id);
  assert.equal(updates[0][1].baseRevision, 0);
  await ctx.view().select(second.id);
  assert.deepEqual(ctx.calls.slice(-2), [['renameCurrent', '当前'], ['save', true]]);
  assert.deepEqual(ctx.navigation, [second.id]);
  ctx.host.unmount();
  const blocked = await fixture({}, { persistCanvas: async () => false });
  assert.equal(await blocked.view().select(second.id), false);
  assert.deepEqual(blocked.navigation, []);
  blocked.host.unmount();
});

test('画布副本按稳定操作查询完成后打开目标', async () => {
  const operations = [], submit = [];
  const ctx = await fixture({ apiDuplicateCanvasDocument: async (id, { requestId }) => { submit.push([id, requestId]); return { operationId: 'dup-op' }; },
    completeCanvasOperation: async (_pending, _scope, send) => {
      const accepted = await send('request-1');
      operations.push(accepted.operationId);
      return { canvasId: 'canvas-copy' };
    } });
  assert.equal(await ctx.view().duplicate(second.id), true);
  assert.deepEqual(submit, [[second.id, 'request-1']]);
  assert.deepEqual(operations, ['dup-op']);
  assert.deepEqual(ctx.navigation, ['canvas-copy']);
  ctx.host.unmount();
});

test('服务端拒绝删除最后一张时保留原页，成功归档当前画布后转到下一张', async () => {
  for (const last of [true, false]) {
    let rows = last ? [canvas] : [canvas, second];
    let archived = 0;
    const ctx = await fixture({ apiListCanvasDocuments: async () => ({ items: rows }),
      apiArchiveCanvasDocument: async () => {
        archived += 1;
        if (last) throw Object.assign(new Error('Last canvas'), { status: 409, code: 'LAST_ACTIVE_CANVAS' });
        rows = [second];
      },
    });
    assert.equal(await ctx.view().remove(canvas.id), !last);
    assert.equal(archived, 1);
    assert.deepEqual(ctx.navigation, last ? [] : [second.id]);
    assert.deepEqual(ctx.view().items.filter(({ id }) => id !== canvas.id).map(({ id }) => id), last ? [] : [second.id]);
    assert.equal(ctx.feedback.at(-1)[0], last ? '项目至少需要保留一张活动画布' : '画布已删除');
    ctx.host.unmount();
  }
});
