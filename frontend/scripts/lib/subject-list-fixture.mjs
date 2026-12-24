import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { groupSubjects } from '../../src/utils/subjectAdapter.js';

const home = readFileSync(new URL('../../src/pages/Home.jsx', import.meta.url), 'utf8');
const start = home.indexOf('  const refreshSubjects = useCallback(');
const end = home.indexOf('  const [extractErrorByProject', start);
assert.ok(start > 0 && end > start);

export function subjectReaders(deps) {
  const subjectInFlight = { current: false };
  const subjectRequestVersion = { current: 0 };
  const inputs = {
    subjectInFlight, subjectRequestVersion, groupSubjects, useCallback: fn => fn,
    getToken: () => true, setUnlockedSteps() {}, setSubjectRead() {}, ...deps,
  };
  const methods = new Function(...Object.keys(inputs),
    home.slice(start, end) + 'return { refreshSubjects, retrySubjects };')(...Object.values(inputs));
  return { subjectInFlight, subjectRequestVersion, ...methods };
}

export function subjectListFixture() {
  const owner = { current: { id: 'a', session: 1 } };
  const requests = [];
  const state = { chars: [{ id: 'edited' }], scenes: [{ id: 'old' }], props: [], steps: [] };
  let session = 1;
  let token = true;
  const deps = {
    activeProject: { id: 'a' }, projectDetailOwner: owner,
    getAuthSessionGeneration: () => session, getToken: () => token,
    setSharedChars: list => { state.chars = list; },
    setSharedScenes: list => { state.scenes = list; },
    setSharedProps: list => { state.props = list; },
    setUnlockedSteps: update => { state.steps = [...update(state.steps)]; },
    setSubjectRead: read => { state.read = read; },
    console: { error() {} },
    apiGetSubjects: (...args) => {
      const request = Promise.withResolvers();
      requests.push({ args, ...request });
      return request.promise;
    },
  };
  Object.assign(deps, subjectReaders(deps));
  return {
    state, owner, requests, deps, refresh: () => deps.refreshSubjects('a', 1), retry: deps.retrySubjects,
    leave: () => { owner.current = null; }, changeSession: () => session++, logout: () => { token = false; },
  };
}
