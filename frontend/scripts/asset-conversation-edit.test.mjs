import test from 'node:test';
import assert from 'node:assert/strict';
import { createAssetConversationEditAction } from '../src/components/assets/AssetConversationEditAction.js';
import { enterAcceptedAssetConversation } from '../src/components/creation/CreationConversationEntry.js';
const disk = () => { const m = new Map(); return { getItem: k => m.get(k), setItem: (k,v) => m.set(k,v), removeItem: k => m.delete(k) }; };
const item = { id: 'history-source', media_type: 'image', source: { session_id: 'yesterday' } };
const receipt = requestId => ({ requestId, session: { id: 'today-recent', title: '今日最近提交', revision: 1, lastAcceptedAt: new Date().toISOString() }, turn: { id: 'new-round', sessionId: 'today-recent', sequence: 2, revision: 1, state: 'running', edit_type: 'image_edit', edit_mode: 'crop', cards: [{ id: 'slot', type: 'image', status: 'loading' }] } });
test('library identity is preserved without querying an uncertain history edit', async () => {
  const storage = disk(); const sources = [];
  const action = createAssetConversationEditAction({ ownerId: 'u', storage, isCurrent: () => true, onAccepted() {}, uuid: () => 'r',
    transport: { submitAssetEdit: async args => { sources.push(args.source); if (args.source.resource_type === 'generation_history') throw Error('offline'); return receipt(args.requestId); }, findAssetEdit: async () => { throw Error('wrong pending scope'); } } });
  await assert.rejects(action(item, { mode: 'crop' }));
  await action({ ...item, resource: { resource_type: 'library_item', resource_id: item.id } }, { mode: 'crop' });
  assert.deepEqual(sources.map(source => source.resource_type), ['generation_history', 'library_item']);
});
test('acceptance requests server today routing and navigates while still processing', async () => {
  const storage = disk(); let route;
  const save = createAssetConversationEditAction({ ownerId: 'u', storage, isCurrent: () => true, uuid: () => 'r',
    transport: { submitAssetEdit: async args => { assert.deepEqual(args.destination, { mode: 'today_recent' }); assert.deepEqual(args.source, { resource_type: 'generation_history', resource_id: item.id }); return receipt(args.requestId); }, findAssetEdit: async () => null },
    onAccepted: r => { assert.equal(r.turn.cards[0].status, 'loading'); enterAcceptedAssetConversation('u', r, { storage, genType: 'image', navigate: url => { route = url; } }); } });
  await save(item, { mode: 'crop' });
  assert.equal(route, '/workspace/create?view=conversation-live');
  assert.equal(JSON.parse(storage.getItem(JSON.stringify(['creation-entry-v1','u']))).sessionId, 'today-recent');
});
test('lost response is recovered with original identity despite changed options', async () => {
  const storage = disk(); let calls = 0;
  const action = transport => createAssetConversationEditAction({ ownerId: 'u', storage, isCurrent: () => true, onAccepted() {}, uuid: () => 'old', transport });
  await assert.rejects(action({ submitAssetEdit: async () => { calls++; throw Error('offline'); }, findAssetEdit() {} })(item, { mode: 'crop' }));
  await action({ submitAssetEdit: async () => { calls++; }, findAssetEdit: async ({ requestId }) => { assert.equal(requestId, 'old'); return receipt(requestId); } })(item, { mode: 'crop', requestId: 'new' });
  assert.equal(calls, 1);
});
test('late response after leaving cannot navigate; missing transport cannot call legacy saving', async () => {
  let current = true; let finish; let navigations = 0;
  const save = createAssetConversationEditAction({ ownerId: 'u', storage: disk(), isCurrent: () => current, onAccepted: () => navigations++, uuid: () => 'r', transport: { submitAssetEdit: () => new Promise(r => { finish = r; }), findAssetEdit() {} } });
  const p = save(item, { mode: 'crop' }); current = false; finish(receipt('r')); await assert.rejects(p, { name: 'AbortError' }); assert.equal(navigations, 0);
  const missing = createAssetConversationEditAction({ ownerId: 'u', storage: disk(), isCurrent: () => true });
  await assert.rejects(missing(item, { mode: 'crop' }), /尚未接入/);
});

test('资产编辑与 Mio 生成轮次分别校验，不互相借用回执', async () => {
  const { normalizeConversationReceipt } = await import('../src/api/CreationConversationAdapter.js');
  const edit = receipt('r');
  const mio = { ...edit, turn: {
    id: 'turn', sessionId: edit.session.id, sequence: 1, requestId: 'r', state: 'processing',
    mediaType: 'image', input: { parameters: {} }, cards: [{ id: 'out', index: 0, type: 'image', status: 'processing' }],
  } };
  assert.throws(() => normalizeConversationReceipt(edit, { requestId: 'r' }));
  assert.equal(normalizeConversationReceipt(mio, { requestId: 'r' }).turn.cards[0].status, 'processing');
  const save = createAssetConversationEditAction({
    ownerId: 'u', storage: disk(), isCurrent: () => true, uuid: () => 'r',
    transport: { submitAssetEdit: async () => mio, findAssetEdit: async () => edit },
    onAccepted: result => assert.equal(result.turn.edit_mode, 'crop'),
  });
  await assert.rejects(save(item, { mode: 'crop' }));
  const accepted = await save(item, { mode: 'crop' });
  assert.equal(accepted.turn.cards[0].status, 'loading');
  assert.equal(accepted.turn.revision, 1);
});

test('错误归属、版本、操作或卡片不跳转，下一次仍按原请求查回', async () => {
  const corruptions = {
    request: r => { r.requestId = 'other'; },
    turnRequest: r => { r.turn.requestId = 'other'; },
    clientRequest: r => { r.client_request_id = 'other'; },
    turnClientRequest: r => { r.turn.client_request_id = 'other'; },
    missingRequest: r => { delete r.requestId; r.client_request_id = 'r'; },
    task: r => { r.taskId = ' '; },
    session: r => { r.turn.sessionId = 'other'; },
    date: r => { r.session.lastAcceptedAt = 'bad'; },
    sessionRevision: r => { delete r.session.revision; },
    turnRevision: r => { r.turn.revision = -1; },
    turnId: r => { r.turn.id = ''; },
    sequence: r => { r.turn.sequence = 0; },
    kind: r => { r.turn.edit_type = 'video_edit'; },
    mode: r => { r.turn.edit_mode = 'outpaint'; },
    state: r => { r.turn.state = 'done'; },
    cardinality: r => { r.turn.cards.push({ ...r.turn.cards[0], id: 'extra' }); },
    type: r => { r.turn.cards[0].type = 'audio'; },
    id: r => { r.turn.cards[0].id = ''; },
    status: r => { r.turn.cards[0].status = 'ready'; },
  };
  for (const [name, corrupt] of Object.entries(corruptions)) {
    let submissions = 0, accepted = 0;
    const save = createAssetConversationEditAction({
      ownerId: 'u', storage: disk(), isCurrent: () => true, uuid: () => 'r',
      onAccepted: () => { accepted++; },
      transport: {
        submitAssetEdit: async () => { submissions++; const r = receipt('r'); corrupt(r); return r; },
        findAssetEdit: async args => { assert.equal(args.requestId, 'r'); return receipt('r'); },
      },
    });
    await assert.rejects(save(item, { mode: 'crop' }), name);
    assert.equal(accepted, 0, name);
    await save(item, { mode: 'crop', requestId: 'new' });
    assert.equal(accepted, 1, name);
    assert.equal(submissions, 1, name);
  }
});

test('视频选帧以图片为输出，仍保留视频编辑的来源类型', async () => {
  const result = receipt('r');
  Object.assign(result.turn, { edit_type: 'video_edit', edit_mode: 'frame_extract' });
  let destination;
  const save = createAssetConversationEditAction({
    ownerId: 'u', storage: disk(), isCurrent: () => true, uuid: () => 'r',
    transport: { submitAssetEdit: async () => result, findAssetEdit() {} },
    onAccepted: (_, type) => { destination = type; },
  });
  await save({ ...item, media_type: 'video' }, { mode: 'frame_extract' });
  assert.equal(destination, 'image');
});
