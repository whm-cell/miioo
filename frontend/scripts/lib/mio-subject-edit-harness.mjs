import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../../src/components/subject/EditSubjectPanel.jsx', import.meta.url), 'utf8');
const between = (left, right) => source.slice(source.indexOf(left), source.indexOf(right, source.indexOf(left)));
const handlers = [
  between('const draftFields =', 'function imageView'),
  between('  const load =', '\n  useEffect'),
  between('  const enqueue =', '  const changeDraft ='),
  between('  const close =', '  const referenceImages'),
].join('\n');

export function editHarness(overrides = {}) {
  const state = {};
  const controller = new AbortController();
  const refs = {
    changesRef: { current: {} }, readSequence: { current: 0 }, revisionRef: { current: 3 },
    detailsRef: { current: null }, queueRef: { current: Promise.resolve() },
    subjectChangeRef: { current: item => { state.updated = item; } },
    scopeRef: { current: controller }, saveTimerRef: { current: null },
  };
  const deps = {
    ...refs, archived: false, projectId: 'project', subject: { id: 's' }, useCallback: value => value,
    setDetails: value => { state.details = value; }, setDraft: value => { state.draft = value; },
    setError: value => { state.error = value; }, setBusy: value => { state.busy = value; },
    onClose: () => { state.closed = true; },
    apiGetSubjectDetail: async () => ({ id: 's', name: '当前', displayPrompt: '新提示词', revision: 4, attributes: {} }),
    apiUpdateSubject: async (_project, _subject, body) => ({ revision: body.baseRevision + 1, ...body }),
    ...overrides,
  };
  const api = new Function(...Object.keys(deps),
    handlers + '; return { load, save: () => enqueue(persistDraft), close };')(...Object.values(deps));
  return { ...api, ...refs, state, signal: controller.signal, abort: () => controller.abort() };
}
