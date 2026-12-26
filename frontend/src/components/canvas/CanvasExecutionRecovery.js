const VIDEO_SCENE_EDITS = new Set(['video.subtitle_remove', 'video.upscale']);
const isPolling = job => ['queued', 'running', 'processing', 'pending'].includes(job.status);
const needsDeferredRecovery = (job, operation = job.operation) => job.canRecover === true &&
  (operation === 'clip.render' || VIDEO_SCENE_EDITS.has(operation));

export function isRunningVideoSceneEdit(job) {
  return VIDEO_SCENE_EDITS.has(job.operation) && isPolling(job) && !needsDeferredRecovery(job);
}

// 恢复只读查询，不重新提交或自动调用会产生副作用的恢复接口。
export async function listCanvasPending({ canvasId, states, signal, current, list, onPending }) {
  const nodes = new Set(states.map(state => state.nodeId));
  const pending = new Map();
  const seen = new Set();
  const active = () => !signal.aborted && current();
  let cursor;
  do {
    if (!active()) return;
    const page = await list(canvasId, { limit: 100, cursor, signal });
    if (!active()) return;
    for (const job of page.items) {
      if (job.canvasId !== canvasId || !job.executionId) continue;
      // 导出受理时目标视频还不存在，删除原剪辑也不会终止合成。
      if (VIDEO_SCENE_EDITS.has(job.operation)) {
        if (!nodes.has(job.nodeId) && !(job.targetNodeId && nodes.has(job.targetNodeId))) continue;
      } else if (job.operation !== 'clip.render' && !nodes.has(job.targetNodeId || job.nodeId)) continue;
      if (isPolling(job) || needsDeferredRecovery(job)) pending.set(job.executionId, job);
    }
    onPending?.([...pending.values()]);
    cursor = page.nextCursor;
    if (cursor && seen.has(cursor)) throw new Error('画布任务分页未推进');
    seen.add(cursor);
  } while (cursor);
  return pending;
}

// A saved preparation has no execution receipt. Only follow work actually admitted by the server.
export function takeOverCanvasNodes(nodes, pending) {
  const clean = nodes.map(node => {
    if (node.type !== 'text' || node.data.textSubmission?.status !== 'preparing') return node;
    const data = { ...node.data };
    delete data.textSubmission;
    return { ...node, data };
  });
  return syncRecoveredMedia(clean, [...pending.values()]);
}

export async function followCanvasExecutions({
  canvasId, states, signal, current, list, get, apply, wait, report,
  onPending, onVideoFailure, onClipResult, onVideoSceneResult, initialPending, accepted, tracked = new Map(),
}) {
  const versions = new Map(accepted ? [] : states.map(state => [state.nodeId, state.outputVersion]));
  const active = () => !signal.aborted && current();
  if (!active()) return;
  // 同页受理与刷新枚举可能重叠。每个执行只跟进一次，用会话内的全集同步节点锁。
  const pending = new Map();
  const track = jobs => {
    for (const job of jobs) {
      if (tracked.has(job.executionId)) continue;
      pending.set(job.executionId, job);
      tracked.set(job.executionId, job);
    }
    onPending?.([...tracked.values()]);
  };
  const finish = id => {
    pending.delete(id);
    tracked.delete(id);
    onPending?.([...tracked.values()]);
  };
  if (accepted) track([accepted]);
  else if (initialPending) track(initialPending.values());
  else {
    try {
      await listCanvasPending({ canvasId, states, signal, current, list, onPending: track });
    } catch (error) {
      // 分页中断时仍需跟进已找到的编辑，否则先前页面锁定的源视频无法解锁。
      if (!active()) return;
      const edit = [...pending.values()].find(job => VIDEO_SCENE_EDITS.has(job.operation));
      if (!edit) throw error;
      report(error, edit);
    }
  }
  // 复读节点版本，覆盖加载文档与枚举任务之间恰好结束的生成。
  if (!accepted && active()) {
    try { await apply(versions, null); } catch (error) { if (active()) report(error); }
  }
  const failures = new Map();
  while (active() && pending.size) {
    await wait(signal, Math.min(15000,2000 * 2 ** Math.max(0, ...failures.values())));
    if (!active()) return;
    for (const [id, task] of pending) {
      if (!active()) return;
      try {
        const result = needsDeferredRecovery(task) || !isPolling(task)
          ? task : await get(canvasId, id, { signal, nodeId: task.nodeId });
        if (!active()) return;
        if (result.executionId !== id || result.nodeId !== task.nodeId || result.canvasId !== canvasId) throw new Error('画布任务身份不匹配');
        if (isPolling(result) && !needsDeferredRecovery(result, task.operation)) { failures.delete(id); continue; }
        if (['succeeded', 'partial'].includes(result.status)) await apply(versions, task.targetNodeId || task.nodeId, task.operation);
        if (!active()) return;
        if (task.operation === 'clip.render') onClipResult?.(result);
        if (VIDEO_SCENE_EDITS.has(task.operation)) onVideoSceneResult?.({ ...result, operation: task.operation });
        if (result.status === 'failed' && (result.operation || task.operation) === 'video.generate') {
          onVideoFailure?.(result);
        }
        finish(id);
        failures.delete(id);
      } catch (error) {
        if (!active()) return;
        const count = (failures.get(id) || 0) + 1;
        if (count >= 4) {
          finish(id);
          failures.delete(id);
          report(error, task);
        } else failures.set(id, count);
      }
    }
  }
}

// 只接管后台跟进的任务，保留普通生成和编辑各自的运行态。
export function syncRecoveredMedia(nodes, jobs) {
  const nodeIds = new Set(nodes.map(node => node.id));
  const pending = new Map();
  for (const job of jobs) {
    let target = job.operation === 'clip.render' ? job.nodeId : job.targetNodeId || job.nodeId;
    if (VIDEO_SCENE_EDITS.has(job.operation)) {
      if (!isRunningVideoSceneEdit(job)) continue;
      if (!nodeIds.has(target)) target = job.nodeId;
    }
    if (!pending.has(target)) pending.set(target, []);
    pending.get(target).push(job.executionId);
  }
  return nodes.map(node => {
    if (node.type === 'text' && node.data.textSubmission) return node;
    if (!['image', 'video', 'audio', 'text', 'clip'].includes(node.type)) return node;
    const data = node.data;
    const owned = isRecoveredMedia(node);
    if (!owned && (data.generating || data.submissionLocked || data.generationPending || data.editing)) return node;
    const ids = pending.get(node.id);
    if (!ids && !owned) return node;
    if (owned && ids && ids.length === data.generationTaskIds?.length && ids.every((id,i) => data.generationTaskIds[i] === id)) return node;
    return { ...node, data: { ...data, generating: Boolean(ids), generationTaskIds: ids,
      generationRequestId: ids ? 'recovered:' + ids[0] : undefined } };
  });
}

export function isRecoveredMedia(node) {
  return node.data?.generationRequestId?.startsWith?.('recovered:') === true;
}
