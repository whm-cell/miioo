export const ACTIVE_CANVAS_EXECUTIONS = new Set(['queued', 'running']);
export const SUCCESSFUL_CANVAS_EXECUTIONS = new Set(['succeeded', 'partial']);

const REJECTED_BEFORE_ACCEPTANCE = new Set([
  'CANVAS_TEXT_UNAVAILABLE', 'CANVAS_IMAGE_UNAVAILABLE', 'CANVAS_VIDEO_UNAVAILABLE',
  'CANVAS_AUDIO_UNAVAILABLE', 'CANVAS_MEDIA_UNAVAILABLE', 'CANVAS_STORAGE_UNAVAILABLE',
]);

export function isCanvasExecutionSubmissionUnknown(sent, error) {
  if (!sent) return false;
  if (error.status === 503 && REJECTED_BEFORE_ACCEPTANCE.has(error.code)) return false;
  return error.status == null || error.status === 408 || error.status >= 500;
}

export function needsCanvasExecutionRead(execution, node, nodes) {
  if (!SUCCESSFUL_CANVAS_EXECUTIONS.has(execution.status)) return false;
  if (execution.targetNodeId) return !nodes.some((item) => item.id === execution.targetNodeId);
  if (!node) return false;
  const state = node.data.canvasNodeState;
  if (execution.outputs.some((output) => output.resultId === state?.currentResultId)) return false;
  return Boolean(execution.outputs.some((output) => output.resultId
    && !state?.batches.some((batch) => batch.outputs.some((result) => result.resultId === output.resultId))));
}

export async function readKnownCanvasExecution(canvasId, executionId, read, settle, signal) {
  const execution = await read(canvasId, executionId, { signal });
  if (execution.executionId !== executionId) throw new Error('查询返回了其他画布执行标识');
  signal?.throwIfAborted();
  return settle(execution);
}
