import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { deferred } from './lib/mio-contract-harness.mjs';

const source = readFileSync(new URL('../src/pages/Home.jsx', import.meta.url), 'utf8');
const start = source.indexOf('  const retrySubjects = useCallback');
const end = source.indexOf('  const handleExtractSubjects =', start);
const body = source.slice(start, end);

function fixture() {
  const state = { chars: [{ id: 'old' }], meta: { chars: {} } };
  const requests = [];
  const versions = { current: { chars: 0 } };
  let session = 1;
  const deps = {
    useCallback: fn => fn, activeProjectIdForExtraction: 'p',
    bumpSubjectRequest: key => ++versions.current[key],
    isCurrentSubjectRequest: (key, version, projectId, original) => projectId === 'p' && version === versions.current[key] && original === session,
    subjectRequestVersions: versions, getAuthSessionGeneration: () => session, subjectInFlight: { current: {} },
    setSubjectPageMeta: update => { state.meta = update(state.meta); },
    apiGetProjectOverview: async () => ({}),
    apiGetSubjectsPage: (_id, filters) => { const task = deferred(); requests.push({ filters, task }); return task.promise; },
    setSharedChars: items => { state.chars = items; }, setSharedScenes() {}, setSharedProps() {},
    normalizeSubjects: value => value, showToast: message => { state.error = message; }, setProjectOverview() {},
  };
  const read = new Function(...Object.keys(deps), body + '; return retrySubjects;')(...Object.values(deps));
  return { read, requests, state, invalidate: () => { session++; } };
}

test('单类别无后端分页，补读替换状态，失败保留已有卡片', async () => {
  const h = fixture();
  const first = h.read('character');
  await Promise.resolve();
  h.requests[0].task.reject(new Error('不可读'));
  await first;
  assert.deepEqual(h.state.chars, [{ id: 'old' }]);
  assert.ok(h.state.meta.chars.error);
  const next = h.read('character');
  await Promise.resolve();
  assert.deepEqual(h.requests[1].filters, { type: 'character', overview: {} });
  h.requests[1].task.resolve({ list: [] });
  await next;
  assert.deepEqual(h.state.chars, []);
  assert.equal(h.state.meta.chars.error, false);
});

test('类别连续读时只使用最新请求，会话变化后旧响应不能继续写回', async () => {
  const h = fixture();
  const a = h.read('character');
  const b = h.read('character');
  await Promise.resolve();
  h.requests[0].task.resolve({ list: [{ id: 'stale' }] });
  await a;
  assert.equal(h.state.meta.chars.loading, true);
  h.invalidate();
  h.requests[1].task.resolve({ list: [{ id: 'new' }] });
  await b;
  assert.deepEqual(h.state.chars, [{ id: 'old' }]);
});
