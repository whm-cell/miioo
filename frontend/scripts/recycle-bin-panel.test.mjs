import assert from 'node:assert/strict';
import test from 'node:test';
import { getAuthSessionGeneration, setAuthSession } from '../src/api/request.js';
import { createAssetAsyncScope } from '../src/utils/assetAsyncScope.js';
import { publishAssetChange } from '../src/utils/assetManagementEvents.js';
import { groupAssetsByDate } from '../src/utils/historyTimeline.js';
import { offlineSession } from './lib/mio-offline-session.mjs';
import { flush, hookFixture } from './lib/workbench-hook-harness.mjs';

async function startAction(t, action) {
  offlineSession(t, setAuthSession, assert.fail);
  const generation = getAuthSessionGeneration();
  const scope = createAssetAsyncScope(() => generation === getAuthSessionGeneration());
  const events = [];
  window.addEventListener('asset-management:changed', event => events.push(event.detail.domain));
  const reply = Promise.withResolvers();
  const request = t.mock.fn(() => reply.promise);
  const api = { recycle: { list: async () => ({ items: [{ id: 'batch' }] }), [action]: request } };

  const nodes = new Map();
  const components = ['Button', 'RotateCcw', 'Trash2', 'AssetBatchActions', 'BatchTextAction',
    'AssetPanelStatus', 'AssetFolderGrid', 'RecycleBinCard', 'LoadMore', 'ConfirmDialog'];
  const panel = await hookFixture('../../src/components/assets/RecycleBinPanel.jsx', 'RecycleBinPanel', {
    ...Object.fromEntries(components.map(name => [name, name])),
    element(type, props) { nodes.set(type, props); },
    contentShell: '', panelShell: '', useAssetSelectionAnchor: () => ({}),
    useActiveAssetSelection: () => true, useAssetAsyncScope: () => scope.capture,
    groupAssetsByDate, stableKey: item => item.id, selectedItems: () => [],
    getErrorMessage: error => error.message, notifyAssetNotice() {}, subscribeAssetChanges() {}, publishAssetChange,
  });
  t.after(() => { panel.unmount(); scope.dispose(); });
  const render = () => panel.render({ accountKey: t.name, api });
  render();
  await flush();
  render();

  let pending;
  if (action === 'restore') {
    pending = nodes.get('RecycleBinCard').onRestore();
  } else {
    if (action === 'purge') nodes.get('RecycleBinCard').onPurge();
    else nodes.get('Button').onClick();
    render();
    pending = nodes.get('ConfirmDialog').onConfirm();
  }
  assert.equal(request.mock.callCount(), 1);
  assert.deepEqual(events, []);
  return { reply, pending, events };
}

for (const action of ['purge', 'empty', 'restore']) {
  const result = action === 'restore' ? { items: [{ actual_path: '/' }] } : { purgedBatchCount: 1 };
  const expected = action === 'restore' ? ['recycle', 'history', 'library'] : ['recycle', 'storage'];

  test(`回收站 ${action} 成功后依次发布 ${expected.join('、')}`, async t => {
    const { reply, pending, events } = await startAction(t, action);
    reply.resolve(result);
    await pending;
    assert.deepEqual(events, expected);
  });

  test(`回收站 ${action} 请求失败不发布变更`, async t => {
    const { reply, pending, events } = await startAction(t, action);
    reply.reject(new Error('请求失败'));
    await pending;
    assert.deepEqual(events, []);
  });

  test(`回收站 ${action} 切号后收到旧账号成功回执不发布变更`, async t => {
    const { reply, pending, events } = await startAction(t, action);
    setAuthSession({ userId: 'next', sessionId: 'next' });
    reply.resolve(result);
    await pending;
    assert.deepEqual(events, []);
  });
}
