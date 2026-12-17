import { hookFixture } from './workbench-hook-harness.mjs';
import { deferred } from './mio-contract-harness.mjs';
import { dramaCompleted, dramaFailureFields } from '../../src/api/dramaRequest.js';
import { resolvePublicErrorMessage } from '../../src/utils/ProviderModelMessages.js';

export const projectId = '33333333-3333-4333-8333-333333333333';
export const ownerId = '11111111-1111-4111-8111-111111111111';
export const taskId = '55555555-5555-4555-8555-555555555555';
export const subjectId = '22222222-2222-4222-8222-222222222222';
export const command = { action: 'generation', subjectId, input: { baseRevision: 2, modelRef: 'onelink:model:fixture', generationMode: 'three_view' } };
export const record = (options = {}) => ({
  taskId, ownerId, projectId, subjectId, tab: 'char', episodeId: '', type: 'subject-single', drama: true, ...options,
});
const identity = value => JSON.stringify([value.ownerId, value.taskId]);

export async function subjectTaskHarness(initial = [], overrides = {}) {
  const rows = new Map(initial.map(row => [identity(row), row]));
  const reads = [], posts = [], removed = [], refreshes = [], feedback = [];
  const session = { current: 1 };
  const prep = deferred();
  const defaultDispatch = async (_project, _subject, input) => {
    posts.push(input);
    return { id: taskId, projectId, requestId: input.requestId, state: 'pending' };
  };
  const fixture = await hookFixture('../../src/hooks/useDramaSubjectTasks.js', 'useDramaSubjectTasks', {
    resolvePublicErrorMessage, dramaFailureFields,
    addPendingTask: (id, row) => rows.set(identity(row), { ...row, projectId: id }),
    removePendingTask: (_project, id, owner) => { rows.delete(identity({ taskId: id, ownerId: owner })); removed.push(id); },
    getPendingTasks: id => [...rows.values()].filter(row => row.projectId === id),
    getAuthSessionGeneration: () => session.current,
    assertPendingTaskStorageReady() {},
    apiGetScriptTask: async (_project, id) => {
      reads.push(id);
      return { id, state: 'succeeded' };
    },
    followDramaWork: async initialResult => {
      if (initialResult.state === 'pending') return prep.promise;
      return dramaCompleted(initialResult, '主体任务');
    },
    apiGenerateSubjectImage: defaultDispatch,
    apiBatchGenerate: (id, input) => defaultDispatch(id, undefined, input),
    apiExtractSubjectFields: (id, input) => defaultDispatch(projectId, id, input),
    apiEditSubjectCandidate: defaultDispatch,
    showGlobalToast: (...args) => feedback.push(args),
    ...overrides,
  });
  const args = {
    projectId, ownerId,
    refresh: async result => { refreshes.push(result); },
  };
  return {
    rows, reads, posts, removed, refreshes, feedback, session, prep, args,
    view: () => fixture.render(args), unmount: fixture.unmount,
  };
}
