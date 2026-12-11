import assert from 'node:assert/strict';
import test from 'node:test';
import { mockFetch, request, storage } from './lib/mio-contract-harness.mjs';
import { flush, hookFixture } from './lib/workbench-hook-harness.mjs';
import { OUTPAINT_DEFAULT_PROMPT, OUTPAINT_SCENE } from '../src/utils/MediaEditPolicy.js';
import { getProviderModelMessage, IMAGE_EDIT_SCENES, isUnsupportedScene } from '../src/utils/ProviderModelMessages.js';

const records = new Map();
let unavailable = false;
const indexedDB = { open() {
  const request = {};
  queueMicrotask(() => {
    if (unavailable) { request.onerror(); return; }
    request.result = { close() {}, transaction() {
      let aborted = false;
      const read = value => {
        const result = { result: structuredClone(value) };
        queueMicrotask(() => {
          result.onsuccess();
          if (!aborted) queueMicrotask(() => tx.oncomplete());
        });
        return result;
      };
      const tx = { abort() { aborted = true; queueMicrotask(() => tx.onabort()); }, objectStore() {
        return {
          get: id => read(records.get(id)),
          getAll: () => read([...records.values()]),
          add(value) { records.set(value.id, structuredClone(value)); },
          put(value) { records.set(value.id, structuredClone(value)); },
          delete(id) { records.delete(id); },
        };
      } };
      return tx;
    } };
    request.onsuccess();
  });
  return request;
} };
let instance = 0;
function load() {
  const url = new URL('../src/stores/ImageEditSubmissionJournal.js', import.meta.url);
  url.searchParams.set('testInstance', String(++instance));
  return import(url.href);
}
test.before(() => { globalThis.indexedDB = indexedDB; });
test.beforeEach(() => { records.clear(); unavailable = false; });
test.after(() => { delete globalThis.indexedDB; });

const input = { owner: '甲', scope: 'subject:p:s', sourceId: 'source', mode: 'inpaint', requestId: 'request-1' };
test('刷新后阻止相同账号同源同模式；其他账号隔离；回执留存及精确清理', async () => {
  const api = await load();
  const record = await api.reserveImageEditSubmission(input);
  const reloaded = await load();
  await assert.rejects(reloaded.reserveImageEditSubmission({ ...input, scope: 'subject:owner:甲:p:s' }), /未核清/);
  await assert.rejects(reloaded.reserveImageEditSubmission({ ...input, requestId: 'request-2' }), /未核清/);
  const other = await reloaded.reserveImageEditSubmission({ ...input, owner: '乙' });
  assert.notEqual(other.id, record.id);
  await api.recordImageEditReceipt(record, { accepted: { task_id: 'task-1' } });
  assert.equal(records.get(record.id).accepted.task_id, 'task-1');
  await assert.rejects(api.finishImageEditSubmission({ ...record, requestId: 'wrong' }), /不一致/);
  assert.ok(records.has(record.id));
  await api.finishImageEditSubmission(record);
  assert.ok(records.has(other.id));
  await api.reserveImageEditSubmission(input);
});
test('损坏记录不当作空记录；存储不可用不放行', async () => {
  const api = await load();
  records.set(JSON.stringify([input.owner, input.scope, input.sourceId, input.mode]), null);
  await assert.rejects(api.reserveImageEditSubmission(input), /未核清/);
  unavailable = true;
  await assert.rejects(api.reserveImageEditSubmission(input), /尚未发送/);
  unavailable = false;
});

const image = await import('../src/api/ImageEdit.js');
const generation = await import('../src/api/creation.js');
const pending = await import('../src/utils/CreationPendingStore.js');
const { useCreationStore } = await import('../src/stores/creationStore.js');
const { prepareImageEditDestination } = await import('../src/api/ImageEditSave.js');
const { imageEditSessionCheck } = await import('../src/api/ImageEditSession.js');
const { buildImageEditRequest } = await import('../src/utils/MediaEditRequest.js');
const { showUnsupportedScene } = await import('../src/components/image-edit/ImageSceneActions.js');
const id = n => 'a0000000-0000-4000-8000-' + String(n).padStart(12, '0');
const account = '甲';
const card = { assetId: id(21), modelRef: 'image-edit' };
const scope = `workbench:owner:${encodeURIComponent(account)}:${card.assetId}`;
const options = { mode: 'multi_angle', internal_prompt: '左侧视角' };
const directory = { items: [{ modelRef: card.modelRef, image: { runnable: true,
  parameters: { allowedAspectRatios: [], allowedSizes: null, defaultSize: null, maxN: 1, maxReferenceImages: 1 },
  adaptation: { metadata: { image: { modes: ['generate', 'edit'], references: { maxImages: 1 } } } },
} }] };
const original = { assetId: card.assetId, size: 1024, status: 'ready' };

async function setupEdit() {
  request.setAuthSession({ userId: account, sessionId: crypto.randomUUID() });
  useCreationStore.getState().setAccount(account);
  globalThis.localStorage = storage();
  const journal = await load();
  const toasts = [];
  const editor = await hookFixture('../../src/hooks/useImageEditSubmission.js', 'useImageEditSubmission', {
    ...image, ...journal, buildImageEditRequest, imageEditSessionCheck, prepareImageEditDestination,
    getProviderModelMessage, isUnsupportedScene, showUnsupportedScene,
    showGlobalToast: (message, kind) => toasts.push({ message, kind }),
  });
  return { journal, editor, toasts };
}

test('编辑受理后刷新仅接管同一编号，清除匹配日志后同图可重新提交', async () => {
  const { journal, editor } = await setupEdit();
  const accepted = { jobId: id(22), status: 'accepted' };
  const initial = mockFetch([directory, original, accepted]);
  let receipt;
  const edit = editor.render({ card, onSave: {
    scope, onAccepted: (job, record) => { receipt = { ...record, jobId: job.jobId }; },
    pending: () => { throw new DOMException('关闭原页面', 'AbortError'); },
  } });
  await edit.submit(options);
  assert.equal(initial.filter(call => call.options.method === 'POST').length, 1);
  assert.deepEqual(JSON.parse(initial[2].options.body), { requestId: receipt.requestId, modelRef: card.modelRef,
    parameters: { prompt: options.internal_prompt, imageAssetIds: [card.assetId] } });
  await assert.rejects(journal.reserveImageEditSubmission({ ...receipt, requestId: id(29) }), /未核清/);
  assert.equal(await journal.settleAcceptedWorkbenchImageEdit({ ...receipt, jobId: id(29) }), false);
  assert.equal(await journal.settleAcceptedWorkbenchImageEdit({ ...receipt, owner: '乙' }), false);

  const other = await journal.reserveImageEditSubmission({ ...receipt, owner: '乙',
    scope: `workbench:owner:${encodeURIComponent('乙')}:${card.assetId}`, requestId: id(25) });
  await journal.recordImageEditReceipt(other, { accepted: { jobId: id(26), status: 'accepted' } });
  const unknown = await journal.reserveImageEditSubmission({ ...receipt, mode: 'erase', requestId: id(27) });
  const reloaded = await load();
  assert.deepEqual(pending.readWorkbenchPending(account), []);
  const hook = await hookFixture('../../src/components/creation/useCreationGeneration.js', 'useCreationGeneration',
    { ...generation, ...pending, ...request });
  const resumed = mockFetch([{ jobId: accepted.jobId, status: 'completed', outputs: [{ index: 0, assetId: id(23) }] },
    { assets: [{ assetId: id(23), available: true, originalUrl: 'https://cos.test/reopened' }], materials: [] }]);
  const results = [];
  hook.render({ userId: account, listImageEdits: reloaded.listAcceptedWorkbenchImageEdits, settleImageEdit: reloaded.settleAcceptedWorkbenchImageEdit,
    onReport: (_kind, message) => assert.fail(message), onPublished() {},
    onEdited: async (job, signal) => results.push(await image.apiReadEditedImage(job.outputs[0].assetId, { historyOnly: true, signal })) });
  await flush();
  assert.deepEqual(resumed.map(call => [call.options.method ?? 'GET', call.url]), [
    ['GET', '/api/v1/compute/images/' + accepted.jobId], ['POST', '/api/v1/assets/resolve'],
  ]);
  assert.deepEqual(JSON.parse(resumed[1].options.body).assetIds, [id(23)]);
  assert.equal(results[0].asset_id, id(23));
  assert.equal(records.has(receipt.id), false);
  assert.equal(records.has(other.id), true);
  assert.equal(records.get(unknown.id).status, 'uncertain');
  hook.unmount();

  const next = mockFetch([directory, original, { jobId: id(24), status: 'accepted' }]);
  const { editor: reopened } = await setupEdit();
  await reopened.render({ card, onSave: { scope, pending: ({ accepted: job }) => {
    assert.equal(job.jobId, id(24));
    throw new DOMException('保留新的已受理凭据', 'AbortError');
  } } }).submit(options);
  assert.equal(next.filter(call => call.options.method === 'POST').length, 1);
  assert.equal(await journal.settleAcceptedWorkbenchImageEdit(receipt), false);
  assert.equal(records.get(receipt.id).accepted.jobId, id(24));
  await journal.finishImageEditSubmission(records.get(receipt.id));
});

test('云端图片编辑目录预检 503 只执行 GET，明确释放日志后页内重试可受理', async () => {
  const { journal, editor, toasts } = await setupEdit();
  const calls = mockFetch([
    () => Response.json({ error: { code: 'PROVIDERS_UNAVAILABLE', message: '模型目录暂不可用' } }, { status: 503 }),
    directory, original, { jobId: id(30), status: 'accepted' },
  ]);
  const edit = editor.render({ card, onSave: { scope, pending: ({ accepted }) => accepted } });
  await edit.submit(options);
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /providers.*category=image/);
  assert.equal(calls[0].options.method ?? 'GET', 'GET');
  assert.equal(records.has(JSON.stringify([account, scope, card.assetId, options.mode])), false);
  assert.equal(toasts[0].kind, 'error');

  await edit.submit(options);
  assert.deepEqual(calls.map(call => call.options.method ?? 'GET'), ['GET', 'GET', 'GET', 'POST']);
  assert.equal(calls[3].url, '/api/v1/compute/images');
  assert.equal((await journal.listAcceptedWorkbenchImageEdits(account)).length, 0);
  assert.equal(toasts.at(-1).kind, 'success');
});

test('未知的工作台编辑并发只提交一次，页内和刷新后保留原保护记录', async () => {
  const { editor } = await setupEdit();
  const calls = mockFetch([directory, original, () => { throw new Error('提交响应断开'); }]);
  const onSave = { scope, pending: () => assert.fail('未知提交没有可保存的回执') };
  const { submit } = editor.render({ card, onSave });
  await Promise.all([submit(options), submit(options)]);
  assert.deepEqual(calls.map(call => call.options.method ?? 'GET'), ['GET', 'GET', 'POST']);
  const key = JSON.stringify([account, scope, card.assetId, options.mode]);
  const record = records.get(key);
  assert.equal(record.requestId, JSON.parse(calls[2].options.body).requestId);
  assert.equal(record.status, 'uncertain');
  await submit(options);

  const { editor: reopened, toasts } = await setupEdit();
  await reopened.render({ card, onSave }).submit(options);
  assert.match(toasts.at(-1).message, /未核清/);
  assert.equal(calls.length, 3);
  assert.equal(records.get(key), record);
});

test('工作台编辑入口拒绝蒙版请求，释放提交日志并显示错误', async () => {
  const { editor, toasts } = await setupEdit();
  const calls = mockFetch([]);
  const mask = 'data:image/png;base64,eA==';
  const { submit } = editor.render({ card, onSave: { scope, pending: () => assert.fail('不支持的模式没有可保存的回执') } });
  for (const option of [
    { mode: 'inpaint', prompt: '改成深蓝', mask },
    { mode: 'erase', mask },
  ]) {
    await submit(option);
    assert.deepEqual(toasts.at(-1), { kind: 'error', message: '工作台暂不支持此编辑模式，请在画布或分镜中使用' });
    assert.equal(records.has(JSON.stringify([account, scope, card.assetId, option.mode])), false);
  }
  assert.equal(calls.length, 0);
});

test('工作台扩图沿用提交日志和原件实测尺寸，保存失败只重试原回执', async () => {
  const { editor } = await setupEdit();
  const accepted = { jobId: id(31), status: 'accepted' };
  const calls = mockFetch([{ scenes: { [OUTPAINT_SCENE]: { available: true } } }, original, accepted]);
  const receipts = [];
  const edit = editor.render({
    card: { ...card, width: 800, height: 400 }, onSave: {
      scope,
      pending(work) {
        receipts.push(work);
        if (receipts.length === 1) throw new Error('暂时无法保存');
        return work.accepted;
      },
    },
  });
  await edit.submit({
    mode: 'outpaint', prompt: '  ', sourceSize: { width: 9, height: 7 },
    expandOptions: { left_expansion_ratio: 0.5, right_expansion_ratio: 0.1,
      up_expansion_ratio: 0.25, down_expansion_ratio: 0.1 },
  });
  const key = JSON.stringify([account, scope, card.assetId, 'outpaint']);
  const record = records.get(key);
  assert.deepEqual(calls.map(call => [call.options.method ?? 'GET', call.url]), [
    ['GET', '/api/v1/providers/models?category=image'], ['GET', '/api/v1/assets/' + card.assetId],
    ['POST', '/api/v1/compute/images'],
  ]);
  assert.deepEqual(JSON.parse(calls[2].options.body), {
    requestId: record.requestId, sceneKey: OUTPAINT_SCENE,
    parameters: {
      prompt: OUTPAINT_DEFAULT_PROMPT, geometry: { left: 4, top: 1, right: 0, bottom: 0 },
      imageAssetIds: [card.assetId],
    },
  });
  assert.deepEqual(record.accepted, accepted);
  await edit.submit();
  assert.deepEqual(receipts.map(receipt => receipt.accepted), [accepted, accepted]);
  assert.equal(calls.length, 3);
  assert.equal(records.has(key), false);
});

test('工作台目录拒绝与提交动态 409 均只在对比区提示，释放已确认无任务的日志', async () => {
  const { editor, toasts } = await setupEdit();
  const props = { card, keepOpen: true, onSave: {
    scope, pending: () => assert.fail('拒绝后不应保存候选'),
    onAccepted: () => assert.fail('拒绝后没有受理回执'),
  } };
  const code = 'SCENE_CUSTOM_PROVIDER_UNSUPPORTED';
  const message = '当前服务商模型不支持此功能，请切换 OneLinkAI 试试';
  const expansion = { mode: 'outpaint', sourceSize: { width: 100, height: 100 },
    expandOptions: { left_expansion_ratio: 0.1, right_expansion_ratio: 0, up_expansion_ratio: 0, down_expansion_ratio: 0 } };
  for (const options of [expansion, { mode: 'upscale', target_resolution: '4K' }]) {
    const sceneKey = IMAGE_EDIT_SCENES[options.mode];
    const restricted = mockFetch([{ scenes: { [sceneKey]: { available: false, reason: code } } }]);
    await editor.render(props).submit(options);
    assert.deepEqual(restricted.map(call => [call.options.method ?? 'GET', call.url]), [['GET', '/api/v1/providers/models?category=image']]);
    const failed = editor.render(props).comparison;
    assert.equal(failed.error, message);
    assert.equal(failed.sceneUnsupported, true);
    assert.equal(failed.retrySave, false);
    assert.equal(records.size, 0);

    const raced = mockFetch([{ scenes: { [sceneKey]: { available: true, supportedSizes: ['4K'] } } }, original,
      () => Response.json({ error: { code, message: 'server admission rejected', requestId: id(32) } }, { status: 409 }),
    ]);
    await editor.render(props).submit(options);
    assert.deepEqual(raced.map(call => [call.options.method ?? 'GET', call.url]), [
      ['GET', '/api/v1/providers/models?category=image'], ['GET', '/api/v1/assets/' + card.assetId], ['POST', '/api/v1/compute/images'],
    ]);
    const target = JSON.parse(raced[2].options.body);
    assert.equal(target.sceneKey, sceneKey);
    assert.equal(Object.hasOwn(target, 'modelRef'), false);
    const comparison = editor.render(props).comparison;
    assert.equal(comparison.error, message);
    assert.equal(comparison.sceneUnsupported, true);
    assert.equal(comparison.retrySave, false);
    assert.equal(records.size, 0);
  }
  assert.deepEqual(toasts, []);
});
