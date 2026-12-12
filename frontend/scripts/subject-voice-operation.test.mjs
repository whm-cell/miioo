import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { deferred } from './lib/mio-contract-harness.mjs';

const page = readFileSync(new URL('../src/pages/SubjectPage.jsx', import.meta.url), 'utf8');

function harness() {
  const start = page.indexOf('  const mutate =');
  const voice = page.indexOf('  const handleVoice =');
  const body = [start, voice].map(offset => {
    const end = page.indexOf('\n  const ', offset);
    assert.ok(offset >= 0 && end > offset);
    return page.slice(offset, end);
  }).join('\n');
  const calls = [], writes = [];
  const response = deferred();
  const lifetime = { current: new AbortController() };
  let session = 1;
  const deps = {
    projectId: 'p', lifetime, archived: false, mutationRef: { current: false },
    getAuthSessionGeneration: () => session, setSaving() {}, setError() {},
    apiUpdateSubject: (p, id, input) => { calls.push({ p, id, baseRevision: input.baseRevision, voiceRef: input.voiceRef }); return response.promise; },
    applySubject: value => writes.push(value),
    setVoiceNames() {}, setVoiceSubject() {}, showGlobalToast() {},
  };
  const voiceChange = new Function(...Object.keys(deps), body + '; return handleVoice;')(...Object.values(deps));
  return { voiceChange, calls, writes, response, changeSession: () => { session++; } };
}

test('音色绑解互斥且提交声线编号与主体 revision，旧会话成功不更新新页面', async () => {
  const h = harness();
  const entity = { id: 's', revision: 5 };
  const binding = h.voiceChange(entity, 'new-voice', '试听');
  assert.equal(await h.voiceChange(entity, null, null), false);
  h.changeSession();
  h.response.resolve({ id: 's', voiceRef: 'new-voice', revision: 6 });
  assert.equal(await binding, false);
  assert.equal(h.writes.length, 0);
  assert.deepEqual(h.calls, [{ p: 'p', id: 's', baseRevision: 5, voiceRef: 'new-voice' }]);
});

test('解绑只在 PATCH 明确返回后用 voiceRef=null 更新当前角色', async () => {
  const h = harness();
  const clearing = h.voiceChange({ id: 's', revision: 5 }, null, null);
  const committed = { id: 's', voiceRef: null, revision: 6 };
  h.response.resolve(committed);
  assert.equal(await clearing, true);
  assert.deepEqual(h.writes, [committed]);
  assert.deepEqual(h.calls, [{ p: 'p', id: 's', baseRevision: 5, voiceRef: null }]);
});
