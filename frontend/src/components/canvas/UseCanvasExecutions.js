import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { apiCancelCanvasExecution, apiCreateCanvasExecution, apiGetCanvasExecution, apiListCanvasExecutions,
  apiGetCanvasNodeResults, apiRecoverCanvasExecution } from '../../api/canvas';
import { getAuthRequestSignal } from '../../api/request';
import { showGlobalToast } from '../../stores/toastStore';
import { dispatchCanvasAssetsChanged } from '../../utils/canvasAssetsEvents';
import { SMART_UPSCALE_SCENE } from '../../utils/MediaEditPolicy';
import { isUnsupportedScene, resolvePublicErrorMessage } from '../../utils/ProviderModelMessages';
import { buildCanvasExecution } from './CanvasExecutionParams';
import { getCanvasDirectUpstreamIds } from './CanvasOperationGuards';

import { ACTIVE_CANVAS_EXECUTIONS as ACTIVE, SUCCESSFUL_CANVAS_EXECUTIONS as SUCCESS,
  isCanvasExecutionSubmissionUnknown, needsCanvasExecutionRead, readKnownCanvasExecution } from './CanvasExecutionResults';
const shortOperations = new Set(['text.generate', 'audio.generate', 'video.trim', 'video.extract_frame']);
const nodeTypeLabels = { text: '文本', image: '图片', video: '视频', audio: '音频' };
const earlyPollIntervals = [400, 800];
const pollInterval = 1400;
const maxPollInterval = 30_000;

const visibleExecutionFields = ['executionId', 'status', 'canCancel', 'canRecover', 'errorCode', 'errorMessage',
  'resultReadPending', 'targetNodeId', 'createdAt'];

function sameExecutionView(previous, next) {
  if (!previous || visibleExecutionFields.some((field) => previous[field] !== next[field])) return false;
  const before = previous.outputs ?? [];
  const after = next.outputs ?? [];
  return before.length === after.length && before.every((output, index) => {
    const other = after[index];
    return output.resultId === other.resultId && output.assetId === other.assetId && output.materialId === other.materialId;
  });
}

function waitForPoll(delay, signal) {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort);
      resolve();
    }, delay);
    function abort() {
      clearTimeout(timer);
      reject(signal.reason);
    }
    signal.addEventListener('abort', abort, { once: true });
  });
}

const messages = {
  PROVIDER_DISABLED: '此服务商已停用',
  OUTPUT_VERSION_CONFLICT: '节点结果已在另一窗口变更，请核对当前结果后重新操作',
  REVISION_CONFLICT: '画布已在另一窗口变更，请先处理保存冲突',
  UPSTREAM_RESULT_REQUIRED: '连接的上游节点需要先选择一个结果',
  UPSTREAM_RESULT_CHANGED: '上游结果已变化，请核对后重新提交',
  MATERIAL_NOT_ACTIVE: '认证素材已失效，请重新完成认证',
  MATERIAL_VERIFICATION_UNAVAILABLE: '暂时无法核实认证素材状态',
  CANVAS_GRANTED_MEDIA_READ_ONLY: '分享授权的媒体可预览，请为生成或编辑选用本人素材',
  IMAGE_MODEL_NOT_FOUND: '当前图片模型不存在或上游已下线，请切换其他模型',
};

export function canvasExecutionMessage(error, operation, fallback = '画布任务失败') {
  return resolvePublicErrorMessage({
    code: error?.code, message: error?.message, fallback,
    sceneKey: operation === 'image.edit' ? undefined : operation,
    overrides: operation === SMART_UPSCALE_SCENE ? undefined : messages,
  });
}

export function useCanvasExecutions({ canvasId, ready, getNodes, setNodes, synchronize, dispatch, onMultiResult, cancelPendingClicks }) {
  const scope = useRef(null);
  const latest = useRef(null);
  useLayoutEffect(() => { latest.current = { getNodes, setNodes, synchronize, dispatch, onMultiResult, cancelPendingClicks }; },
    [getNodes, setNodes, synchronize, dispatch, onMultiResult, cancelPendingClicks]);

  const show = useCallback((owner, view, restoreFrom) => {
    if (owner.signal.aborted) return;
    latest.current.setNodes((nodes) => {
      const index = nodes.findIndex((node) => node.id === view.nodeId);
      if (index < 0) return nodes;
      const node = nodes[index];
      const previous = node.data.canvasExecution;
      // 查询历史的间隙可能已开始新提交或写入手工结果。
      if (restoreFrom && (previous
        || node.data.canvasNodeState?.outputVersion !== restoreFrom.canvasNodeState?.outputVersion)) return nodes;
      if (previous?.status === 'submissionUnknown' && !previous.executionId && view.executionId) return nodes;
      if (view.executionId && previous?.executionId && view.executionId !== previous.executionId && previous.createdAt > (view.createdAt ?? '')) return nodes;
      const active = ACTIVE.has(view.status);
      const submitting = view.status === 'submitting';
      if (Boolean(node.data.generating) === active && Boolean(node.data.submissionLocked) === submitting
        && sameExecutionView(previous, view)) return nodes;
      const generationError = canvasExecutionMessage({
        code: view.errorCode, message: view.errorMessage,
      }, view.operation, view.status === 'failed' || view.status === 'unknown' || view.canRecover ? '任务未完成' : '');
      const next = nodes.slice();
      next[index] = { ...node, data: { ...node.data, canvasExecution: view,
        generating: active, submissionLocked: submitting,
        generationRequestId: view.executionId,
        generationTaskIds: active && view.executionId ? [view.executionId] : undefined,
        generationError,
        executionSourceIds: submitting ? getCanvasDirectUpstreamIds(node) : [],
      } };
      return next;
    }, { origin: 'system', record: false });
  }, []);

  const readAgainRef = useRef(null);
  const report = useCallback((owner, view, error) => {
    if (owner.signal.aborted || error.name === 'AbortError') return;
    showGlobalToast(canvasExecutionMessage(error, view.operation), 'error', view.executionId ? {
      action: { label: '重新查询原任务', onClick: () => readAgainRef.current?.(view.nodeId, 'read', view) },
    } : undefined);
  }, []);

  const watch = useCallback((owner, initial, { announce = false, wait = false } = {}) => {
    const id = initial.executionId;
    if (owner.watching.has(id)) return owner.watching.get(id);
    const run = async () => {
      let view = initial;
      let attempt = 0;
      let retryDelay = 0;
      const short = shortOperations.has(initial.operation);
      show(owner, view);
      while (ACTIVE.has(view.status)) {
        const delay = short ? earlyPollIntervals[attempt++] ?? pollInterval : pollInterval;
        await waitForPoll(retryDelay || delay, owner.signal);
        owner.signal.throwIfAborted();
        try {
          view = await apiGetCanvasExecution(canvasId, id, { signal: owner.signal });
          retryDelay = 0;
        } catch (error) {
          const { status } = error;
          if (owner.signal.aborted || error.name === 'AbortError' || status === 404 || status === 403 || status === 401) throw error;
          // 网络错误和读取响应失败没有 HTTP 状态，继续查询原执行。
          if (status == null || status === 408 || status === 429 || (status >= 500 && status < 600)) {
            retryDelay = Math.min(maxPollInterval, (retryDelay || pollInterval) * 2);
            continue;
          }
          if (status >= 400 && status < 500) show(owner, { ...view, status: 'unknown',
            canCancel: false, canRecover: false, errorMessage: canvasExecutionMessage(error) });
          throw error;
        }
        show(owner, view);
      }
      if (SUCCESS.has(view.status)) {
        let target;
        try { target = await latest.current.synchronize(view, owner.signal); }
        catch (error) {
          show(owner, { ...view, resultReadPending: true, errorMessage: '结果已生成，读取待确认' });
          throw error;
        }
        if (owner.signal.aborted) return view;
        if (view.operation === 'image.generate' && announce && view.outputs.length > 1) latest.current.onMultiResult(view.nodeId, view.outputs.length);
        if (view.operation !== 'text.generate') dispatchCanvasAssetsChanged(canvasId);
        if (view.status === 'partial' && announce) showGlobalToast('部分结果已生成，其他结果可查看任务状态', 'warning');
        return { ...view, target };
      }
      if (announce && view.status !== 'cancelled' && !(wait && isUnsupportedScene(view.errorCode))) {
        const message = canvasExecutionMessage({ code: view.errorCode, message: view.errorMessage }, view.operation, '任务未完成');
        showGlobalToast(message, 'error', view.canRecover ? { action: {
          label: '恢复原任务', onClick: () => readAgainRef.current?.(view.nodeId, 'recover', view),
        } } : undefined);
      }
      return view;
    };
    const promise = run().finally(() => owner.watching.delete(id));
    owner.watching.set(id, promise);
    return promise;
  }, [canvasId, show]);

  const readExecutions = useCallback(async (owner) => {
    const newest = new Set();
    const failures = [];
    const nodes = latest.current.getNodes();
    const nodeById = new Map(nodes.map((item) => [item.id, item]));
    let cursor;
    do {
      const page = await apiListCanvasExecutions(canvasId, { limit: 100, cursor, signal: owner.signal });
      for (const execution of page.items) {
        const node = nodeById.get(execution.nodeId);
        if (node?.data.canvasExecution?.status === 'submissionUnknown' && !node.data.canvasExecution.executionId) continue;
        const first = !newest.has(execution.nodeId);
        newest.add(execution.nodeId);
        if (ACTIVE.has(execution.status) || (first && needsCanvasExecutionRead(execution, node, nodes))) {
          void watch(owner, execution).catch((error) => report(owner, execution, error));
          continue;
        }
        if (!first || !node) continue;
        if (execution.canRecover || execution.status === 'unknown') {
          show(owner, execution);
          continue;
        }
        // 无编号任务的手动查询也会遍历整张画布，不能替换相邻节点本次会话的执行。
        if (execution.status === 'failed' && !node.data.canvasExecution) failures.push({ node, execution });
      }
      cursor = page.nextCursor;
    } while (cursor);

    // 先恢复在途任务的轮询，避免批次请求阻塞其他节点。
    for (const { node, execution } of failures) {
      const state = node.data.canvasNodeState;
      let batches = state?.batches ?? [];
      // 首次加载的画布详情只有当前结果，需从节点结果读取批次时间。
      if (state?.currentResultId && !batches.length) {
        try {
          const results = await apiGetCanvasNodeResults(canvasId, node.id, { signal: owner.signal });
          batches = results.batches;
        } catch {
          if (owner.signal.aborted) return;
          // 无法核实手工结果时间时不回显旧错，也不打断其他节点恢复。
          continue;
        }
      }
      if (!batches.some((batch) => batch.createdAt > execution.createdAt)) show(owner, execution, node.data);
    }
  }, [canvasId, show, watch, report]);

  useEffect(() => {
    if (!ready) return;
    const controller = new AbortController();
    const owner = { signal: getAuthRequestSignal(controller.signal), watching: new Map(), actions: new Set() };
    scope.current = owner;
    void readExecutions(owner).catch((error) => { if (!owner.signal.aborted) showGlobalToast(error.message, 'error'); });
    return () => { controller.abort(); if (scope.current === owner) scope.current = null; };
  }, [ready, readExecutions]);

  const start = useCallback(async (nodeId, payload, { onAccepted, prepare, wait = false, expectedResultId } = {}) => {
    const owner = scope.current;
    if (!owner || owner.signal.aborted || owner.actions.has(nodeId)) throw new Error('当前节点暂时无法提交');
    const node = latest.current.getNodes().find((item) => item.id === nodeId);
    if (!node || node.data.generating || node.data.canvasExecution?.status === 'submissionUnknown') throw new Error('请先核对当前节点的任务状态');
    owner.actions.add(nodeId);
    let sent = false;
    let operation;
    show(owner, { nodeId, status: 'submitting' });
    latest.current.cancelPendingClicks();
    try {
      const body = prepare ? await prepare(owner.signal) : payload;
      operation = body.operation;
      const view = await latest.current.dispatch(nodeId, async (versions, signal) => {
        sent = true;
        return apiCreateCanvasExecution(canvasId, { ...body, nodeId, ...versions, signal });
      }, { signal: owner.signal, expectedResultId });
      if (!view.executionId) throw new Error('执行受理响应缺少编号');
      onAccepted?.(view);
      const settlement = watch(owner, view, { announce: true, wait });
      if (wait) {
        const result = await settlement;
        if (!SUCCESS.has(result.status)) {
          const code = result.errorCode;
          const error = new Error(canvasExecutionMessage({ code, message: result.errorMessage }, result.operation,
            '任务未完成，可返回节点核对原任务'));
          if (isUnsupportedScene(code)) error.code = code;
          throw error;
        }
        return result;
      }
      void settlement.catch((error) => report(owner, view, error));
      return view;
    } catch (error) {
      if (!owner.signal.aborted) {
        const current = latest.current.getNodes().find((item) => item.id === nodeId)?.data.canvasExecution;
        if (current?.status === 'submitting') {
          const unknown = isCanvasExecutionSubmissionUnknown(sent, error);
          if (!unknown && typeof error.code === 'string') error.message = canvasExecutionMessage(error, operation);
          show(owner, { nodeId, status: unknown ? 'submissionUnknown' : 'failed',
            errorMessage: unknown ? '提交结果待确认，请查询原任务' : error.message });
        }
      }
      throw error;
    } finally {
      owner.actions.delete(nodeId);
    }
  }, [canvasId, show, watch, report]);

  const generate = async (input) => {
    try {
      const nodes = latest.current.getNodes();
      const nodeById = new Map(nodes.map((item) => [item.id, item]));
      const node = nodeById.get(input.nodeId);
      if (!node) throw new Error('节点已不存在');
      for (const id of getCanvasDirectUpstreamIds(node)) {
        const item = nodeById.get(id);
        if (!item) continue;
        const name = item.data.label?.trim() || nodeTypeLabels[item.type];
        if (item.data.asset?.uploadStatus === 'uploading' || item.data.pendingCanvasUpload?.asset?.uploadStatus === 'uploading') {
          throw new Error(`上游节点「${name}」素材正在上传，请等待上传完成`);
        }
        if (!item.data.canvasNodeState?.currentResultId && !item.data.canvasPendingResult?.length) {
          throw new Error(`请先为上游节点「${name}」输入内容、上传素材或生成结果，或断开该连线`);
        }
      }
      const payload = buildCanvasExecution(node, nodes, input);
      await start(node.id, payload, input);
    } catch (error) {
      const message = canvasExecutionMessage(error);
      if (error.code === 'VIDEO_CAPABILITIES_STALE') input.onStaleCapabilities?.();
      if (input.onRejected) input.onRejected(message);
      else showGlobalToast(message, 'error');
    }
  };

  const control = async (nodeId, action, fallbackView) => {
    const owner = scope.current;
    const current = fallbackView ?? latest.current.getNodes().find((node) => node.id === nodeId)?.data.canvasExecution;
    if (!owner || owner.signal.aborted || owner.actions.has(nodeId)) return;
    owner.actions.add(nodeId);
    try {
      if (action === 'read') {
        if (current?.executionId) {
          await readKnownCanvasExecution(canvasId, current.executionId, apiGetCanvasExecution,
            (view) => watch(owner, view), owner.signal);
        } else {
          await readExecutions(owner);
          showGlobalToast('已查询画布任务，但提交回执没有执行编号，无法确认该次提交', 'warning');
        }
        return;
      }
      if (!current?.executionId || !(action === 'cancel' ? current.canCancel : current.canRecover)) return;
      const outcome = action === 'cancel'
        ? await apiCancelCanvasExecution(canvasId, current.executionId, { signal: owner.signal })
        : await apiRecoverCanvasExecution(canvasId, current.executionId, { signal: owner.signal });
      show(owner, outcome);
      if (!owner.watching.has(outcome.executionId)) await watch(owner, outcome, { announce: true });
    } catch (error) {
      if (!owner.signal.aborted) showGlobalToast(canvasExecutionMessage(error), 'error');
    } finally {
      owner.actions.delete(nodeId);
    }
  };
  useLayoutEffect(() => { readAgainRef.current = control; });
  return { start, generate, control };
}
