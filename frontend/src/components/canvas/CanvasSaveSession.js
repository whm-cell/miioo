// 三方比较：服务器已经确认的同字段变更优先，互不相关的修改分别保留。
export function mergeCanvasDocuments(base, local, remote, key = JSON.stringify) {
  const fields = (a,b,c) => {
    const out = {};
    for (const name of new Set([...Object.keys(b), ...Object.keys(c)])) {
      const value = key(c[name]) === key(a[name]) ? b[name] : c[name];
      if (value !== undefined) out[name] = value;
    }
    return out;
  };
  const mergeList = (a,b,c,identity,combine) => {
    const index = list => new Map(list.map(item => [identity(item), item]));
    const before=index(a), mine=index(b), theirs=index(c);
    const result=[];
    for (const id of new Set([...theirs.keys(), ...mine.keys()])) {
      const x=before.get(id), y=mine.get(id), z=theirs.get(id);
      if (x?.props?.clip || y?.props?.clip || z?.props?.clip) {
        const baseClip = key(x?.props?.clip), localClip = key(y?.props?.clip), remoteClip = key(z?.props?.clip);
        if (localClip !== baseClip && remoteClip !== baseClip && localClip !== remoteClip) {
          throw Object.assign(new Error('剪辑工程已在其他页面更新，已保留本地编辑，请核对版本后再保存'), {
            status:409, code:'REVISION_CONFLICT',
          });
        }
      }
      if (!x) result.push(z || y);
      else if (y && z) result.push(combine(x,y,z));
      else if (z && key(x)!==key(z)) result.push(z);
    }
    return result;
  };
  const records=mergeList(base.records,local.records,remote.records,r=>r.id,(a,b,c)=>({
    ...fields(a,b,c),props:fields(a.props||{},b.props||{},c.props||{}),
  }));
  const ids=new Set(records.map(r=>r.id));
  const businessBindings=mergeList(base.businessBindings,local.businessBindings,remote.businessBindings,
    edge=>JSON.stringify([edge.fromId,edge.toId]),fields)
    .filter(edge=>ids.has(edge.fromId)&&ids.has(edge.toId))
    .map((edge,i)=>({...edge,id:`binding-${i+1}`}));
  return {...remote,records,businessBindings,viewport:local.viewport};
}

const PERMANENT_SAVE_FAILURE_STATUSES = new Set([400, 403, 404, 409, 410, 422]);

/** 永久失败重试同一请求体没有恢复价值；网络、鉴权和临时服务错误仍需保留原请求。 */
export function isPermanentCanvasSaveFailure(error) {
  const code = error?.code ?? error?.detail?.code;
  return code === 'ASSET_UNAVAILABLE'
    || PERMANENT_SAVE_FAILURE_STATUSES.has(Number(error?.status));
}

/** 失败后先重放原请求，确认响应后才提交后续编辑，避免网络丢包造成重复保存。 */
export function createCanvasSaveSession(update, createId = () => crypto.randomUUID(), recovery = {}) {
  let baseline;
  const fingerprint = document => JSON.stringify(document, (_, value) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]));
  });
  let pending = null;
  let revision = null;
  let tail = Promise.resolve();
  const checkCurrent = (expectedEditor, requireEditor = true) => {
    // 只读刷新只能在仍无编辑器时完成。同令牌续约也不能让旧队列借用新编辑器。
    const invalidEditor = recovery.editor && (expectedEditor
      ? !expectedEditor.current() || recovery.editor() !== expectedEditor
      : requireEditor || recovery.editor());
    if (invalidEditor || (recovery.current && !recovery.current())) {
      throw new Error('画布会话已结束');
    }
  };
  const attempt = async (canvasId, body, expectedEditor) => {
    checkCurrent(expectedEditor);
    try {
      let result;
      try {
        result = await update(canvasId, body, expectedEditor);
      } catch (error) {
        const code = error.code || error.rawPayload?.error?.code;
        if (Number(error.status) !== 409 || (code && code !== 'REVISION_CONFLICT') || !baseline ||
          baseline.id !== canvasId || !recovery.read) throw error;
        checkCurrent(expectedEditor);
        const fresh = await recovery.read(canvasId);
        checkCurrent(expectedEditor);
        if (fresh?.id !== canvasId || fresh.archivedAt || !fresh.document ||
          !Number.isSafeInteger(fresh.revision) || fresh.revision <= body.baseRevision) throw error;
        const remote = fingerprint(fresh.document);
        if (remote === fingerprint(recovery.project(body.document))) {
          // 另一端已保存同一份内容，无需再写入，后续保存沿用确认后的版本。
          baseline = { id: canvasId, key: remote };
          return { id: canvasId, revision: fresh.revision };
        }
        if (remote !== baseline.key) {
          // 仅视口变化不应阻止本端编辑；节点、连线等实际变动继续防止覆盖。
          const previous = JSON.parse(baseline.key);
          if (!previous.viewport || !fresh.document.viewport || !Array.isArray(previous.records) ||
            fingerprint({ ...fresh.document, viewport: previous.viewport }) !== baseline.key) {
            if (!recovery.reconcile || !Array.isArray(previous.businessBindings)) throw error;
            const local = recovery.project(body.document);
            const live = recovery.local ? recovery.project(recovery.local()) : local;
            if (fingerprint(local) !== fingerprint({ ...live, viewport: local.viewport })) throw error;
            const merged = mergeCanvasDocuments(previous,live,fresh.document,fingerprint);
            // 本地快照还包含结果投影，不能用提交给服务端的精简文档确认自动保存。
            const appliedKey = await recovery.reconcile(merged,fresh);
            checkCurrent(expectedEditor);
            pending.content = appliedKey;
            body = { ...body, document: merged };
          }
        }
        // 同步后仅按已读取的版本重试一次。
        body = { ...body, baseRevision: fresh.revision, clientSaveId: createId() };
        pending.body = body;
        result = await update(canvasId, body, expectedEditor);
      }
      checkCurrent(expectedEditor);
      if (recovery.read && Number.isInteger(result?.revision)) {
        baseline = { id: canvasId, key: fingerprint(recovery.project(body.document)) };
      }
      return result;
    } catch (error) {
      if (isPermanentCanvasSaveFailure(error)) pending = null;
      throw error;
    }
  };
  const confirm = result => {
    if (!Number.isInteger(result?.revision)) throw new Error('保存响应缺少画布版本');
    revision = result.revision;
    const savedKey = pending.content;
    pending = null;
    return { ...result, savedKey };
  };
  return {
    hasPending() { return Boolean(pending); },
    remember(id, document) { baseline = { id, key: fingerprint(document) }; },
    hasSavedAssets(ids) {
      if (!ids.length) return true;
      const saved = new Set(JSON.parse(baseline.key).records.map(r => r.props.assetId));
      return ids.every(id => saved.has(id));
    },
    refresh(id, local, snapshot) {
      const expectedEditor = recovery.editor?.();
      const operation = tail.then(async () => {
        checkCurrent(expectedEditor, false);
        if (pending || baseline?.id !== id) return;
        const fresh = snapshot ?? await recovery.read(id);
        checkCurrent(expectedEditor, false);
        if (fresh?.id !== id || fresh.archivedAt || !fresh.document ||
          !Number.isSafeInteger(fresh.revision) || fresh.revision < (revision ?? 0)) return;
        const remote = fingerprint(fresh.document);
        // 文档和节点结果均无更新时，不必序列化正在编辑的草稿，更不能用远端快照覆盖它。
        if (remote === baseline.key) {
          const nodes = new Map(recovery.getNodes?.().map(node => [node.id, node.data]));
          const updated = fresh.nodeStates?.some(state => {
            const data = nodes.get(state.nodeId);
            return state.currentResultId && !data?.generating && (!data || state.outputVersion > (data.outputVersion ?? 0));
          });
          if (!updated) {
            revision = fresh.revision;
            return revision;
          }
        }
        const current = recovery.project(local());
        const merged = remote === baseline.key ? current : mergeCanvasDocuments(JSON.parse(baseline.key),current,fresh.document,fingerprint);
        await recovery.reconcile(merged,fresh);
        checkCurrent(expectedEditor, false);
        baseline = {id,key:remote};
        revision = fresh.revision;
        return revision;
      });
      tail = operation.catch(() => {});
      return operation;
    },
    recover() {
      const expectedEditor = recovery.editor?.();
      const operation = tail.then(async () => {
        checkCurrent(expectedEditor);
        if (!pending) return;
        return confirm(await attempt(pending.canvasId, pending.body, expectedEditor));
      });
      tail = operation.catch(() => {});
      return operation;
    },
    // 文本历史写入与画布 PATCH 共用队列；失败的 PATCH 必须先确认，不能跳过。
    mutate(action) {
      const expectedEditor = recovery.editor?.();
      const operation = tail.then(async () => {
        checkCurrent(expectedEditor);
        if (pending) throw new Error('画布保存尚未确认，请先重试保存');
        return action((next) => {
          checkCurrent(expectedEditor);
          if (Number.isInteger(next)) revision = Math.max(revision ?? 0, next);
        });
      });
      tail = operation.catch(() => {});
      return operation;
    },
    save(canvasId, baseRevision, document) {
      const expectedEditor = recovery.editor?.();
      const initial = baseline;
      const operation = tail.then(async () => {
        checkCurrent(expectedEditor);
        if (initial && initial !== baseline && recovery.reconcile && baseline.id === canvasId && recovery.local) {
          document = recovery.local();
        }
        const content = JSON.stringify(document);
        if (pending) {
          if (pending.canvasId !== canvasId) throw new Error('存在另一画布未确认的保存请求');
          const same = pending.content === content;
          const recovered = confirm(await attempt(canvasId, pending.body, expectedEditor));
          if (same) return recovered;
          checkCurrent(expectedEditor);
        }
        pending = { canvasId, content, body: { baseRevision: Math.max(baseRevision, revision ?? baseRevision), document,
          clientSaveId: createId(), clientSavedAt: new Date().toISOString() } };
        return confirm(await attempt(canvasId, pending.body, expectedEditor));
      });
      tail = operation.catch(() => {});
      return operation;
    },
  };
}
