const isPolling = job => ['queued', 'running', 'processing', 'pending'].includes(job.status);
const needsClipRecovery = job => job.operation === 'clip.render' && job.canRecover === true;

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
      if (job.operation !== 'clip.render' && !nodes.has(job.targetNodeId || job.nodeId)) continue;
      if (isPolling(job) || needsClipRecovery(job)) pending.set(job.executionId, job);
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
  onPending, onVideoFailure, onClipResult, initialPending, accepted,
}) {
  const versions = new Map(accepted ? [] : states.map(state => [state.nodeId, state.outputVersion]));
  const active = () => !signal.aborted && current();
  const pending = accepted ? new Map([[accepted.executionId, accepted]])
    : initialPending ?? await listCanvasPending({ canvasId, states, signal, current, list, onPending });
  if (!pending) return;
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
        const result = needsClipRecovery(task) || !isPolling(task)
          ? task : await get(canvasId, id, { signal, nodeId: task.nodeId });
        if (!active()) return;
        if (result.executionId !== id || result.nodeId !== task.nodeId || result.canvasId !== canvasId) throw new Error('画布任务身份不匹配');
        if (isPolling(result) && !needsClipRecovery(result)) { failures.delete(id); continue; }
        if (['succeeded', 'partial'].includes(result.status)) await apply(versions, task.targetNodeId || task.nodeId, task.operation);
        if (!active()) return;
        pending.delete(id);
        if (task.operation === 'clip.render') onClipResult?.(result);
        if (result.status === 'failed' && (result.operation || task.operation) === 'video.generate') {
          onVideoFailure?.(result);
        }
        onPending?.([...pending.values()]);
        failures.delete(id);
      } catch (error) {
        if (!active()) return;
        const count = (failures.get(id) || 0) + 1;
        if (count >= 4) {
          pending.delete(id);
          failures.delete(id);
          onPending?.([...pending.values()]);
          report(error, task);
        } else failures.set(id, count);
      }
    }
  }
}

// 仅管理刷新后找回的任务，不接管当前页面刚发出的请求。
export function syncRecoveredMedia(nodes, jobs) {
  const pending = new Map();
  for (const job of jobs) {
    const target = job.operation === 'clip.render' ? job.nodeId : job.targetNodeId || job.nodeId;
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
