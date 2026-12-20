/** 首页与分集页共用一次受理、轮询和回读。编号交接不随视图离开而取消。 */
export async function runStoryboardEpisodeGeneration({ pending, submit, persist, poll, readResult, remove, isCurrent }) {
  let operation = pending;
  const handoff = record => {
    operation = record;
    return persist(record);
  };
  try {
    let task = await submit(handoff);
    if (!isCurrent()) return false;
    // 合并在途请求时只有原访问收到受理回调。新访问和旧版有号记录均从已核验回执补齐身份。
    if (!operation.requestId || !operation.taskId) {
      await handoff({ ...operation, taskId: task.id, episodeId: task.itemId, requestId: task.requestId, modelRef: task.modelRef });
    }
    for (let count = 0; task.status === 'pending' || task.status === 'running'; count++) {
      if (count >= 1000) throw new Error('分镜查询超时');
      // 恢复操作的首份回执可能已由写日志中的编号查询得到。
      if (count || pending) await new Promise(resolve => setTimeout(resolve, 3000));
      if (!isCurrent()) return false;
      task = await poll(operation);
      if (!isCurrent()) return false;
    }
    if (task.status === 'failed') {
      throw Object.assign(new Error(task.error), { generationSettled: true });
    }
    if (task.status !== 'completed') throw new Error('分镜任务结果尚未确认');
    await readResult(operation, task, isCurrent);
    if (!isCurrent()) return false;
  } catch (error) {
    if (operation && error.generationSettled) await remove(operation);
    else if (operation) error.pending = operation;
    throw error;
  }
  // 成功分析保留到取消或执行交接，刷新只恢复待确认范围。
  if (operation.mode !== 'analyze') await remove(operation);
  return true;
}
