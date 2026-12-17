const MAX_PATCH_BYTES = 2 * 1024 * 1024;

export function isPermanentCanvasSaveFailure(error) {
  return error?.status >= 400 && error.status < 500 && ![401, 408, 429].includes(error.status);
}

export function checkCanvasPatchSize(body) {
  if (new TextEncoder().encode(JSON.stringify(body)).byteLength > MAX_PATCH_BYTES) {
    throw Object.assign(new Error('画布保存超过 2 MiB，请减少内容或导出后拆分画布'), {
      status: 413, code: 'BODY_TOO_LARGE', saveScope: 'document',
    });
  }
}

/** Serializes document writes and version-sensitive node actions for one canvas. */
export function createCanvasSaveSession(update, createId = () => crypto.randomUUID()) {
  let pending = null;
  let conflict = null;
  let revision;
  let savedKey;
  let savedDocument;
  let tail = Promise.resolve();
  const removedNodes = new Set();

  const enqueue = (action) => {
    const operation = tail.then(action);
    tail = operation.catch(() => {});
    return operation;
  };
  const accept = (nextRevision, document, serverDocument = document) => {
    if (!Number.isInteger(nextRevision)) throw new Error('响应缺少画布版本');
    revision = nextRevision;
    if (document !== undefined) savedKey = JSON.stringify(document);
    if (serverDocument !== undefined) {
      const nextIds = new Set(serverDocument.records?.map((record) => record.id));
      for (const record of savedDocument?.records ?? []) {
        if (record.type === 'free-canvas-node' && !nextIds.has(record.id)) removedNodes.add(record.id);
      }
      savedDocument = serverDocument;
    }
  };
  async function dispatch(canvasId, body) {
    try {
      const result = await update(canvasId, body);
      accept(result.revision, body.document);
      pending = null;
      return result;
    } catch (error) {
      if (error.status === 413) error.saveScope = 'document';
      if (isPermanentCanvasSaveFailure(error)) pending = null;
      if (error.code === 'REVISION_CONFLICT') conflict = error;
      throw error;
    }
  }
  async function save(canvasId, baseRevision, document, { retry = false, title } = {}) {
    if (conflict) throw conflict;
    if (pending) {
      if (!retry) throw pending.error;
      if (pending.canvasId !== canvasId) throw new Error('存在另一张画布未确认的保存请求');
      const same = pending.body.title === title
        && (pending.body.document === undefined ? document === undefined || JSON.stringify(document) === savedKey
          : JSON.stringify(pending.body.document) === JSON.stringify(document));
      const recovered = await dispatch(pending.canvasId, pending.body);
      if (same) return recovered;
    }
    const documentChanged = document !== undefined && JSON.stringify(document) !== savedKey;
    if (!documentChanged && title === undefined) return { revision: revision ?? baseRevision };
    const body = { requestId: createId(), baseRevision: revision ?? baseRevision,
      ...(title !== undefined ? { title } : {}), ...(documentChanged ? { document } : {}) };
    checkCanvasPatchSize(body);
    pending = { canvasId, body };
    try {
      return await dispatch(canvasId, body);
    } catch (error) {
      if (pending) pending.error = error;
      throw error;
    }
  }
  return {
    initialize(nextRevision, document, serverDocument) {
      accept(nextRevision, document, serverDocument);
    },
    save(canvasId, baseRevision, document, options) {
      return enqueue(() => save(canvasId, baseRevision, document, options));
    },
    mutate(action) {
      return enqueue(() => action({
        save, accept: (nextRevision, document, serverDocument) => {
          accept(nextRevision, document, serverDocument);
          conflict = null;
        }, revision: () => revision, savedDocument: () => savedDocument,
        wasRemoved: (id) => removedNodes.has(id), restored: (id) => removedNodes.delete(id),
      }));
    },
  };
}
