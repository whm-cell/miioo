import { readFileSync } from 'node:fs';
import { deferred } from './mio-contract-harness.mjs';
import { resolveEffectiveDefaultModel } from '../../src/api/config.js';
import { dramaDefaultChatModelError } from '../../src/utils/DramaDefaultChatModel.js';
import { resolvePublicErrorMessage } from '../../src/utils/ProviderModelMessages.js';

const source = readFileSync(new URL('../../src/pages/Home.jsx', import.meta.url), 'utf8');
const from = source.indexOf('  const handleExtractSubjects = useCallback');
const to = source.indexOf('  const enterStoryboardGeneration', from);
const callback = source.slice(from, to);

export function subjectExtractionHarness(overrides = {}) {
  let pending = overrides.pending ?? null;
  const calls = [];
  const state = {};
  const [session, projectId, ownerId, episodeId, taskId] = [1, 'p', 'owner', 'episode', 'task'];
  const modelRef = 'onelink:model:fixture';
  const response = { id: taskId, state: 'pending' };
  const journal = [];
  const deps = {
    useCallback: fn => fn,
    activeProjectIdForExtraction: projectId, activeProjectNameForExtraction: '样片', extractionOwnerId: ownerId,
    projectDetailOwner: { current: { id: projectId, session } },
    extractionMountedRef: { current: true },
    extractingSubjectsRef: { current: {} }, getAuthSessionGeneration: () => session, hasAuthSession: () => true,
    readPendingSubjectExtraction: () => pending,
    writePendingSubjectExtraction: (_projectId, _ownerId, value) => { pending = value; journal.push(value); },
    clearPendingSubjectExtraction: () => { pending = null; journal.push(null); },
    apiGetScriptTask: async (_projectId, id) => { calls.push(['task', id]); return response; },
    apiGetScriptWorkspace: async () => { calls.push(['script']); return { revision: 9 }; },
    apiGetEpisodes: async () => { calls.push(['episodes']); return [{ id: episodeId, text: '正文' }]; },
    apiGetModels: async ({ category }) => {
      calls.push(['models', category]);
      return {
        items: [{ modelRef, runnable: true, adaptation: { metadata: { contextWindow: 16000 } } }],
        defaults: [{ usage: 'chat', modelRef, source: 'platform', effective: true }],
      };
    },
    resolveEffectiveDefaultModel, dramaDefaultChatModelError, resolvePublicErrorMessage,
    apiGetProjectOverview: async () => { calls.push(['overview']); return { progress: { episodes: 1 } }; },
    apiGetSubjects: async () => { calls.push(['subjects']); return []; },
    apiExtractSubjectsByEpisodes: async (_id, input) => { calls.push(['extract', input]); return response; },
    followDramaWork: async task => { calls.push(['follow', task.id]); },
    withSubjectPreviews: async (_id, items) => items, normalizeSubjects: items => items,
    showToast: (...args) => calls.push(['toast', ...args]),
    ...overrides,
  };
  for (const setter of new Set(callback.match(/\bset[A-Z]\w*/g))) {
    deps[setter] ??= (update) => { state[setter] = typeof update === 'function' ? update(state[setter] ?? {}) : update; };
  }
  const run = new Function(...Object.keys(deps), callback + '; return handleExtractSubjects;')(...Object.values(deps));
  return { calls, deps, state, journal, pending: () => pending, run, episodeId, taskId, deferred };
}
