import { apiAppendCanvasResult, apiCanvasNodeResults, apiSubmitCanvasExecution, apiGetCanvasRun, apiCancelCanvasRun } from './canvas.js';

function receipt(run, id) {
  if (run.operation !== 'text.generate') throw new Error('文本任务类型不匹配');
  const status = { succeeded: 'completed', unknown: 'outcome_unknown', pending: 'queued' }[run.status] || run.status;
  return { canvas_id: run.canvasId, node_id: run.nodeId, task_id: run.executionId,
    client_submission_id: id, status, error_code: run.errorCode,
    resultIds: (run.outputs || []).map(o => o.resultId).filter(Boolean) };
}

export async function apiSubmitCanvasText(canvasId, nodeId, body, signal, editor) {
  const run = await apiSubmitCanvasExecution(canvasId, {
    requestId: body.client_submission_id, nodeId, baseRevision: body.baseRevision,
    expectedOutputVersion: body.expected_version, operation: 'text.generate',
    modelRef: body.model?.modelRef || body.model?.model_ref || body.model?.id || body.model,
    parameters: { prompt: body.prompt || undefined },
  }, { signal, editor });
  return receipt(run, body.client_submission_id);
}

export async function apiGetCanvasTextSubmission(canvasId, nodeId, id, signal, executionId) {
  if (!executionId) throw Object.assign(new Error('尚未取得任务编号'), {status:404});
  return receipt(await apiGetCanvasRun(canvasId,executionId,{signal,nodeId}), id);
}
export async function apiCancelCanvasTextSubmission(canvasId, nodeId, id, signal, executionId, editor) {
  if (!executionId) throw new Error('正在确认文本任务，请稍后重试取消');
  return receipt(await apiCancelCanvasRun(canvasId, executionId, { signal, nodeId, editor }), id);
}

export async function apiGetCanvasTextBatches(canvasId, nodeId, cursor, signal) {
  if (cursor != null) throw new Error('文本历史不支持旧游标');
  const state = await apiCanvasNodeResults(canvasId,nodeId,{signal});
  return { output_version: state.outputVersion, current_result_id: state.currentResultId,
    items: state.batches.map((batch,sequence) => ({ id: batch.batchId, sequence,
      source: 'generation', request_count: batch.outputs.length, task_ids: [], input_snapshot: {},
      submitted_at: batch.createdAt, completed_at: batch.createdAt,
      results: batch.outputs.map(o => ({ id:o.resultId, index:o.index, type:'text', content:o.text })),
    })) };
}

export async function apiAppendCanvasTextBatch(canvasId, nodeId, body, signal, editor) {
  const state = await apiAppendCanvasResult(canvasId, nodeId, { text: body.results[0].content }, body.expected_version, {
    signal, editor, requestId: body.operation_id,
  });
  if (!state.batch?.batchId
    || !state.currentResultId || !state.batch.outputs.some(o=>o.resultId===state.currentResultId && o.text===body.results[0].content)) {
    throw new Error('文本结果尚未确认');
  }
  return state;
}
