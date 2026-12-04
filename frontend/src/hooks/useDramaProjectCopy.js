import { useCallback, useEffect, useRef } from 'react';
import { apiCopyProject, followProjectCopy } from '../api/project.js';
import { dramaId, dramaRevision } from '../api/dramaRequest.js';
import { getAuthSessionGeneration } from '../api/request.js';

function openProjectCopyJournal(ownerId, storage = localStorage) {
  const key = `miioo:drama-project-copies:${ownerId}`;
  function read() {
    const items = JSON.parse(storage.getItem(key) ?? '[]');
    if (!Array.isArray(items)) throw new Error('项目复制记录无效');
    const projectIds = new Set();
    for (const item of items) {
      if (!item || item.ownerId !== ownerId || !item.input || projectIds.has(item.projectId)) throw new Error('项目复制记录无效');
      dramaId(item.projectId);
      dramaId(item.input.requestId);
      dramaRevision(item.input.baseRevision);
      projectIds.add(item.projectId);
      if (item.operation) {
        dramaId(item.operation.id);
        dramaId(item.operation.projectId);
      }
    }
    return items;
  }
  function write(items) {
    const value = JSON.stringify(items);
    storage.setItem(key, value);
    if (storage.getItem(key) !== value) throw new Error('无法保存项目复制原编号');
  }
  return {
    read,
    save(draft) {
      write([...read().filter(item => item.projectId !== draft.projectId), { ...draft, ownerId }]);
    },
    clear(draft) {
      write(read().filter(item => item.projectId !== draft.projectId || item.input.requestId !== draft.input.requestId));
    },
  };
}

async function resumeProjectCopy(journal, draft, options) {
  let operation = draft.operation;
  if (!operation) {
    journal.save(draft);
    try {
      operation = await apiCopyProject(draft.projectId, { ...draft.input, signal: options?.signal });
    } catch (error) {
      if (error.status >= 400 && error.status < 500 && error.status !== 408 && error.status !== 429) journal.clear(draft);
      throw error;
    }
    dramaId(operation.id);
    dramaId(operation.projectId);
    journal.save({ ...draft, operation });
  }
  try {
    const copied = await followProjectCopy(operation, options);
    if (copied.id !== operation.projectId) throw new Error('复制项目与目标编号不符');
    journal.clear(draft);
    return copied;
  } catch (error) {
    if (error.taskTerminal) journal.clear(draft);
    throw error;
  }
}

export function useDramaProjectCopy({ ownerId, ready, onCopied, notify }) {
  const scopeRef = useRef(null);
  const run = useCallback(async (scope, draft) => {
    const { signal } = scope.controller;
    const current = () => !signal.aborted && scope.session === getAuthSessionGeneration();
    if (!current() || scope.work.has(draft.projectId)) return;
    scope.work.add(draft.projectId);
    try {
      const copied = await resumeProjectCopy(scope.journal, draft, { signal });
      if (current()) {
        onCopied(copied, current, signal);
        notify('项目复制完成', 'success');
      }
    } catch (error) {
      if (current()) notify(error.message, 'error');
    } finally {
      scope.work.delete(draft.projectId);
    }
  }, [notify, onCopied]);

  useEffect(() => {
    if (!ownerId) return;
    const scope = {
      session: getAuthSessionGeneration(), controller: new AbortController(), work: new Set(),
      journal: openProjectCopyJournal(ownerId), recovered: false,
    };
    scopeRef.current = scope;
    return () => scope.controller.abort();
  }, [ownerId]);

  useEffect(() => {
    const scope = scopeRef.current;
    if (!ready || !scope || scope.controller.signal.aborted || scope.recovered) return;
    scope.recovered = true;
    try {
      for (const draft of scope.journal.read()) void run(scope, draft);
    } catch (error) {
      notify(error.message, 'error');
    }
  }, [notify, ownerId, ready, run]);

  return async project => {
    const scope = scopeRef.current;
    if (!scope || scope.controller.signal.aborted || scope.session !== getAuthSessionGeneration()) return;
    if (scope.work.has(project.id)) { notify('正在查询原项目复制', 'warning'); return; }
    try {
      const draft = scope.journal.read().find(item => item.projectId === project.id) ?? {
        projectId: project.id, input: { requestId: crypto.randomUUID(), baseRevision: project.revision },
      };
      await run(scope, draft);
    } catch (error) {
      notify(error.message, 'error');
    }
  };
}
