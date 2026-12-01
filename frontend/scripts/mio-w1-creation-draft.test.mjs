import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { deferred, mockFetch, request, storage } from './lib/mio-contract-harness.mjs';
import { DEFAULT_DUBBING_EFFECTS } from '../src/components/creation/CreationDubbingEffectsDefaults.js';

const source = (await readFile(new URL('../src/components/creation/CreationDraftStorage.js', import.meta.url), 'utf8'))
  .replace(/^import .*;$/gm, '').replace(/^export /gm, '');
const loadDrafts = new Function('DEFAULT_DUBBING_EFFECTS', 'assertAuthSessionGeneration', 'getAuthSessionGeneration',
  'getAuthSessionUserId', 'globalThis', 'window', 'localStorage', 'sessionStorage', 'indexedDB', source + `
return { captureCreationDraftScope, isCreationDraftScopeCurrent, saveCreationDraft, readCreationDraft,
  readCreationDraftFromMemory, clearCreationDrafts, CREATION_DRAFTS_CLEARED_EVENT };
`);
function tab({ local, session, db, auth = request }) {
  const window = new EventTarget();
  const drafts = loadDrafts(DEFAULT_DUBBING_EFFECTS, auth.assertAuthSessionGeneration, auth.getAuthSessionGeneration,
    auth.getAuthSessionUserId, {}, window, local, session, db);
  return { ...drafts, window, scope: drafts.captureCreationDraftScope };
}

function indexedDb(items, beforeOpen = async () => {}) {
  return {
    open() {
      const request = {
        result: {
          close() {},
          transaction(_storeName, mode) {
            const transaction = {
              objectStore: () => ({
                get: key => ({ result: items.get(key) }),
                put: (value, key) => { assert.equal(mode, 'readwrite'); items.set(key, value); return { result: key }; },
                delete: key => { assert.equal(mode, 'readwrite'); items.delete(key); },
              }),
            };
            queueMicrotask(() => transaction.oncomplete());
            return transaction;
          },
        },
      };
      void beforeOpen().then(() => request.onsuccess());
      return request;
    },
  };
}

const A = { userId: 'account-a', sessionId: 'session-a' };
const B = { userId: 'account-b', sessionId: 'session-b' };
const legacyKey = 'miioo:creation_draft_prompt:image';
const firstAKey = 'v2:user:account-a:initial:image';
const firstBKey = 'v2:user:account-b:initial:image';

test('A 的 401 后刷新，访客和 B 都无法恢复 A 或历史无归属的提示词及素材', async () => {
  request.setAuthSession(A);
  const local = storage();
  const session = storage([[legacyKey, '历史无归属的提示词']]);
  const rows = new Map([['image', { prompt: '历史无归属的完整草稿' }]]);
  const db = indexedDb(rows);
  const openedAsA = tab({ local, session, db });
  const scopeA = openedAsA.scope();
  const file = new Blob(['A 的素材'], { type: 'image/png' });
  await openedAsA.saveCreationDraft('image', { prompt: 'A 的草稿', files: [file] }, scopeA);
  // A separate module instance simulates reloading with the same browser storage.
  const sameUserRefresh = tab({ local, session, db });
  const restored = await sameUserRefresh.readCreationDraft('image', sameUserRefresh.scope());
  assert.equal(restored.prompt, 'A 的草稿');
  assert.equal(await restored.files[0].text(), 'A 的素材');

  mockFetch([() => Response.json({ error: { code: 'UNAUTHORIZED', message: '登录已失效', requestId: 'test' } }, { status: 401 })]);
  await assert.rejects(request.requestJson('/api/v1/me'), { status: 401 });
  const refreshed = tab({ local, session, db });
  const guest = refreshed.scope();
  assert.equal(await refreshed.readCreationDraft('image', guest), null);
  await refreshed.saveCreationDraft('image', { prompt: '访客独立草稿' }, guest);
  request.setAuthSession(B);
  const scopeB = refreshed.scope();
  assert.equal(await refreshed.readCreationDraft('image', scopeB), null);
  assert.equal(await openedAsA.readCreationDraft('image', scopeA), null);
  assert.equal(openedAsA.readCreationDraftFromMemory('image', scopeA), null);
  await openedAsA.saveCreationDraft('image', { prompt: 'A 表单迟到保存' }, scopeA);
  assert.equal(rows.get(firstAKey).prompt, 'A 的草稿');
  assert.equal(rows.get(firstBKey), undefined);
  assert.equal(rows.get('image').prompt, '历史无归属的完整草稿');
  assert.equal(session.getItem(legacyKey), '历史无归属的提示词');
});

test('B 保存后 A 标签迟到清理，只删除 A 的旧版本，并保留历史无归属记录', async () => {
  request.setAuthSession(A);
  const local = storage();
  const rows = new Map([['image', { prompt: '历史无归属的完整草稿' }]]);
  const db = indexedDb(rows);
  const sessionA = storage();
  const openA = tab({ local, session: sessionA, db });
  const scopeA = openA.scope();
  await openA.saveCreationDraft('image', { prompt: '账号 A 草稿' }, scopeA);
  request.setAuthSession(B);
  const sessionB = storage();
  const openB = tab({ local, session: sessionB, db });
  const scopeB = openB.scope();
  await openB.saveCreationDraft('image', { prompt: '账号 B 草稿' }, scopeB);
  let clearedOwner;
  openA.window.addEventListener(openA.CREATION_DRAFTS_CLEARED_EVENT, ({ detail }) => { clearedOwner = detail.ownerId; });
  await openA.clearCreationDrafts(scopeA);
  assert.equal(clearedOwner, A.userId);
  assert.equal(rows.has(firstAKey), false);
  assert.equal(rows.get(firstBKey).prompt, '账号 B 草稿');

  const refreshB = tab({ local, session: sessionB, db });
  assert.equal((await refreshB.readCreationDraft('image', refreshB.scope())).prompt, '账号 B 草稿');
  assert.equal(rows.get('image').prompt, '历史无归属的完整草稿');

  // Logging back into A after explicit cleanup starts a fresh version. The old tab cannot clear it again.
  request.setAuthSession({ ...A, sessionId: 'session-a-next' });
  const nextA = tab({ local, session: sessionA, db });
  const newScope = nextA.scope();
  assert.equal(await nextA.readCreationDraft('image', newScope), null);
  await nextA.saveCreationDraft('image', { prompt: '账号 A 新会话的草稿' }, newScope);
  await openA.clearCreationDrafts(scopeA);
  const reloadA = tab({ local, session: sessionA, db });
  assert.equal((await reloadA.readCreationDraft('image', reloadA.scope())).prompt, '账号 A 新会话的草稿');
});

test('IndexedDB 打开期间账号变化，旧保存不落盘', async () => {
  request.setAuthSession(A);
  const enteredDatabase = deferred();
  const allowOpen = deferred();
  const rows = new Map();
  const db = indexedDb(rows, async () => { enteredDatabase.resolve(); await allowOpen.promise; });
  const local = storage();
  const session = storage();
  const oldTab = tab({ local, session, db });
  const oldScope = oldTab.scope();
  const pendingSave = oldTab.saveCreationDraft('image', { prompt: 'A 的途中写入' }, oldScope);
  await enteredDatabase.promise;
  request.setAuthSession(B);
  allowOpen.resolve();
  await pendingSave;
  assert.equal(rows.size, 0);
  const newTab = tab({ local, session, db });
  assert.equal(await newTab.readCreationDraft('image', newTab.scope()), null);
});

test('另一标签确认退出后，旧会话的提示词兜底也失效', async () => {
  request.setAuthSession(A);
  const local = storage();
  const previousSession = storage();
  const oldTab = tab({ local, session: previousSession });
  const oldScope = oldTab.scope();
  await oldTab.saveCreationDraft('image', { prompt: '旧标签里的提示词' }, oldScope);
  assert.equal(previousSession.getItem('miioo:creation_draft_prompt:' + firstAKey), '旧标签里的提示词');

  const logoutTab = tab({ local, session: storage() });
  await logoutTab.clearCreationDrafts(logoutTab.scope());
  assert.equal(await oldTab.readCreationDraft('image', oldScope), null);
  const reopened = tab({ local, session: previousSession });
  assert.equal(await reopened.readCreationDraft('image', reopened.scope()), null);
});
