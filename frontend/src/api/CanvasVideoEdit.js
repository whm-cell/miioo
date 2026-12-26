import { apiGetCanvasRun, apiSubmitCanvasExecution, apiResolveCanvasAssetViews, apiCanvasNodeResults } from './canvas.js';
import { ensureMediaInputs } from './CanvasMediaExecution.js';
import { getAuthSessionGeneration } from './request.js';
import { editParameters } from './CreationMediaEdit.js';
import { getProviderModelMessage } from '../utils/ProviderModelMessages.js';

// 场景编辑的目标节点和连线由服务端写入，提交队列只等受理回执。
export async function submitCanvasVideoSceneEdit(bridge, source, options, requestId, checkSource) {
  const { mode, duration, resolution, region } = options;
  if (mode !== 'subtitle_remove' && mode !== 'upscale') throw new Error('画布暂不支持该视频编辑操作');
  if (!Number.isFinite(duration) || duration <= 0) throw new Error('无法读取视频时长，请检查素材后重试');
  if (mode === 'upscale' && !['1080P', '4K'].includes(resolution)) throw new Error('请选择有效的超清分辨率');
  const minimum = mode === 'upscale' && resolution === '4K' ? 2 : 3;
  if (duration < minimum) throw new Error(`当前视频时长不支持此编辑操作，请更换至少 ${minimum} 秒的视频后重试`);
  if (mode === 'subtitle_remove') {
    const { x, y, width, height } = region || {};
    if (![x, y, width, height].every(Number.isFinite) || x < 0 || y < 0 ||
        width <= 0 || height <= 0 || x + width > 1 || y + height > 1) throw new Error('请在视频画面内框选有效的字幕区域');
  }
  const { canvasId } = bridge;
  const session = getAuthSessionGeneration();
  const check = () => {
    if (!bridge.ready || !bridge.current() || session !== getAuthSessionGeneration()) throw new Error('画布会话已变化，请重新打开');
    checkSource();
  };
  const operation = 'video.' + mode;
  const fields = await editParameters(operation, options);
  return bridge.enqueueSubmission(async () => {
    check();
    if (!await bridge.persist()) throw new Error('画布尚未保存，请稍后重试');
    check();
    const state = await ensureMediaInputs(bridge, canvasId, {
      sources: [{ id: source.id, type: 'video', asset: source.data.asset }],
    }, undefined, check);
    check();
    const { outputVersion, nodeResults } = source.data;
    if (outputVersion > 0 && (state.outputVersion !== outputVersion ||
        (nodeResults?.currentResultId && state.currentResultId !== nodeResults.currentResultId))) {
      throw new Error('源视频版本已变化，请刷新画布');
    }
    const targetNodeId = crypto.randomUUID();
    const input = {
      requestId, nodeId: source.id, baseRevision: bridge.revision(), expectedOutputVersion: state.outputVersion,
      operation, parameters: { targetNodeId, ...fields },
    };
    try {
      const accepted = await apiSubmitCanvasExecution(canvasId, input, { editor: bridge.editor });
      if (accepted.operation !== operation || accepted.targetNodeId !== targetNodeId) throw new Error('编辑任务与目标节点不匹配');
      return accepted;
    } catch (error) {
      if (error.status >= 400 && error.status < 500) {
        error.message = getProviderModelMessage(error.code, error.message === error.code ? '视频编辑请求未受理，请检查素材后重试' : error.message);
        throw error;
      }
      throw new Error('视频编辑受理结果未知，请刷新画布核对，避免重复提交', { cause: error });
    }
  });
}

export async function executeCanvasVideoEdit(bridge, source, options, requestId, checkSource) {
  const { canvasId } = bridge;
  const session = getAuthSessionGeneration();
  const check = () => {
    if (!bridge.ready || !bridge.current() || session !== getAuthSessionGeneration()) throw new Error('画布会话已变化，请重新打开');
    checkSource();
  };
  const frame = options.mode === 'frame_extract';
  if (!frame && options.mode !== 'trim') throw new Error('画布暂不支持该视频编辑操作');
  const fields = await editParameters('video.' + options.mode, options);
  const targetNodeId = crypto.randomUUID();
  const operation = frame ? 'video.extract_frame' : 'video.trim';
  let run = await bridge.enqueueSubmission(async () => {
    check();
    if (!await bridge.persist()) throw new Error('画布尚未保存，请稍后重试');
    check();
    const state = await ensureMediaInputs(bridge, canvasId, {
      sources: [{ id: source.id, type: 'video', asset: source.data.asset }],
    }, undefined, check);
    check();
    if (source.data.nodeResults?.currentResultId && source.data.outputVersion > 0 &&
        state.currentResultId !== source.data.nodeResults.currentResultId) throw new Error('源视频版本已变化，请刷新画布');
    return apiSubmitCanvasExecution(canvasId, {
      requestId, nodeId: source.id, baseRevision: bridge.revision(), expectedOutputVersion: state.outputVersion,
      operation, parameters: { targetNodeId, ...(frame ? { timestampSeconds: fields.timestamp } : fields) },
    }, { editor: bridge.editor });
  });
  check();
  for (let i = 0; ['queued','running','pending','processing'].includes(run.status); i++) {
    if (i >= 1200) throw new Error('编辑仍在进行，请稍后刷新查看结果');
    await new Promise(resolve => setTimeout(resolve, 1500));
    check();
    run = await apiGetCanvasRun(canvasId, run.executionId, { nodeId: source.id });
    check();
  }
  if (run.status !== 'succeeded') throw new Error(run.errorMessage || run.errorCode || '视频编辑未完成');
  const output = run.outputs?.[0];
  if (run.operation !== operation || run.targetNodeId !== targetNodeId || !output?.assetId) throw new Error('编辑结果与目标节点不匹配');
  const state = await apiCanvasNodeResults(canvasId, targetNodeId);
  check();
  const selected = state.batches.flatMap(batch => batch.outputs).find(item => item.resultId === state.currentResultId);
  if (!selected || selected.assetId !== output.assetId) throw new Error('编辑结果已变化，请刷新画布');
  const { items } = await apiResolveCanvasAssetViews(canvasId, [output.assetId]);
  check();
  const media = items.find(item => item.asset_id === output.assetId && item.availability === 'ready');
  if (!media?.original_url) throw new Error('编辑已完成，原始文件暂不可用，请刷新画布');
  return { state, targetNodeId, result: { ...media, id: output.assetId, video_url: frame ? undefined : media.original_url } };
}
