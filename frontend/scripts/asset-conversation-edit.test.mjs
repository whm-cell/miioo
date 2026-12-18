import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fixture, editReceipt, tabStorage } from './lib/creation-media-edits.mjs';

const upscale = { mode: 'upscale', target_resolution: '2K' };
const history = 'generation_history';
const library = 'library_item';

test('同编号历史与文件条目分开查回。服务端可返回改名的每日会话', async () => {
  const storage = tabStorage();
  let body;
  const f = fixture('image', { storage, api: { submit: async args => { body = args; throw Error('offline'); } } });
  await assert.rejects(f.submit(upscale, history), /offline/);
  const notices = [];
  const g = fixture('image', { storage, onResume: message => notices.push(message), api: { findSubmission: async args => {
    assert.deepEqual(args, { requestId: body.requestId });
    return editReceipt(body);
  } } });
  await g.submit(upscale, library);
  assert.deepEqual(g.calls[0].input.source, { type: library, itemId: 'record', assetId: 'asset' });
  assert.equal('sessionId' in g.calls[0], false);
  assert.equal('destination' in g.calls[0], false);
  assert.equal(storage.data.size, 1);
  await g.submit({ ...upscale, target_resolution: '4K' }, history);
  assert.equal(g.calls.length, 1);
  assert.match(notices[0], /上一次编辑.*未提交/);
  assert.equal(storage.data.size, 0);
  assert.deepEqual(g.changes, [['daily-id', 'ready'], ['daily-id', 'ready']]);
});

test('视频选帧保留实际视频来源，结果是图片', async () => {
  const f = fixture('video');
  const result = await f.submit({ mode: 'frame_extract', timestamp: 2 }, history);
  assert.deepEqual(f.calls[0].input, { operation: 'video.frame_extract',
    source: { type: history, historyId: 'record', assetId: 'asset' }, parameters: { timestamp: 2 } });
  assert.equal(result.type, 'image');
});

for (const [key, patch] of Object.entries({
  session: r => { r.session.sessionType = 'normal'; },
  binding: r => { r.turn.sessionId = 'incorrect'; },
  source: r => { r.turn.input = { ...r.turn.input, source: { ...r.turn.input.source, itemId: 'incorrect' } }; },
  asset: r => { r.turn.input = { ...r.turn.input, source: { ...r.turn.input.source, assetId: 'incorrect' } }; },
  operation: r => { r.turn.input = { ...r.turn.input, operation: 'image.outpaint' }; },
  card: r => { r.turn.cards[0].type = 'video'; },
  index: r => { r.turn.cards[0].index = 1; },
  count: r => { r.turn.cards.push({ ...r.turn.cards[0], index: 1 }); },
  request: r => { r.requestId = 'incorrect'; },
  sequence: r => { r.turn.sequence = 0; },
  task: r => { r.turn.taskId = null; },
  history: r => { delete r.turn.cards[0].historyId; },
  legacy: r => { delete r.turn.input; r.turn.edit_mode = 'upscale'; r.turn.edit_type = 'image_edit'; },
})) test('资产编辑拒绝错误回执并只按原请求查回 ' + key, async () => {
  let body;
  let count = 0;
  const f = fixture('image', { api: {
    submit: async args => {
      count++;
      body = args;
      const r = editReceipt(body);
      patch(r);
      return r;
    },
    findSubmission: async args => {
      assert.equal(args.requestId, body.requestId);
      return editReceipt(body);
    },
  } });
  await assert.rejects(f.submit(upscale, library));
  assert.equal(f.storage.data.size, 1);
  assert.deepEqual(f.changes, []);
  await f.submit(upscale, library);
  assert.equal(count, 1);
  assert.equal(f.storage.data.size, 0);
});

test('不支持的来源与账号切换不写回、不跳转', async () => {
  const f = fixture('image', { api: { submit: async args => {
    f.store.reset('B');
    return editReceipt(args);
  } } });
  await assert.rejects(f.submit(upscale, 'project_asset'), /来源/);
  await assert.rejects(f.submit(upscale, history), { name: 'AbortError' });
  assert.equal(f.storage.data.size, 1);
  assert.deepEqual(f.changes, []);
});

test('已删会话查回确定终止，下一次明确编辑可获得新会话', async () => {
  const ids = [];
  const f = fixture('image', { api: {
    submit: async args => {
      ids.push(args.requestId);
      if (ids.length === 1) throw Error('offline');
      return editReceipt(args);
    },
    findSubmission: async () => { throw Object.assign(Error('已删除'), { code: 'SESSION_DELETED', status: 409 }); },
  } });
  await assert.rejects(f.submit(upscale, history));
  await assert.rejects(f.submit(upscale, history), { code: 'SESSION_DELETED', definitiveRejection: true });
  assert.equal(f.storage.data.size, 0);
  await f.submit(upscale, history);
  assert.equal(ids.length, 2);
  assert.notEqual(ids[0], ids[1]);
});

for (const code of ['SCENE_NOT_ENABLED', 'PROVIDER_AUTH_REJECTED', 'SCENE_CUSTOM_PROVIDER_UNSUPPORTED', 'SCENE_MODEL_CAPABILITY_MISMATCH']) {
  test('去字幕被明确拒绝后修正配置可以重新提交 ' + code, async () => {
    const ids = [];
    const f = fixture('video', { api: { submit: async args => {
      ids.push(args.requestId);
      if (ids.length === 1) throw Object.assign(Error('配置不可用'), { status: 409, code });
      return editReceipt(args);
    } } });
    await assert.rejects(f.submit({ mode: 'subtitle_remove' }, library), { code, definitiveRejection: true });
    assert.equal(f.storage.data.size, 0);
    const card = await f.submit({ mode: 'subtitle_remove' }, library);
    assert.equal(card.type, 'video');
    assert.notEqual(ids[0], ids[1]);
  });
}

test('详情重开遇到上一次蒙版上传，上传均结束后只发一个轮次', async () => {
  const storage = tabStorage();
  const png = Promise.withResolvers();
  const post = Promise.withResolvers();
  const requests = [];
  const api = {
    prepareEdit: () => png.promise,
    submit: async body => { requests.push(body); await post.promise; return editReceipt(body); },
  };
  const first = fixture('image', { api, storage }).submit({ mode: 'erase' }, history);
  const second = fixture('image', { api, storage }).submit({ mode: 'erase' }, history);
  const rejection = assert.rejects(second, /待确认/);
  png.resolve({ maskAssetId: 'mask' });
  await new Promise(resolve => setImmediate(resolve));
  post.resolve();
  assert.equal((await first).status, 'ready');
  await rejection;
  assert.equal(requests.length, 1);
  assert.equal(storage.data.size, 0);
});
